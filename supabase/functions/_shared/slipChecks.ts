// Second opinion on what the OCR read off a 50-ทวิ slip, from what beond already
// knows about the bond and about this user.
//
// The OCR reads each field in isolation. beond doesn't have to: the bond code
// gives the bond's real coupon calendar (issue, maturity, frequency), and the
// user's own saved slips say which coupons are already filed. A pay date that
// matches neither is almost certainly a misread — on 2026-11-13 a BRI275A
// coupon paid 16 Nov 2026 was read as 16 Nov 2016, confirmed, and filed under
// tax year 2559 where the app never showed it.
//
// Every finding is returned as an issue the confirm screens show the user. A
// correction is applied only when the evidence is unambiguous (same day and
// month as one of the bond's own coupon dates); otherwise the value is left as
// read and the issue just asks the user to look.

import type { SupabaseClient } from "jsr:@supabase/supabase-js@2";
import { AHEAD_DAYS, BACK_DAYS, normalizePayDate } from "./payDate.ts";
import { loadBondFacts } from "./autoHolding.ts";
import { deriveCouponSchedule } from "./couponSchedule.ts";

export interface SlipIssue {
  field: "pay_date";
  /** What the OCR read. */
  read: string | null;
  /** What beond believes it should be, when it can say. */
  suggested: string | null;
  /** One line for the user, in Thai. */
  message: string;
}

export interface PayDateCheck {
  payDate: string | null;
  taxYear: number | null;
  issues: SlipIssue[];
}

const DAY = 86_400_000;
const ms = (d: string) => Date.parse(`${d}T00:00:00Z`);
const thDate = (d: string) => {
  const [y, m, dd] = d.split("-").map(Number);
  const months = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
  // A year the OCR left in พ.ศ. is shown as is, not converted twice.
  return `${dd} ${months[m - 1]} ${y > 2400 ? y : y + 543}`;
};

/**
 * Check the pay date against time, the bond's coupon calendar and the user's
 * own history. `symbol` may be null (bond not identified) — then only the time
 * window applies.
 */
