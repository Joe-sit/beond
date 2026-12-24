// beond — tells the admins on LINE that a user wrote to support. The web app
// calls it right after sending a message.
//
//   POST (no body) → { notified }
//
// Nothing in the request is trusted: the function looks up the caller's own
// messages that have not been pushed yet. The push carries the name, the text
// (cut at 500 characters) and a link. The privacy policy tells users their message passes through LINE.
//
// Env: SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY injected automatically.
//      ADMIN_LINE_IDS, LINE_MESSAGING_ACCESS_TOKEN (required).

import { createClient } from "jsr:@supabase/supabase-js@2";

const ADMIN_LINE_IDS = (Deno.env.get("ADMIN_LINE_IDS") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const LINE_TOKEN = Deno.env.get("LINE_MESSAGING_ACCESS_TOKEN") ?? "";
// Opens in the phone's browser, where the admin is already signed in.
const INBOX_URL = "https://beond-dashboard.vercel.app/admin/support?openExternalBrowser=1";
// How far back to pick up messages whose own push failed or never ran.
const CATCH_UP_MS = 10 * 60_000;
const PREVIEW_MAX = 500;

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

async function linePush(to: string, text: string): Promise<boolean> {
  try {
    const r = await fetch("https://api.line.me/v2/bot/message/push", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${LINE_TOKEN}` },
      body: JSON.stringify({ to, messages: [{ type: "text", text }] }),
    });
    if (!r.ok) console.error(`push ${r.status}: ${await r.text()}`);
    return r.ok;
  } catch (e) {
    console.error("push failed:", e);
    return false;
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json(405, { error: "method not allowed" });

  const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: auth } = jwt ? await admin.auth.getUser(jwt) : { data: null };
  const userId = auth?.user?.app_metadata?.public_user_id as string | undefined;
  if (!userId) return json(401, { error: "unauthenticated" });

  // Claim and read in one statement, so a message is pushed once even when two
  // calls overlap, and two quick messages are never lost between them.
  const { data: claimed, error } = await admin
    .from("support_messages")
    .update({ notified_at: new Date().toISOString() })
    .eq("user_id", userId)
    .eq("from_admin", false)
    .is("notified_at", null)
    .gt("created_at", new Date(Date.now() - CATCH_UP_MS).toISOString())
    .select("id, body, created_at");
  if (error) {
    console.error("support-notify:", error);
    return json(500, { error: "lookup failed" });
  }
  if (!claimed.length) return json(200, { notified: false });

  const { data: user } = await admin.from("users").select("display_name").eq("id", userId).maybeSingle();
  const body = claimed
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .map((m) => m.body)
    .join("\n");
  const chars = [...body]; // by code point, so an emoji is never cut in half
  const preview = chars.length > PREVIEW_MAX ? `${chars.slice(0, PREVIEW_MAX).join("")}…` : body;
  const text = `ข้อความ support จาก ${user?.display_name ?? "ผู้ใช้"}\n\n${preview}\n\nเปิดอ่านและตอบ\n${INBOX_URL}`;
  const sent = await Promise.all(ADMIN_LINE_IDS.map((id) => linePush(id, text)));
  const notified = sent.some(Boolean);
  // Nobody was reached, so let the next message try again.
  if (!notified) {
    await admin.from("support_messages").update({ notified_at: null }).in("id", claimed.map((m) => m.id));
  }
  return json(200, { notified });
});
