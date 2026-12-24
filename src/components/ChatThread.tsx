import { useEffect, useRef, useState } from "react";
import { IconSend } from "@tabler/icons-react";
import type { SupportMessage } from "../lib/support";

const time = (iso: string) =>
  new Date(iso).toLocaleString("th-TH", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Message list + composer, shared by the user's support page and the admin's. */
export default function ChatThread({
  messages,
  side,
  onSend,
  empty,
  placeholder,
  sendLabel,
}: {
  messages: SupportMessage[] | null;
  /** Whose screen this is; their own messages sit on the right. */
  side: "user" | "admin";
  /** Resolves to an error message, or null once sent. */
  onSend: (body: string) => Promise<string | null>;
  empty: string;
  placeholder: string;
  sendLabel: string;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const lastId = messages?.[messages.length - 1]?.id;

  // Only when something new arrives, so polling never yanks someone back down
  // while they are reading older messages.
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [lastId]);

  const send = async () => {
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    setError(null);
    const failed = await onSend(body);
    setBusy(false);
    if (failed) setError(failed);
    else setText("");
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={list} className="min-h-0 flex-1 overflow-y-auto py-4" aria-live="polite">
        {messages?.length === 0 && <p className="py-10 text-center text-sm leading-7 text-ink/60">{empty}</p>}
        <ul className="flex flex-col gap-3">
          {messages?.map((m) => {
            const mine = m.from_admin === (side === "admin");
            return (
              <li key={m.id} className={`flex flex-col ${mine ? "items-end" : "items-start"}`}>
                <p
                  className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-4 py-2.5 text-base leading-7 [overflow-wrap:anywhere] ${
                    mine ? "bg-brand text-white" : "bg-[#EEF1F5] text-ink"
                  }`}
                >
                  {m.body}
                </p>
                <span className="mt-1 px-1 text-xs text-ink/60">{time(m.created_at)}</span>
              </li>
            );
          })}
        </ul>
      </div>

      {error && (
        <p role="alert" className="pb-2 text-sm text-warning">
          {error}
        </p>
      )}
      <div className="flex shrink-0 items-end gap-2">
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            // Enter sends with a real keyboard; on a phone it stays a new line.
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
            if (!window.matchMedia("(pointer: fine)").matches) return;
            e.preventDefault();
            void send();
          }}
          maxLength={2000}
          rows={2}
          aria-label={placeholder}
          placeholder={placeholder}
          className="min-h-12 flex-1 resize-none rounded-2xl border border-line px-4 py-2.5 text-base leading-7 text-ink outline-none transition focus:border-brand-blue"
        />
        <button
          onClick={() => void send()}
          disabled={busy || !text.trim()}
          aria-label={sendLabel}
          className="flex size-12 shrink-0 items-center justify-center rounded-full bg-brand text-white transition hover:bg-[#374169] disabled:opacity-40"
        >
          <IconSend size={20} />
        </button>
      </div>
    </div>
  );
}