export async function checkPayDate(
  admin: SupabaseClient,
  opts: {
    userId: string;
    bondId: string | null;
    symbol: string | null;
    payerName: string | null;
    payDate: string | null;
    taxYear: number | null;
    /** The row being checked, excluded from the history lookup. */
    documentId?: string;
    now?: Date;
  },
): Promise<PayDateCheck> {
  const now = opts.now ?? new Date();
  const read = opts.payDate;
  const issues: SlipIssue[] = [];

  // 1. Time: a slip being photographed now pays a coupon from the last two
  //    years or the next few months.
  const norm = normalizePayDate(read, opts.taxYear, now);
  let payDate = norm.payDate;
  let taxYear = norm.taxYear;

  // 2. The bond's own coupon calendar.
  let schedule: string[] = [];
  let maturity: string | null = null;
  let issue: string | null = null;
  if (opts.symbol) {
    try {
      const facts = await loadBondFacts(admin, opts.symbol, opts.payerName);
      if (facts) {
        maturity = facts.maturityDate;
        issue = facts.issueDate;
        schedule = deriveCouponSchedule({
          issueDate: facts.issueDate,
          maturityDate: facts.maturityDate,
          termYears: facts.termYears ?? null,
          frequency: facts.frequency,
          couponRate: facts.couponRate ?? 1,
          faceValue: 1, // dates only
        }).map((p) => p.date);
      }
    } catch (e) {
      console.warn("checkPayDate: bond facts unavailable:", (e as Error).message);
    }
  }

  const md = (d: string) => d.slice(5); // MM-DD
  const near = (a: string, b: string, days: number) => Math.abs(ms(a) - ms(b)) <= days * DAY;

  if (read && schedule.length) {
    const onCalendar = (d: string) => schedule.some((c) => near(c, d, 10));
    if (!onCalendar(payDate ?? read)) {
      // The slip's day and month land on one of the bond's coupons in another
      // year: the year is what was misread. "Land on" allows a few days — a
      // coupon due on a weekend or holiday is paid on the next business day
      // (BRI275A's 14 Nov 2026 coupon paid on Monday the 16th). Keep the
      // slip's own day, take that coupon's year, nearest today.
      const inYear = (c: string) => `${c.slice(0, 4)}-${md(read)}`;
      // Only coupons a slip photographed today could plausibly be for.
      const plausible = (c: string) =>
        ms(c) >= now.getTime() - BACK_DAYS * DAY && ms(c) <= now.getTime() + AHEAD_DAYS * DAY;
      const sameDay = schedule
        .filter((c) => plausible(c) && near(c, inYear(c), 10))
        .sort((a, b) => Math.abs(ms(a) - now.getTime()) - Math.abs(ms(b) - now.getTime()));
      if (sameDay[0]) {
        payDate = inYear(sameDay[0]);
        taxYear = Number(payDate.slice(0, 4)) + 543;
      }
    }
  }

  // From here on, judge the date as corrected. A year the OCR left in พ.ศ.
  // (2569 for 2026) is the same date written the other way: fixed silently,
  // nothing for the user to check.
  const changed = !!read && !!payDate && payDate !== read && thDate(read) !== thDate(payDate);
  const offCalendar = !!payDate && schedule.length > 0 && !schedule.some((c) => near(c, payDate!, 10));

  if (changed && !offCalendar) {
    issues.push({
      field: "pay_date",
      read,
      suggested: payDate,
      message: schedule.length
        ? `ปีบนสลิปอาจอ่านผิด อ่านได้ ${thDate(read!)} ซึ่งไม่ตรงกับงวดจ่ายดอกเบี้ยของหุ้นกู้รุ่นนี้ จึงปรับเป็น ${thDate(payDate!)} — ตรวจกับสลิปอีกครั้ง`
        : `ปีบนสลิปอาจอ่านผิด อ่านได้ ${thDate(read!)} จึงปรับเป็น ${thDate(payDate!)} — ตรวจกับสลิปอีกครั้ง`,
    });
  } else if (offCalendar) {
    // Couldn't place it on the bond's calendar at all.
    const d = payDate!;
    const outside = (issue && ms(d) < ms(issue)) || (maturity && ms(d) > ms(maturity) + 10 * DAY);
    const next = schedule
      .filter((c) => ms(c) >= now.getTime() - 200 * DAY)
      .sort((a, b) => Math.abs(ms(a) - ms(d)) - Math.abs(ms(b) - ms(d)))[0];
    issues.push({
      field: "pay_date",
      read,
      suggested: null,
      message: outside
        ? `วันที่จ่าย ${thDate(d)} อยู่นอกอายุของหุ้นกู้รุ่นนี้ — ตรวจกับสลิปอีกครั้ง`
        : `วันที่จ่าย ${thDate(d)} ไม่ตรงกับงวดจ่ายดอกเบี้ยของหุ้นกู้รุ่นนี้${next ? ` (งวดที่ใกล้ที่สุดคือ ${thDate(next)})` : ""} — ตรวจกับสลิปอีกครั้ง`,
    });
  }

  // 3. The user's own history: this coupon may already be filed. (An exact
  //    duplicate is rejected outright elsewhere; this catches one a few days
  //    off, which is the same coupon read slightly differently.)
  if (opts.bondId && payDate) {
    const { data: prior } = await admin
      .from("tax_documents")
      .select("id, pay_date")
      .eq("user_id", opts.userId)
      .eq("bond_id", opts.bondId)
      .eq("status", "confirmed")
      .neq("id", opts.documentId ?? "00000000-0000-0000-0000-000000000000");
    const close = (prior ?? []).find(
      (p) => p.pay_date && p.pay_date !== payDate && near(p.pay_date as string, payDate!, 20),
    );
    if (close) {
      issues.push({
        field: "pay_date",
        read,
        suggested: null,
        message: `มีสลิปงวด ${thDate(close.pay_date as string)} ของหุ้นกู้รุ่นนี้บันทึกไว้แล้ว ใบนี้อาจเป็นงวดเดียวกัน — ตรวจก่อนบันทึก`,
      });
    }
  }

  return { payDate, taxYear, issues };
}
