import { useState } from "react";
import ChatThread from "../ChatThread";
import { useT } from "../../lib/i18n";
import { loadMyMessages, markRepliesRead, sendMyMessage, useLiveSupport, usePolling, type SupportMessage } from "../../lib/support";

/** Support chat, user side. Answered by an admin at /admin/support. */
export default function SupportView() {
  const t = useT();
  const [messages, setMessages] = useState<SupportMessage[] | null>(null);
  const [failed, setFailed] = useState(false);

  const load = async () => {
    try {
      const next = await loadMyMessages();
      setMessages(next);
      setFailed(false);
      if (next.some((m) => m.from_admin)) void markRepliesRead();
    } catch {
      setFailed(true);
    }
  };
  usePolling(() => void load());
  useLiveSupport("mine", () => void load());

  const send = async (body: string) => {
    try {
      await sendMyMessage(body);
    } catch (e) {
      return (e as Error).message.includes("support_rate_limit") ? t("support_too_many") : t("support_failed");
    }
    await load();
    return null;
  };

  return (
    <section className="flex h-[calc(100dvh-11rem)] w-full flex-col overflow-hidden rounded-3xl bg-white p-5 lg:h-full lg:p-8">
      <header className="shrink-0 border-b border-line pb-4">
        <h1 className="text-2xl font-medium leading-snug text-ink">{t("nav_support")}</h1>
        <p className="mt-1 text-sm leading-7 text-ink/60">{t("support_intro")}</p>
      </header>
      {failed && (
        <p role="alert" className="pt-3 text-sm text-warning">
          {t("support_load_failed")}
        </p>
      )}
      <ChatThread
        messages={messages}
        side="user"
        onSend={send}
        empty={t("support_empty")}
        placeholder={t("support_placeholder")}
        sendLabel={t("support_send")}
      />
    </section>
  );
}
