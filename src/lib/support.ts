import { useEffect, useRef, useState } from "react";
import { supabase } from "./supabase";

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const POLL_MS = 10_000;

export interface SupportMessage {
  id: string;
  from_admin: boolean;
  body: string;
  created_at: string;
}

export interface Conversation {
  userId: string;
  name: string;
  lastBody: string;
  lastAt: string;
  waiting: boolean;
}

/** Run now, then every 10 s while the tab is visible, and on return to it. */
export function usePolling(job: () => void, every = POLL_MS) {
  const latest = useRef(job);
  useEffect(() => {
    latest.current = job;
  });
  useEffect(() => {
    const tick = () => {
      if (!document.hidden) latest.current();
    };
    tick();
    const timer = setInterval(tick, every);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [every]);
}

// ── User side: row-level security scopes every query to the caller ──────────

export async function loadMyMessages(): Promise<SupportMessage[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from("support_messages")
    .select("id, from_admin, body, created_at")
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) throw new Error(error.message);
  return ((data ?? []) as SupportMessage[]).reverse();
}

export async function sendMyMessage(body: string): Promise<void> {
  if (!supabase) throw new Error("offline");
  const { error } = await supabase.from("support_messages").insert({ body });
  if (error) throw new Error(error.message);
  // Best effort: the message is saved, and waits in the inbox either way.
  void supabase.functions.invoke("support-notify", { method: "POST" }).catch(() => {});
}

export async function markRepliesRead(): Promise<void> {
  await supabase
    ?.from("support_messages")
    .update({ read_at: new Date().toISOString() })
    .eq("from_admin", true)
    .is("read_at", null);
}

/** Replies the user has not opened yet. Checked once a minute. */
export function useUnreadReplies(viewing: boolean): number {
  const [count, setCount] = useState(0);
  usePolling(() => {
    if (!supabase || viewing) return;
    void supabase
      .from("support_messages")
      .select("id", { count: "exact", head: true })
      .eq("from_admin", true)
      .is("read_at", null)
      .then(({ count: n }) => setCount(n ?? 0));
  }, 60_000);
  return viewing ? 0 : count;
}

// ── Admin side: everything goes through the allowlisted edge function ───────

export async function supportAdmin<T>(body: unknown, accessToken?: string): Promise<T> {
  if (!supabase || !SUPABASE_URL) throw new Error("ยังไม่ได้ตั้งค่า Supabase");
  const token = accessToken ?? (await supabase.auth.getSession()).data.session?.access_token;
  if (!token) throw new Error("ยังไม่ได้เข้าสู่ระบบ");
  const res = await fetch(`${SUPABASE_URL}/functions/v1/support-admin`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (res.status === 403) throw new Error("ไม่มีสิทธิ์ (ต้องเป็น admin)");
  const out = await res.json().catch(() => null);
  if (!res.ok) throw new Error(out?.error ?? `HTTP ${res.status}`);
  return out as T;
}
