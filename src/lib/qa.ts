import { useEffect, useState } from "react";
import type { Block } from "../components/Learn";
import { supabase } from "./supabase";

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string | undefined;

export interface QaThread {
  id: string;
  slug: string;
  question: string;
  answer: string;
  published: boolean;
  pinned: boolean;
  published_at: string | null;
  updated_at: string;
}

export type QaDraft = Pick<QaThread, "slug" | "question" | "answer" | "published" | "pinned"> & { id?: string };

/**
 * Answer text → the same blocks the guides are built from.
 *
 *   ## heading    - list item    1. step    > note
 *
 * Any other line is its own paragraph. Output is data, never HTML, so an answer
 * cannot inject markup into the page.
 */
export function parseAnswer(text: string): Block[] {
  const blocks: Block[] = [];
  let open: Block | null = null; // list being continued; a blank line closes it
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const item = /^[-•]\s+(.+)/.exec(line);
    const step = /^\d+[.)]\s+(.+)/.exec(line);
    if (item) {
      if (open && "list" in open) open.list.push(item[1]);
      else blocks.push((open = { list: [item[1]] }));
      continue;
    }
    if (step) {
      if (open && "steps" in open) open.steps.push(step[1]);
      else blocks.push((open = { steps: [step[1]] }));
      continue;
    }
    if (!line) continue; // blank lines between items keep the numbering going
    open = null;
    if (/^#{1,3}\s+/.test(line)) blocks.push({ h: line.replace(/^#+\s+/, "") });
    else if (/^>\s*\S/.test(line)) blocks.push({ note: line.replace(/^>\s*/, "") });
    else blocks.push({ p: line });
  }
  return blocks;
}

/** First stretch of prose, for list cards and the meta description. */
export function excerpt(answer: string, max = 140): string {
  const text = answer
    .split(/\r?\n/)
    .filter((l) => !/^\s*#/.test(l))
    .map((l) => l.trim().replace(/^([-•>]|\d+[.)])\s*/, ""))
    .filter(Boolean)
    .join(" ");
  return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text;
}

export function thaiDate(iso: string): string {
  return new Date(iso).toLocaleDateString("th-TH", { day: "numeric", month: "long", year: "numeric" });
}

/** Published threads, pinned first. null = still loading. */
export function useQaThreads(): { threads: QaThread[] | null; failed: boolean } {
  const [threads, setThreads] = useState<QaThread[] | null>(supabase ? null : []);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!supabase) return;
    let alive = true;
    supabase
      .from("qa_threads")
      .select("*")
      .eq("published", true)
      .order("pinned", { ascending: false })
      .order("published_at", { ascending: false })
      .then(({ data, error }) => {
        if (!alive) return;
        if (error) console.error("qa_threads load failed:", error);
        setFailed(Boolean(error));
        setThreads((data as QaThread[] | null) ?? []);
      });
    return () => { alive = false; };
  }, []);
  return { threads, failed };
}

export class ForbiddenError extends Error {}

async function call<T>(body: unknown): Promise<T> {
  if (!supabase || !SUPABASE_URL) throw new Error("ยังไม่ได้ตั้งค่า Supabase");
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new ForbiddenError("ยังไม่ได้เข้าสู่ระบบ");
  const res = await fetch(`${SUPABASE_URL}/functions/v1/qa-admin`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (res.status === 403) throw new ForbiddenError("ไม่มีสิทธิ์ (ต้องเป็น admin)");
  const out = await res.json().catch(() => null);
  if (!res.ok) throw new Error(out?.error ?? `HTTP ${res.status}`);
  return out as T;
}

export const adminListThreads = () => call<{ threads: QaThread[] }>({ action: "list" }).then((r) => r.threads);
export const adminSaveThread = (thread: QaDraft) =>
  call<{ thread: QaThread }>({ action: "save", thread }).then((r) => r.thread);
export const adminDeleteThread = (id: string) => call<{ ok: true }>({ action: "delete", id });
