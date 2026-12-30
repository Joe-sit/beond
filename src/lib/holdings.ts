import { supabase } from "./supabase";
import { deriveCouponSchedule } from "./couponSchedule";
import type { BondCandidate } from "./secApi";
import type { HoldingDetail } from "../hooks/usePortfolio";

// Insert one bond holding (+ its payout schedule) for a user, creating the shared
// bonds catalog row on demand. Throws on any failure (incl. a duplicate holding).
// Verification of the payer tax id is the CALLER's job (kept out so this stays a
// pure DB helper reusable from the add-bond flow and the slip-scan auto-add).
export async function createBondHolding(
  cand: BondCandidate,
  faceValue: number,
  freqV: number,
  ratingV: string,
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
    .select("id, coupon_freq")
    .eq("symbol", cand.symbol)
    .maybeSingle();

  // The catalog is read-only for browsers: a missing bond is created by the
  // database (create_bond, migration 0043), which never alters an existing row.
  if (!bond) {
    const { data: created, error: bondErr } = await supabase
      .rpc("create_bond", {
        p_symbol: cand.symbol,
        p_issuer: cand.issuer,
        p_coupon_rate: cand.couponRate ?? 0,
        p_total_installments:
          schedule.length ||
          (cand.termYears ? Math.max(1, Math.round(cand.termYears * 2)) : 4),
        p_maturity_date: cand.maturityDate,
        p_issue_date: cand.issueDate,
        p_coupon_freq: freqV,
        p_rating: ratingV || null,
      })
      .single<{ id: string; coupon_freq: number | null }>();
    if (bondErr) throw bondErr;
    bond = created;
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
    .insert({
      user_id: publicUserId,
      bond_id: bond!.id,
      face_value: faceValue,
      // Only when it differs from the catalog; null keeps following it.
      coupon_freq: bond!.coupon_freq === freqV ? null : freqV,
    })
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

// Change how much the user holds and rebuild that holding's payouts to match.
// The dates and rate come from the catalog row, which this never writes to.
export async function setHoldingFaceValue(h: HoldingDetail, faceValue: number): Promise<void> {
  if (!supabase) return;
  const schedule = deriveCouponSchedule({
    issueDate: h.issueDate,
    maturityDate: h.maturityDate,
    termYears: null,
    frequency: h.couponFreq ?? 2,
    couponRate: h.couponRate,
    faceValue,
  });
  const { error: upErr } = await supabase
    .from("holdings").update({ face_value: faceValue }).eq("id", h.id);
  if (upErr) throw upErr;
  const { error: delErr } = await supabase.from("payouts").delete().eq("holding_id", h.id);
  if (delErr) throw delErr;
  if (schedule.length) {
    const { error: payErr } = await supabase.from("payouts").insert(
      schedule.map((p) => ({
        holding_id: h.id,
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
    .select("id, face_value, coupon_freq, bonds(issue_date, maturity_date, coupon_freq, coupon_rate), payouts(payout_date)");
  if (error || !data) return false;
  type Row = {
    id: string;
    face_value: number;
    coupon_freq: number | null;
    bonds: { issue_date: string | null; maturity_date: string | null; coupon_freq: number | null; coupon_rate: number | null } | null;
    payouts: { payout_date: string }[];
  };
  let healed = false;
  for (const h of data as unknown as Row[]) {
    const b = h.bonds;
    // Only when the catalog is sure of the calendar.
    const frequency = h.coupon_freq ?? b?.coupon_freq;
    if (!b?.maturity_date || !frequency || b.coupon_rate == null) continue;
    const schedule = deriveCouponSchedule({
      issueDate: b.issue_date,
      maturityDate: b.maturity_date,
      termYears: null,
      frequency,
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

// Record that this holder's bond pays at a different frequency than the shared
// catalog says, then rebuild their payouts. Deliberately not written to `bonds`:
// that row is everyone's, and one slip is one person's evidence.
export async function setHoldingFrequency(holdingId: string, frequency: number): Promise<void> {
  if (!supabase) return;
  const { error } = await supabase.from("holdings").update({ coupon_freq: frequency }).eq("id", holdingId);
  if (error) throw error;
  await healStalePayouts();
}
