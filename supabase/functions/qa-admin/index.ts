// beond — admin CRUD for Q&A threads (public.qa_threads). Backs /admin/qa.
//
//   POST { action: "check" }                → { admin }    (any caller)
//   POST { action: "list" }                 → { threads }  (drafts included)
//   POST { action: "save", thread: {...} }  → { thread }   (no id = create)
//   POST { action: "delete", id }           → { ok }
//
// Access: a valid Supabase session whose LINE user id is in ADMIN_LINE_IDS.
// Only app_metadata is trusted for that id — user_metadata can be edited by the
// user themselves, so it must never decide who is an admin.
//
// Env: SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY injected automatically.
//      ADMIN_LINE_IDS (required).

import { createClient } from "jsr:@supabase/supabase-js@2";

const ADMIN_LINE_IDS = (Deno.env.get("ADMIN_LINE_IDS") ?? "").split(",").map((s) => s.trim()).filter(Boolean);

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, apikey, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

async function isAdmin(req: Request): Promise<boolean> {
  const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!jwt) return false;
  const { data, error } = await admin.auth.getUser(jwt);
  if (error || !data.user) return false;
  const lineId = data.user.app_metadata?.line_user_id as string | undefined;
  return Boolean(lineId && ADMIN_LINE_IDS.includes(lineId));
}

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json(405, { error: "method not allowed" });
  // deno-lint-ignore no-explicit-any
  let body: any;
  try {
    body = await req.json();
  } catch {
    return json(400, { error: "invalid JSON" });
  }

  const allowed = await isAdmin(req);
  // Lets the app decide whether to show admin links. Reveals only the caller's
  // own status; everything below stays closed to non-admins.
  if (body?.action === "check") return json(200, { admin: allowed });
  if (!allowed) return json(403, { error: "forbidden" });

  if (body?.action === "list") {
    const { data, error } = await admin.from("qa_threads").select("*").order("updated_at", { ascending: false });
    return error ? json(500, { error: error.message }) : json(200, { threads: data });
  }

  if (body?.action === "delete") {
    if (typeof body.id !== "string") return json(400, { error: "ไม่พบรหัสกระทู้" });
    const { error } = await admin.from("qa_threads").delete().eq("id", body.id);
    return error ? json(500, { error: error.message }) : json(200, { ok: true });
  }

  if (body?.action === "save") {
    const t = body.thread ?? {};
    const question = String(t.question ?? "").trim();
    const answer = String(t.answer ?? "").trim();
    const published = t.published === true;
    // Thai has no safe automatic romanisation, so an empty slug gets a short id.
    const slug = String(t.slug ?? "").trim().toLowerCase() || crypto.randomUUID().slice(0, 8);

    if (!question || question.length > 200) return json(400, { error: "คำถามต้องมี 1–200 ตัวอักษร" });
    if (answer.length > 20000) return json(400, { error: "คำตอบยาวเกิน 20,000 ตัวอักษร" });
    if (published && !answer) return json(400, { error: "ต้องมีคำตอบก่อนเผยแพร่" });
    if (slug.length > 80 || !SLUG.test(slug)) {
      return json(400, { error: "ลิงก์ใช้ได้เฉพาะ a-z, 0-9 และขีดกลาง" });
    }

    let publishedAt: string | null = null;
    if (t.id) {
      const { data: old, error } = await admin.from("qa_threads").select("published_at").eq("id", t.id).maybeSingle();
      if (error) return json(500, { error: error.message });
      if (!old) return json(404, { error: "กระทู้นี้ถูกลบไปแล้ว" });
      publishedAt = old.published_at;
    }
    const now = new Date().toISOString();
    if (published) publishedAt ??= now;

    const row = {
      slug, question, answer, published,
      pinned: t.pinned === true,
      published_at: publishedAt,
      updated_at: now,
    };
    const query = t.id
      ? admin.from("qa_threads").update(row).eq("id", t.id)
      : admin.from("qa_threads").insert(row);
    const { data, error } = await query.select("*").single();
    if (error?.code === "23505") return json(409, { error: "ลิงก์นี้ถูกใช้แล้ว ลองชื่ออื่น" });
    return error ? json(500, { error: error.message }) : json(200, { thread: data });
  }

  return json(400, { error: "unknown action" });
});
