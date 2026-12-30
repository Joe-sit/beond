import { deriveCouponSchedule } from "./couponSchedule";

const DAY = 86_400_000;

interface HeldBond {
  faceValue: number;
  couponRate: number;
  couponFreq: number | null;
  issueDate: string | null;
  maturityDate: string | null;
}

/**
 * Fact-check a bond's coupon frequency against a real slip. The gross amount is
 * face × rate × days / 365, so together with the pay date it says how long the
 * period was. Returns the frequency the slip points to when it contradicts the
 * stored one, else null.
 *
 * Deliberately quiet when the slip can't settle it: a first coupon often covers
 * the same days under two frequencies, and a mistyped face value fits none.
 */
export function frequencyFromSlip(bond: HeldBond, gross: number | null, payDate: string | null): number | null {
  if (!gross || gross <= 0 || !payDate || !bond.couponFreq || !bond.maturityDate) return null;
  const paid = Date.parse(payDate);
  const fits = (frequency: number) =>
    deriveCouponSchedule({
      issueDate: bond.issueDate,
      maturityDate: bond.maturityDate,
      termYears: null,
      frequency,
      couponRate: bond.couponRate,
      faceValue: bond.faceValue,
    }).some(
      // A few days' slack: coupons due on a holiday are paid the next business day.
      (p) => Math.abs(Date.parse(p.date) - paid) <= 10 * DAY && Math.abs(p.amount - gross) <= gross * 0.03,
    );
  if (fits(bond.couponFreq)) return null;
  const matches = [12, 4, 2, 1].filter(fits);
  return matches.length === 1 ? matches[0] : null;
}
