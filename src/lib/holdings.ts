import { supabase } from "./supabase";
import { deriveCouponSchedule } from "./couponSchedule";
import type { BondCandidate } from "./secApi";

// SEC doesn't classify bonds by industry — new bonds land in "unclassified".
const FALLBACK_SECTOR_ID = "other";

// Insert one bond holding (+ its payout schedule) for a user, creating the shared
// bonds catalog row on demand. Throws on any failure (incl. a duplicate holding).
// Verification of the payer tax id is the CALLER's job (kept out so this stays a
// pure DB helper reusable from the add-bond flow and the slip-scan auto-add).
export async function createBondHolding(
  cand: BondCandidate,
  faceValue: number,
  freqV: number,
  ratingV: string,
  payerTaxId: string | null,
  publicUserId: string,
): Promise<void> {
  if (!supabase) return;
  const schedule = deriveCouponSchedule({
    issueDate: cand.issueDate,
    maturityDate: cand.maturityDate,
    termYears: cand.termYears,
    frequency: freqV, // user-picked; SEC omits payment frequency
    couponRate: cand.couponRate,
    faceValue,
  });

  let { data: bond } = await supabase
    .from("bonds")
    .select("id")
    .eq("symbol", cand.symbol)
    .maybeSingle();

  if (!bond) {
    const { data: inserted, error: bondErr } = await supabase
      .from("bonds")
      .insert({
        symbol: cand.symbol,
        issuer: cand.issuer,
        sector_id: FALLBACK_SECTOR_ID,
        coupon_rate: cand.couponRate ?? 0,
        total_installments:
          schedule.length ||
          (cand.termYears ? Math.max(1, Math.round(cand.termYears * 2)) : 4),
        maturity_date: cand.maturityDate,
        issue_date: cand.issueDate,
        coupon_freq: freqV,
        rating: ratingV || null,
        payer_tax_id: payerTaxId,
      })
      .select("id")
      .single();
    if (bondErr) throw bondErr;
    bond = inserted;
  }

  // Block adding a bond already in this user's portfolio (same symbol → same
  // shared bond row → dup holding).
  const { data: existing } = await supabase
    .from("holdings")
    .select("id")
    .eq("user_id", publicUserId)
    .eq("bond_id", bond!.id)
    .limit(1);
  if (existing && existing.length) throw new Error(`หุ้นกู้ ${cand.symbol} มีอยู่ในพอร์ตแล้ว`);

  const { data: holding, error: holdErr } = await supabase
    .from("holdings")
    .insert({ user_id: publicUserId, bond_id: bond!.id, face_value: faceValue })
    .select("id")
    .single();
  if (holdErr) throw holdErr;

  // Seed this holding's payout timeline from the derived schedule.
  if (holding && schedule.length) {
    const { error: payErr } = await supabase.from("payouts").insert(
      schedule.map((p) => ({
        holding_id: holding.id,
        installment: p.installment,
        amount: p.amount,
        payout_date: p.date,
      })),
    );
    if (payErr) throw payErr;
  }
}

// The bonds row is a shared catalog: when its facts are corrected later (an
// edit, a better source), only the editor's own holding gets its payouts
// rebuilt — everyone else keeps a schedule derived from the old facts. ORI284C
// was added as semi-annual, later fixed to quarterly, and its holders kept 4
// coupons of a 7-coupon bond. So on load, rebuild any of this user's holdings
// whose stored payout dates no longer match the bond's derived calendar.
// Returns true when something was rebuilt (the caller re-reads).
export async function healStalePayouts(): Promise<boolean> {
  if (!supabase) return false;
  const { data, error } = await supabase
    .from("holdings")
    .select("id, face_value, bonds(issue_date, maturity_date, coupon_freq, coupon_rate), payouts(payout_date)");
  if (error || !data) return false;
  type Row = {
    id: string;
    face_value: number;
    bonds: { issue_date: string | null; maturity_date: string | null; coupon_freq: number | null; coupon_rate: number | null } | null;
    payouts: { payout_date: string }[];
  };
  let healed = false;
  for (const h of data as unknown as Row[]) {
    const b = h.bonds;
    // Only when the catalog is sure of the calendar.
    if (!b?.maturity_date || !b.coupon_freq || b.coupon_rate == null) continue;
    const schedule = deriveCouponSchedule({
      issueDate: b.issue_date,
      maturityDate: b.maturity_date,
      termYears: null,
      frequency: b.coupon_freq,
      couponRate: Number(b.coupon_rate),
      faceValue: Number(h.face_value),
    });
    if (!schedule.length) continue;
    const stored = h.payouts.map((p) => p.payout_date.slice(0, 10)).sort().join();
    if (stored === schedule.map((p) => p.date).join()) continue;
    const { error: delErr } = await supabase.from("payouts").delete().eq("holding_id", h.id);
    if (delErr) continue;
    const { error: payErr } = await supabase.from("payouts").insert(
      schedule.map((p) => ({
        holding_id: h.id,
        installment: p.installment,
        amount: p.amount,
        payout_date: p.date,
      })),
    );
    if (!payErr) healed = true;
  }
  return healed;
}

// Correct a bond's coupon frequency once a real slip has contradicted it, then
// rebuild this user's payouts. Other holders are healed on their next load.
export async function correctBondFrequency(
  h: { bondId: string; faceValue: number; couponRate: number; issueDate: string | null; maturityDate: string | null },
  frequency: number,
): Promise<void> {
  if (!supabase) return;
  const { length } = deriveCouponSchedule({
    issueDate: h.issueDate,
    maturityDate: h.maturityDate,
    termYears: null,
    frequency,
    couponRate: h.couponRate,
    faceValue: h.faceValue,
  });
  const { error } = await supabase
    .from("bonds").update({ coupon_freq: frequency, total_installments: length }).eq("id", h.bondId);
  if (error) throw error;
  await healStalePayouts();
}
