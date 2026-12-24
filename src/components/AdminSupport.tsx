import { useEffect, useRef, useState } from "react";
import { IconChevronLeft } from "@tabler/icons-react";
import AdminTabs from "./AdminTabs";
import ChatThread from "./ChatThread";
import { supportAdmin, useLiveSupport, usePolling, type Conversation, type SupportMessage } from "../lib/support";

const when = (iso: string) => new Date(iso).toLocaleDateString("th-TH", { day: "numeric", month: "short" });

/** Support inbox: unanswered conversations first, then the chat itself. */
export default function AdminSupport() {
  const [list, setList] = useState<Conversation[] | null>(null);
  const [open, setOpen] = useState<Conversation | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    try {
      setList((await supportAdmin<{ conversations: Conversation[] }>({ action: "list" })).conversations);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  usePolling(() => void load());
  // One subscription for the page; the open chat reloads when `pings` moves.
  const [pings, setPings] = useState(0);
  useLiveSupport("inbox", () => {
    void load();
    setPings((n) => n + 1);
  });

  return (
    <div className="flex h-dvh flex-col bg-surface px-4 py-5 font-kanit lg:px-6">
      <div className="mx-auto flex min-h-0 w-full max-w-5xl flex-1 flex-col">
        <AdminTabs active="/admin/support" />
        {error && (
          <p role="alert" className="mb-3 rounded-2xl bg-white p-4 text-sm text-warning">
            โหลดข้อความไม่ได้: {error}
          </p>
        )}
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-[20rem_minmax(0,1fr)]">
          <section
            className={`min-h-0 overflow-y-auto rounded-3xl bg-white ${open ? "hidden lg:block" : ""}`}
            aria-label="รายการสนทนา"
          >
            {!list && !error && <div className="m-4 h-24 animate-pulse rounded-2xl bg-black/5" />}
            {list?.length === 0 && <p className="p-8 text-center text-sm text-ink/60">ยังไม่มีข้อความจากผู้ใช้</p>}
            <ul className="divide-y divide-line-soft">
              {list?.map((c) => (
                <li key={c.userId}>
                  <button
                    onClick={() => setOpen(c)}
                    aria-current={open?.userId === c.userId ? "true" : undefined}
                    className={`w-full px-5 py-4 text-left transition ${
                      open?.userId === c.userId ? "bg-[#43507F]/10" : "hover:bg-black/[0.02]"
                    }`}
                  >
                    <span className="flex items-baseline justify-between gap-3">
                      <span className="truncate text-base font-medium text-ink">{c.name}</span>
                      <span className="shrink-0 text-sm text-ink/60">{when(c.lastAt)}</span>
                    </span>
                    <span className="mt-0.5 block truncate text-sm text-ink/60">{c.lastBody}</span>
                    {c.waiting && <span className="mt-1 block text-sm font-medium text-warning">รอตอบ</span>}
                  </button>
                </li>
              ))}
            </ul>
          </section>

          <section className={`min-h-0 flex-col rounded-3xl bg-white p-5 ${open ? "flex" : "hidden lg:flex"}`}>
            {open ? (
              <Thread key={open.userId} conversation={open} pings={pings} onBack={() => setOpen(null)} onReplied={load} />
            ) : (
              <p className="m-auto text-sm text-ink/60">เลือกข้อความเพื่อตอบ</p>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

function Thread({
  conversation,
  pings,
  onBack,
  onReplied,
}: {
  conversation: Conversation;
  pings: number;
  onBack: () => void;
  onReplied: () => Promise<void>;
}) {
  const { userId, name } = conversation;
  const [messages, setMessages] = useState<SupportMessage[] | null>(null);
  const [failed, setFailed] = useState(false);

  const load = async () => {
    try {
      setMessages((await supportAdmin<{ messages: SupportMessage[] }>({ action: "thread", userId })).messages);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  };
  usePolling(() => void load());
  const latestLoad = useRef(load);
  useEffect(() => {
    latestLoad.current = load;
  });
  useEffect(() => {
    if (pings > 0) void latestLoad.current();
  }, [pings]);

  const send = async (body: string) => {
    try {
      await supportAdmin({ action: "reply", userId, body });
    } catch (e) {
      return (e as Error).message;
    }
    await Promise.all([load(), onReplied()]);
    return null;
  };

  return (
    <>
      <header className="flex shrink-0 items-center gap-2 border-b border-line pb-3">
        <button
          onClick={onBack}
          aria-label="กลับไปรายการ"
          className="flex size-11 items-center justify-center rounded-full text-brand transition hover:bg-black/5 lg:hidden"
        >
          <IconChevronLeft size={20} />
        </button>
        <h1 className="truncate text-lg font-medium text-ink">{name}</h1>
      </header>
      {failed && (
        <p role="alert" className="pt-3 text-sm text-warning">
          โหลดข้อความไม่ได้ กำลังลองใหม่
        </p>
      )}
      <ChatThread messages={messages} side="admin" onSend={send} empty="" placeholder="พิมพ์คำตอบ" sendLabel="ส่งคำตอบ" />
    </>
  );
}
