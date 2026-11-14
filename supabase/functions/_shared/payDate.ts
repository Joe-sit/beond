// Sanity-check the pay date the OCR read off a 50-ทวิ slip.
//
// Thai slips print the year in พ.ศ., often as two digits ("16/11/69"), and the
// model converts it to ค.ศ. itself. It gets that wrong in recognisable ways:
// a digit misread ("69" as "59" → 2016 instead of 2026), or the พ.ศ. year left
// unconverted (2569) or converted twice (1483). The result is a confirmed slip
// filed under a tax year a decade away, where the app never shows it.
//
// A slip someone is photographing now pays a coupon from the recent past or the
// next few weeks, so a date far outside that window is a misread, not a fact.
// Try the corrections those misreads imply and keep the one that lands in the
// window, nearest to today. If none does, the date is left as read: better a
// wrong date the user can see and edit than a silent guess.

const DAY = 86_400_000;
/** How far back a slip being scanned today can plausibly be dated. */
export const BACK_DAYS = 2 * 366;
/** And how far ahead (slips are issued at or just before payment). */
export const AHEAD_DAYS = 120;

export interface NormalizedPayDate {
  /** YYYY-MM-DD in ค.ศ., or null when there was nothing to read. */
  payDate: string | null;
  /** พ.ศ. tax year of that date. */
  taxYear: number | null;
  /** The date that was read, when it had to be corrected. */
  correctedFrom: string | null;
}

export function normalizePayDate(
  raw: string | null | undefined,
  readTaxYear: number | null | undefined,
  now: Date = new Date(),
): NormalizedPayDate {
  const m = raw?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) {
    return { payDate: raw ?? null, taxYear: readTaxYear ?? null, correctedFrom: null };
  }
  const [, y, mo, d] = m;
  const year = Number(y);
  const at = (yy: number) => Date.UTC(yy, Number(mo) - 1, Number(d));
  const from = now.getTime() - BACK_DAYS * DAY;
  const to = now.getTime() + AHEAD_DAYS * DAY;
  const fits = (yy: number) => at(yy) >= from && at(yy) <= to;

  if (fits(year)) {
    // As read. The model's own tax year is kept unless it disagrees with the
    // date, in which case the date wins — it is the field it reads directly.
    const taxYear = year + 543;
    return { payDate: raw!, taxYear, correctedFrom: null };
  }

  // A ±1–2 digit slip in the decade, or a พ.ศ./ค.ศ. mix-up either way.
  const candidates = [year + 10, year - 10, year + 20, year - 20, year - 543, year + 543]
    .filter(fits)
    .sort((a, b) => Math.abs(at(a) - now.getTime()) - Math.abs(at(b) - now.getTime()));
  const fixed = candidates[0];
  if (fixed === undefined) {
    return { payDate: raw!, taxYear: readTaxYear ?? year + 543, correctedFrom: null };
  }
  return {
    payDate: `${fixed}-${mo}-${d}`,
    taxYear: fixed + 543,
    correctedFrom: raw!,
  };
}
