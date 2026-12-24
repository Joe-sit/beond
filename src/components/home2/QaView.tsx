import { useState } from "react";
import { IconChevronLeft, IconPlus } from "@tabler/icons-react";
import { Blocks } from "../Learn";
import { useT } from "../../lib/i18n";
import { excerpt, parseAnswer, thaiDate, useQaThreads, type QaThread } from "../../lib/qa";

/** Published Q&A threads, read inside the dashboard. Same content as /learn/qa. */
export default function QaView({ isAdmin }: { isAdmin: boolean }) {
  const t = useT();
  const [open, setOpen] = useState<QaThread | null>(null);
  const { threads, failed } = useQaThreads();

  if (open) {
    return (
      <section className="flex h-full min-h-0 w-full flex-col overflow-hidden rounded-3xl bg-white">
        <header className="shrink-0 border-b border-line px-5 py-2 lg:px-8">
          <button
            onClick={() => setOpen(null)}
            className="flex h-11 items-center gap-1 rounded-full pr-3 text-sm text-brand transition hover:bg-black/5"
          >
            <IconChevronLeft size={18} />
            กระทู้ทั้งหมด
          </button>
        </header>
        <article className="min-h-0 flex-1 overflow-y-auto px-5 py-6 lg:px-8 lg:py-8">
          <div className="mx-auto max-w-[46rem]">
            <h1 className="text-2xl leading-snug text-ink">{open.question}</h1>
            <p className="mt-2 text-sm text-ink/60">อัปเดต {thaiDate(open.updated_at)}</p>
            <Blocks blocks={parseAnswer(open.answer)} />
          </div>
        </article>
      </section>
    );
  }

  return (
    <section className="flex h-full min-h-0 w-full flex-col overflow-hidden rounded-3xl bg-white p-5 lg:p-8">
      <header className="flex shrink-0 items-center justify-between gap-4">
        <h1 className="text-2xl text-ink">{t("nav_qa")}</h1>
        {isAdmin && (
          <a
            href="/admin/qa"
            className="flex h-11 shrink-0 items-center gap-1.5 rounded-full bg-brand px-5 text-sm font-medium text-white transition hover:bg-[#374169]"
          >
            <IconPlus size={18} />
            ตั้งกระทู้
          </a>
        )}
      </header>

      <div className="mt-5 min-h-0 flex-1 overflow-y-auto">
        {!threads && <div className="h-32 animate-pulse rounded-2xl bg-black/5" />}
        {threads?.length === 0 && (
          <p className="py-10 text-center text-sm text-ink/60">
            {failed ? "โหลดกระทู้ไม่ได้ ลองรีเฟรชอีกครั้ง" : "ยังไม่มีกระทู้"}
          </p>
        )}
        <ul className="divide-y divide-line-soft">
          {threads?.map((thread) => (
            <li key={thread.id}>
              <button
                onClick={() => setOpen(thread)}
                className="w-full rounded-2xl px-2 py-4 text-left transition hover:bg-black/5"
              >
                <h2 className="text-base leading-snug text-ink">{thread.question}</h2>
                <p className="mt-1 text-sm leading-7 text-ink/60">{excerpt(thread.answer)}</p>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
