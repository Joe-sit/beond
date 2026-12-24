// beond — admin side of the support chat (public.support_messages).
//
//   POST { action: "check" }                 → { admin, waiting }  (any caller)
//   POST { action: "list" }                  → { conversations }
//   POST { action: "thread", userId }        → { messages }
//   POST { action: "reply", userId, body }   → { ok }
//
// Access: a valid Supabase session whose LINE user id is in ADMIN_LINE_IDS.
// Only app_metadata is trusted for that id: users can edit user_metadata.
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

interface Conversation {
  userId: string;
  name: string;
  lastBody: string;
  lastAt: string;
  // The user spoke last, so somebody owes them an answer.
  waiting: boolean;
}

// Newest message per user, from the latest 1,000 messages (the API's row cap).
async function conversations(): Promise<Conversation[]> {
  const { data, error } = await admin
    .from("support_messages")
    .select("user_id, from_admin, body, created_at, users(display_name)")
    .order("created_at", { ascending: false })
    .limit(1000);
  if (error) throw error;
  const seen = new Map<string, Conversation>();
  // deno-lint-ignore no-explicit-any
  for (const m of (data ?? []) as any[]) {
    if (seen.has(m.user_id)) continue;
    seen.set(m.user_id, {
      userId: m.user_id,
      name: m.users?.display_name ?? "ผู้ใช้",
      lastBody: m.body.slice(0, 140),
      lastAt: m.created_at,
      waiting: !m.from_admin,
    });
  }
  return [...seen.values()].sort((a, b) => Number(b.waiting) - Number(a.waiting));
}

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
  try {
    // Lets the app decide whether to show admin links. A non-admin learns only
    // that they are not one.
    if (body?.action === "check") {
      const waiting = allowed ? (await conversations()).filter((c) => c.waiting).length : 0;
      return json(200, { admin: allowed, waiting });
    }
    if (!allowed) return json(403, { error: "forbidden" });

    if (body?.action === "list") return json(200, { conversations: await conversations() });

    const userId = typeof body?.userId === "string" ? body.userId : "";
    if (!userId) return json(400, { error: "ไม่พบผู้ใช้" });

    if (body.action === "thread") {
      const { data, error } = await admin
        .from("support_messages")
        .select("id, from_admin, body, created_at")
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .limit(200);
      if (error) throw error;
      return json(200, { messages: (data ?? []).reverse() });
    }

    if (body.action === "reply") {
      const text = String(body.body ?? "").trim();
      if (!text || text.length > 2000) return json(400, { error: "ข้อความต้องมี 1–2,000 ตัวอักษร" });
      const { error } = await admin
        .from("support_messages")
        .insert({ user_id: userId, from_admin: true, body: text });
      if (error?.code === "23503") return json(404, { error: "บัญชีนี้ถูกลบไปแล้ว" });
      if (error) throw error;
      return json(200, { ok: true });
    }
    return json(400, { error: "unknown action" });
  } catch (e) {
    console.error("support-admin:", e);
    return json(500, { error: "ระบบขัดข้อง ลองใหม่อีกครั้ง" });
  }
});
