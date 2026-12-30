import { useT } from "../lib/i18n";

const OPTIONS = [
  [12, "freq_monthly"],
  [4, "freq_quarter"],
  [2, "freq_semi"],
  [1, "freq_annual"],
] as const;

// Asks how often a bond pays, for when no source could say. Starts with nothing
// chosen on purpose: a preselected guess gets saved unread, and the whole payout
// schedule is built from it.
export default function FrequencyPicker({ value, onChange }: { value: number | null; onChange: (f: number) => void }) {
  const t = useT();
  return (
    <div>
      <p className="text-sm font-medium text-black/60">{t("pick_freq")}</p>
      <div role="radiogroup" aria-label={t("pick_freq")} className="mt-2 grid grid-cols-2 gap-2">
        {OPTIONS.map(([f, label]) => (
          <button
            key={f}
            type="button"
            role="radio"
            aria-checked={value === f}
            onClick={() => onChange(f)}
            className={`rounded-full border px-3 py-2.5 text-sm font-medium transition ${
              value === f ? "border-[#43507F] bg-[#43507F] text-white" : "border-[#d9d9d9] bg-white text-ink hover:bg-[#F0F2F7]"
            }`}
          >
            {t(label)}
          </button>
        ))}
      </div>
      <p className="mt-2 text-xs text-black/50">{t("pick_freq_hint")}</p>
    </div>
  );
}
