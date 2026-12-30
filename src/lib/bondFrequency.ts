import { overrideFor } from "../data/couponOverrides";
import { fetchThaibmaFeature } from "./secApi";
import { supabase } from "./supabase";

// How many coupons a year a bond pays, or null when nobody can say. Never falls
// back to a guess: the SEC feed carries no frequency at all, so the old "assume
// semi-annual" default silently built wrong schedules (ORI284C).
export async function resolveFrequency(symbol: string, known: number | null = null): Promise<number | null> {
  const sym = symbol.trim().toUpperCase();
  const local = overrideFor(sym)?.frequency ?? known;
  if (local) return local;
  // Already in the shared catalog: that row drives every holder's schedule.
  if (supabase) {
    const { data } = await supabase.from("bonds").select("coupon_freq").eq("symbol", sym).maybeSingle();
    if (data?.coupon_freq) return Number(data.coupon_freq);
  }
  return (await fetchThaibmaFeature(sym))?.frequency ?? null;
}
