import { useCallback, useEffect, useState } from "react";
import { IconChevronLeft, IconExternalLink, IconPinned, IconPlus, IconTrash } from "@tabler/icons-react";
import AdminTabs from "./AdminTabs";
import { Blocks } from "./Learn";
import {
  adminDeleteThread,
  adminListThreads,
  adminSaveThread,
  parseAnswer,
  thaiDate,
  type QaDraft,
  type QaThread,
} from "../lib/qa";

const EMPTY: QaDraft = { slug: "", question: "", answer: "", published: false, pinned: false };
const FIELD =
  "mt-1.5 w-full rounded-xl border border-line bg-white px-3 py-2.5 text-base text-ink outline-none transition focus:border-brand-blue";

/** Back office for Q&A threads: list, then an editor with a live preview. */
export default function AdminQa() {
  const [threads, setThreads] = useState<QaThread[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<QaDraft | null>(null);

  const load = useCallback(async () => {
    try {
      setThreads(await adminListThreads());
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="min-h-svh bg-surface px-4 py-6 font-kanit lg:px-6">
      <div className="mx-auto max-w-5xl">
        {editing ? (
          <Editor
            key={editing.id ?? "new"}
            initial={editing}
            onClose={() => setEditing(null)}
            onChanged={() => {
              setEditing(null);
              void load();
            }}
          />
        ) : (
          <>
            <AdminTabs active="/admin/qa" />
            <div className="flex items-center justify-between gap-3">
              <h1 className="text-xl font-bold text-brand">กระทู้ถามตอบ</h1>
              {threads && (
                <button
                  onClick={() => setEditing(EMPTY)}
                  className="flex h-11 items-center gap-1.5 rounded-full bg-brand px-5 text-sm font-medium text-white transition hover:bg-[#374169]"
                >
                  <IconPlus size={18} /> ตั้งกระทู้
                </button>
              )}
            </div>

            {error && (
              <div role="alert" className="mt-5 rounded-2xl bg-white p-5 text-sm text-warning">
                โหลดกระทู้ไม่ได้: {error}
                <button onClick={() => void load()} className="ml-3 text-brand-blue hover:underline">
                  ลองใหม่
                </button>
              </div>
            )}
            {!threads && !error && <div className="mt-5 h-40 animate-pulse rounded-2xl bg-black/5" />}
            {threads?.length === 0 && (
              <p className="mt-5 rounded-2xl bg-white p-8 text-center text-sm text-ink/60">
                ยังไม่มีกระทู้ เริ่มจากคำถามที่ผู้ใช้ถามบ่อยที่สุด
              </p>
            )}
            {threads && threads.length > 0 && (
              <ul className="mt-5 divide-y divide-line-soft overflow-hidden rounded-2xl bg-white">
                {threads.map((t) => (
                  <li key={t.id}>
                    <button
                      onClick={() => setEditing(t)}
                      className="flex w-full items-center justify-between gap-4 px-5 py-4 text-left transition hover:bg-black/[0.02]"
                    >
                      <span className="min-w-0">
                        <span className="block text-base leading-snug text-ink">{t.question}</span>
                        <span className="mt-1 flex items-center gap-1.5 text-sm text-ink/60">
                          {t.pinned && <IconPinned size={15} aria-label="ปักหมุด" />}
                          แก้ไข {thaiDate(t.updated_at)}
                        </span>
                      </span>
                      <span className={`shrink-0 text-sm ${t.published ? "text-[#0B7A3A]" : "text-ink/60"}`}>
                        {t.published ? "เผยแพร่แล้ว" : "ฉบับร่าง"}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function Editor({
  initial,
  onClose,
  onChanged,
}: {
  initial: QaDraft;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [draft, setDraft] = useState<QaDraft>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const set = (patch: Partial<QaDraft>) => setDraft((d) => ({ ...d, ...patch }));

  // Closing the tab mid-answer would lose it; there is no autosave.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const run = async (job: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await job();
      onChanged();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  const save = (published: boolean) => run(() => adminSaveThread({ ...draft, published }));
  const remove = () => {
    if (window.confirm("ลบกระทู้นี้ถาวร? กู้คืนไม่ได้")) void run(() => adminDeleteThread(draft.id!));
  };
  const close = () => {
    if (!dirty || window.confirm("ยังไม่ได้บันทึก ออกโดยไม่บันทึก?")) onClose();
  };

  const canSave = !busy && draft.question.trim().length > 0;
  const canPublish = canSave && draft.answer.trim().length > 0;

  return (
    <>
      <div className="flex items-center justify-between">
        <button
          onClick={close}
          className="flex h-11 items-center gap-1 rounded-full pr-4 text-sm text-brand transition hover:bg-black/5"
        >
          <IconChevronLeft size={18} /> กระทู้ทั้งหมด
        </button>
        {initial.published && (
          <a
            href={`/learn/qa/${initial.slug}`}
            target="_blank"
            rel="noreferrer"
            className="flex h-11 items-center gap-1.5 px-2 text-sm text-brand-blue hover:underline"
          >
            ดูหน้าจริง <IconExternalLink size={16} />
          </a>
        )}
      </div>

      <div className="mt-3 grid gap-4 lg:grid-cols-2 lg:items-start">
        <section className="rounded-3xl bg-white p-5 lg:p-6">
          <label className="block text-sm text-ink/70">
            คำถาม
            <input
              value={draft.question}
              maxLength={200}
              onChange={(e) => set({ question: e.target.value })}
              placeholder="เช่น ใบ 50 ทวิ หาย ขอใหม่ได้ที่ไหน"
              className={FIELD}
            />
          </label>

          <label className="mt-5 block text-sm text-ink/70">
            คำตอบ
            <textarea
              value={draft.answer}
              maxLength={20000}
              rows={14}
              onChange={(e) => set({ answer: e.target.value })}
              className={`${FIELD} resize-y leading-7`}
            />
          </label>
          <p className="mt-1.5 text-sm leading-6 text-ink/60">
            ขึ้นต้นบรรทัดด้วย <code>##</code> หัวข้อ, <code>-</code> รายการ, <code>1.</code> ขั้นตอน,{" "}
            <code>&gt;</code> หมายเหตุ
          </p>

          <label className="mt-5 block text-sm text-ink/70">
            ลิงก์ (ไม่ใส่ก็ได้ ระบบตั้งให้)
            <input
              value={draft.slug}
              maxLength={80}
              onChange={(e) => set({ slug: e.target.value.toLowerCase().replace(/[\s_]+/g, "-") })}
              placeholder="lost-50-tawi"
              autoCapitalize="none"
              className={FIELD}
            />
          </label>
          {initial.published && draft.slug !== initial.slug && (
            <p className="mt-1.5 text-sm text-warning">เปลี่ยนแล้วลิงก์เดิมที่แชร์ไปจะเปิดไม่ได้</p>
          )}

          <label className="mt-5 flex min-h-11 items-center gap-3 text-sm text-ink">
            <input
              type="checkbox"
              checked={draft.pinned}
              onChange={(e) => set({ pinned: e.target.checked })}
              className="size-5 accent-brand"
            />
            ปักหมุดไว้บนสุด
          </label>

          {error && (
            <p role="alert" className="mt-4 text-sm text-warning">
              {error}
            </p>
          )}

          <div className="mt-5 flex flex-wrap items-center gap-2">
            <button
              onClick={() => void save(true)}
              disabled={!canPublish}
              className="h-11 rounded-full bg-brand px-5 text-sm font-medium text-white transition hover:bg-[#374169] disabled:opacity-40"
            >
              {initial.published ? "บันทึก" : "เผยแพร่"}
            </button>
            <button
              onClick={() => void save(false)}
              disabled={!canSave}
              className="h-11 rounded-full border border-line px-5 text-sm text-ink transition hover:bg-black/5 disabled:opacity-40"
            >
              {initial.published ? "เลิกเผยแพร่" : "บันทึกร่าง"}
            </button>
            {draft.id && (
              <button
                onClick={remove}
                disabled={busy}
                className="ml-auto flex h-11 items-center gap-1.5 rounded-full px-3 text-sm text-warning transition hover:bg-black/5 disabled:opacity-40"
              >
                <IconTrash size={17} /> ลบ
              </button>
            )}
          </div>
        </section>

        <section className="rounded-3xl bg-white p-5 lg:p-6" aria-label="ตัวอย่าง">
          <p className="text-sm text-ink/60">ตัวอย่างที่ผู้อ่านเห็น</p>
          <h2 className="mt-3 text-2xl leading-snug text-ink">{draft.question || "คำถาม"}</h2>
          <Blocks blocks={parseAnswer(draft.answer)} />
        </section>
      </div>
    </>
  );
}
