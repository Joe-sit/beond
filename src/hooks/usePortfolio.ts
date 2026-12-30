import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { supabase, supabaseEnabled } from "../lib/supabase";
import { getAnnualIncome } from "../lib/taxSettings";
import { healStalePayouts } from "../lib/holdings";
import {
  type AllocationHolding,
  type TimelineMonth,
} from "../data/mockData";
import { RATING_META, ratingFamily, ratingRank, type RatingFamily } from "../data/ratingMeta";

const THAI_MONTHS = [
  "มกราคม",
  "กุมภาพันธ์",
  "มีนาคม",
  "เมษายน",
  "พฤษภาคม",
  "มิถุนายน",
  "กรกฎาคม",
  "สิงหาคม",
  "กันยายน",
  "ตุลาคม",
  "พฤศจิกายน",
  "ธันวาคม",
];

interface HoldingRow {
  face_value: number;
  bonds: {
    symbol: string;
    rating: string | null;
    sectors: { id: string; label_th: string; color: string };
  };
}

// Group holdings by sector — the default allocation view.
function groupBySector(rows: HoldingRow[]): AllocationHolding[] {
  const map = new Map<string, AllocationHolding>();
  let total = 0;
  for (const row of rows) {
    const sector = row.bonds.sectors;
    const v = Number(row.face_value);
    total += v;
    const prev = map.get(sector.id);
    if (prev) prev.value += v;
    else map.set(sector.id, { id: sector.id, label: sector.label_th, color: sector.color, value: v, pct: 0 });
  }
  return [...map.values()]
    .map((h) => ({ ...h, pct: Math.round((h.value / total) * 100) }))
    .sort((a, b) => b.value - a.value);
}

// Group by individual bond series (one pillar per symbol), largest first.
// Distinct hue pool for the per-bond view, so every bond pillar/legend reads as
// its own colour instead of collapsing to its sector's shade. Assigned by sorted
// symbol (stable per bond) and cycled if there are more bonds than colours.
const BOND_PALETTE = [
  "#4A5AA8", "#5990D7", "#2FA8AD", "#5FB865",
  "#E0991B", "#E8763A", "#D95F8A", "#9B6FD0",
  "#3D7DD8", "#12A594", "#C6A015", "#6C7CC4",
  "#E05B5B", "#42B3C2", "#8FB43A", "#B072C9",
];

function groupByBond(rows: HoldingRow[]): AllocationHolding[] {
  const map = new Map<string, AllocationHolding>();
  let total = 0;
  for (const row of rows) {
    const sym = row.bonds.symbol;
    const v = Number(row.face_value);
    total += v;
    const prev = map.get(sym);
    if (prev) prev.value += v;
    else map.set(sym, { id: sym, label: sym, symbol: sym, color: "#4A5AA8", value: v, pct: 0 });
  }
  // Stable colour per bond: index into the palette by the symbol's sorted rank.
  const colorBy = new Map(
    [...map.keys()].sort().map((sym, i) => [sym, BOND_PALETTE[i % BOND_PALETTE.length]]),
  );
  return [...map.values()]
    .map((h) => ({ ...h, color: colorBy.get(h.id) ?? h.color, pct: Math.round((h.value / total) * 100) }))
    .sort((a, b) => b.value - a.value);
}

// Group holdings by credit-rating family (AAA…B, nonRate), safest first.
function groupByRating(rows: HoldingRow[]): AllocationHolding[] {
  const map = new Map<string, AllocationHolding>();
  let total = 0;
  for (const row of rows) {
    const fam = ratingFamily(row.bonds.rating);
    const v = Number(row.face_value);
    total += v;
    const prev = map.get(fam);
    if (prev) prev.value += v;
    else map.set(fam, { id: fam, label: RATING_META[fam].label, color: RATING_META[fam].color, value: v, pct: 0 });
  }
  return [...map.values()]
    .map((h) => ({ ...h, pct: Math.round((h.value / total) * 100) }))
    .sort((a, b) => ratingRank(a.id as RatingFamily) - ratingRank(b.id as RatingFamily));
}

interface PayoutRow {
  installment: number;
  amount: number;
  payout_date: string;
  holdings: {
    id: string;
    bonds: {
      symbol: string;
      issuer: string;
      sectors: { color: string } | null;
    };
  };
}

// Cross-component refresh bus: any write (add / delete / seed) calls
// notifyPortfolioChanged() and every mounted hook re-reads. Reliable even when
// Supabase Realtime isn't delivering events; realtime below is a bonus.
const portfolioListeners = new Set<() => void>();

export function notifyPortfolioChanged(): void {
  portfolioListeners.forEach((l) => l());
}

function subscribePortfolio(cb: () => void): () => void {
  portfolioListeners.add(cb);
  return () => {
    portfolioListeners.delete(cb);
  };
}

// True once Supabase reports an authenticated session. Data loads gate on this so
// the first (pre-auth) render stays on the SKELETON instead of flashing an empty
// portfolio — the app mounts HomeDashboard with a placeholder profile while the
// LINE→Supabase session exchange is still in flight, and RLS returns 0 rows until
// it lands. Flipping true fires notifyPortfolioChanged() so every mounted hook
// reloads with real data (no hard refresh needed).
let sessionReady = !supabaseEnabled; // no Supabase (dev/mock) → nothing to wait for
if (supabaseEnabled && supabase) {
  supabase.auth.getSession().then(({ data }) => {
    if (data.session && !sessionReady) { sessionReady = true; notifyPortfolioChanged(); }
  });
  supabase.auth.onAuthStateChange((event, session) => {
    if (session) {
      const was = sessionReady;
      sessionReady = true;
      if (!was || event === "SIGNED_IN" || event === "TOKEN_REFRESHED") notifyPortfolioChanged();
    } else if (event === "SIGNED_OUT") {
      sessionReady = false;
    }
  });
  // Safety net: if no session ever lands (e.g. the LINE-profile fallback where the
  // DB session couldn't be minted), release the gate after a grace period so the UI
  // renders — empty under RLS — instead of hanging on the skeleton forever.
  setTimeout(() => { if (!sessionReady) { sessionReady = true; notifyPortfolioChanged(); } }, 6000);
}

// Re-runs `onChange` whenever a Postgres change lands on `table` (Supabase
// Realtime), so views stay live without a page reload. Needs the table in the
// `supabase_realtime` publication (migration 0006).
function useRealtimeRefetch(table: string, onChange: () => void) {
  // Unique per hook instance — two hooks watching the same table (e.g.
  // allocation + holdings both watch "holdings") must not share a channel name,
  // or the second .on() throws "callbacks ... after subscribe()".
  const channelId = useRef(Math.random().toString(36).slice(2));
  useEffect(() => {
    if (!supabaseEnabled || !supabase) return;
    const channel = supabase
      .channel(`rt-${table}-${channelId.current}`)
      .on("postgres_changes", { event: "*", schema: "public", table }, () => onChange())
      .subscribe();
    return () => {
      supabase?.removeChannel(channel);
    };
  }, [table, onChange]);
}

// Allocation grouped by sector. Falls back to mock data until Supabase is
// configured and seeded; live-refreshes on holdings changes.
export function useAllocation(groupBy: "sector" | "rating" | "bond" = "sector"): {
  holdings: AllocationHolding[];
  loading: boolean;
  refetch: () => void;
} {
  // Real data is the only source — never fabricated. No Supabase (or an empty
  // DB) reads as empty, not fake.
  const [holdings, setHoldings] = useState<AllocationHolding[]>([]);
  const [loading, setLoading] = useState(supabaseEnabled);

  const load = useCallback(async () => {
    if (!supabaseEnabled || !supabase) return;
    if (!sessionReady) return; // stay on skeleton until signed in; auth listener refetches
    const { data, error } = await supabase
      .from("holdings")
      .select("face_value, bonds(symbol, rating, sectors(id, label_th, color))");
    if (error) {
      setLoading(false);
      return;
    }
    const rows = data as unknown as HoldingRow[];
    setHoldings(
      !rows.length
        ? []
        : groupBy === "rating"
          ? groupByRating(rows)
          : groupBy === "bond"
            ? groupByBond(rows)
            : groupBySector(rows),
    );
    setLoading(false);
  }, [groupBy]);

  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => subscribePortfolio(load), [load]);
  useRealtimeRefetch("holdings", load);

  return { holdings, loading, refetch: load };
}

// Per-holding detail for the manage/CRUD view — carries the bond attributes
// needed to re-derive the payout schedule when a holding is edited.
export interface HoldingDetail {
  id: string;
  bondId: string;
  faceValue: number;
  symbol: string;
  issuer: string;
  sectorId: string;
  rating: string | null;
  couponRate: number;
  couponFreq: number | null; // the holder's own correction, else the catalog's
  issueDate: string | null;
  maturityDate: string | null;
  totalInstallments: number;
  payerTaxId: string | null; // bonds.payer_tax_id — 13-digit payer id (e-filing)
  payerTaxIdVerified: boolean; // true once DBD confirmed the id belongs to the issuer
  payerVerifiedName: string | null; // official juristic name DBD returned
}

interface HoldingDetailRow {
  id: string;
  bond_id: string;
  face_value: number;
  coupon_freq: number | null;
  bonds: {
    symbol: string;
    issuer: string;
    sector_id: string;
    rating: string | null;
    coupon_rate: number;
    coupon_freq: number | null;
    issue_date: string | null;
    maturity_date: string | null;
    total_installments: number;
    payer_tax_id: string | null;
    payer_tax_id_verified: boolean | null;
    payer_verified_name: string | null;
  } | null;
}

// The signed-in user's holdings with their bond details; live-refreshes on any
// portfolio change (add / edit / delete from web or the LINE bot).
export function useHoldings(): {
  holdings: HoldingDetail[];
  loading: boolean;
  error: boolean;
  refetch: () => void;
} {
  const [holdings, setHoldings] = useState<HoldingDetail[]>([]);
  const [loading, setLoading] = useState(supabaseEnabled);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    if (!supabaseEnabled || !supabase) return;
    if (!sessionReady) return; // stay on skeleton until signed in; auth listener refetches
    setError(false);
    const { data, error } = await supabase
      .from("holdings")
      .select(
        "id, bond_id, face_value, coupon_freq, bonds(symbol, issuer, sector_id, rating, coupon_rate, coupon_freq, issue_date, maturity_date, total_installments, payer_tax_id, payer_tax_id_verified, payer_verified_name)",
      )
      .order("id");
    // Surface the failure (don't leave the UI stuck on the skeleton, and don't
    // render a real empty state as if the user genuinely has no holdings).
    if (error) {
      setError(true);
      setLoading(false);
      return;
    }
    const rows = (data as unknown as HoldingDetailRow[])
      .filter((r) => r.bonds)
      .map((r) => ({
        id: r.id,
        bondId: r.bond_id,
        faceValue: Number(r.face_value),
        symbol: r.bonds!.symbol,
        issuer: r.bonds!.issuer,
        sectorId: r.bonds!.sector_id,
        rating: r.bonds!.rating,
        couponRate: Number(r.bonds!.coupon_rate),
        couponFreq: r.coupon_freq ?? r.bonds!.coupon_freq,
        issueDate: r.bonds!.issue_date,
        maturityDate: r.bonds!.maturity_date,
        totalInstallments: r.bonds!.total_installments,
        payerTaxId: r.bonds!.payer_tax_id,
        payerTaxIdVerified: r.bonds!.payer_tax_id_verified ?? false,
        payerVerifiedName: r.bonds!.payer_verified_name,
      }));
    setHoldings(rows);
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => subscribePortfolio(load), [load]);
  useRealtimeRefetch("holdings", load);

  return { holdings, loading, error, refetch: load };
}

let payoutsHealed = false;

// Twelve-month payout timeline (BE year). Real data only; live-refreshes on
// payouts changes so adding a bond updates it in real time.

export function useTimeline(): {
  months: TimelineMonth[];
  loading: boolean;
  refetch: () => void;
} {
  const [months, setMonths] = useState<TimelineMonth[]>([]);
  const [loading, setLoading] = useState(supabaseEnabled);

  const load = useCallback(async () => {
    if (!supabaseEnabled || !supabase) return;
    if (!sessionReady) return; // stay on skeleton until signed in; auth listener refetches
    // Once per session: rebuild payouts left behind by a corrected bond row
    // (lib/holdings healStalePayouts) before drawing them.
    if (!payoutsHealed) {
      payoutsHealed = true;
      await healStalePayouts();
    }
    const { data, error } = await supabase
      .from("payouts")
      .select(
        "installment, amount, payout_date, holdings!inner(id, bonds(symbol, issuer, sectors(color)))",
      )
      .order("payout_date");
    if (error) {
      setLoading(false);
      return;
    }
    if (!data.length) {
      setMonths([]);
      setLoading(false);
      return;
    }
    const rows = data as unknown as PayoutRow[];
    // Continuous month timeline spanning the start year through the year of the
    // final payout, so the user can scroll all the way to their last coupon.
    // Start = last year when it has payouts (its return is filed January to
    // April, so it can't vanish on New Year's Day), else this year, else the
    // next upcoming one, else the earliest. End = the last payout year.
    const years = [
      ...new Set(rows.map((r) => new Date(r.payout_date).getFullYear())),
    ].sort((a, b) => a - b);
    const now = new Date().getFullYear();
    const startYear = Math.min(
      years.find((y) => y >= now - 1) ?? years[0],
      years[years.length - 1],
    );
    const endYear = years[years.length - 1];
    const skeleton: TimelineMonth[] = [];
    for (let y = startYear; y <= endYear; y++) {
      for (let i = 0; i < THAI_MONTHS.length; i++) {
        skeleton.push({
          id: `m-${y}-${i}`,
          month: THAI_MONTHS[i],
          year: String(y + 543),
          payouts: [],
        });
      }
    }
    // Count each holding's own coupons: the catalog total is for the catalog's
    // frequency, which this holder may have corrected.
    const totals = new Map<string, number>();
    for (const r of rows) totals.set(r.holdings.id, Math.max(totals.get(r.holdings.id) ?? 0, Number(r.installment)));
    const idxOf = (y: number, m: number) => (y - startYear) * 12 + m;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    for (const row of rows) {
      const d = new Date(row.payout_date);
      if (d.getFullYear() < startYear || d.getFullYear() > endYear) continue;
      const bond = row.holdings.bonds;
      const total = totals.get(row.holdings.id)!;
      skeleton[idxOf(d.getFullYear(), d.getMonth())].payouts.push({
        id: `${row.holdings.id}-${row.installment}`,
        issuer: bond.issuer,
        symbol: bond.symbol,
        installment: `${row.installment}/${total}`,
        payoutDate: d.toLocaleDateString("en-GB", {
          day: "numeric",
          month: "short",
          year: "numeric",
        }),
        payoutISO: row.payout_date.slice(0, 10),
        amount: Number(row.amount),
        color: bond.sectors?.color ?? undefined,
        // Bond fully redeemed once its last coupon has been paid.
        completed: Number(row.installment) === total && d < today,
      });
    }
    setMonths(skeleton);
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => subscribePortfolio(load), [load]);
  useRealtimeRefetch("payouts", load);

  return { months, loading, refetch: load };
}

// Withholding-tax credits from OCR'd 50-ทวิ slips (added via the LINE bot),
// live-syncing into the web app. Only the fields a 40(4) filing needs — no
// national ID is ever stored.
export interface TaxDoc {
  id: string;
  source: string | null; // "web_upload" (in-app) vs LINE channel sources
  status: "pending" | "confirmed" | "rejected";
  payerName: string | null;
  payerTaxId: string | null;
  symbol: string | null;
  incomeSubtype: string | null;
  grossAmount: number | null;
  whtAmount: number | null;
  whtRate: number | null;
  payDate: string | null;
  taxYear: number | null;
}

interface TaxDocRow {
  id: string;
  source: string | null;
  status: TaxDoc["status"];
  payer_name: string | null;
  payer_tax_id: string | null;
  income_subtype: string | null;
  gross_amount: number | null;
  wht_amount: number | null;
  wht_rate: number | null;
  pay_date: string | null;
  tax_year: number | null;
  bonds: { symbol: string } | null;
}

export function useTaxCredits(): { docs: TaxDoc[]; loading: boolean; refetch: () => void } {
  const [docs, setDocs] = useState<TaxDoc[]>([]);
  const [loading, setLoading] = useState(supabaseEnabled);

  const load = useCallback(async () => {
    if (!supabaseEnabled || !supabase) return;
    if (!sessionReady) return; // stay on skeleton until signed in; auth listener refetches
    const { data, error } = await supabase
      .from("tax_documents")
      .select(
        "id, source, status, payer_name, payer_tax_id, income_subtype, gross_amount, wht_amount, wht_rate, pay_date, tax_year, bonds(symbol)",
      )
      .neq("status", "rejected")
      .order("pay_date", { ascending: false, nullsFirst: false });
    if (error) {
      setLoading(false);
      return;
    }
    setDocs(
      (data as unknown as TaxDocRow[]).map((r) => ({
        id: r.id,
        source: r.source,
        status: r.status,
        payerName: r.payer_name,
        payerTaxId: r.payer_tax_id,
        symbol: r.bonds?.symbol ?? null,
        incomeSubtype: r.income_subtype,
        grossAmount: r.gross_amount === null ? null : Number(r.gross_amount),
        whtAmount: r.wht_amount === null ? null : Number(r.wht_amount),
        whtRate: r.wht_rate === null ? null : Number(r.wht_rate),
        payDate: r.pay_date,
        taxYear: r.tax_year === null ? null : Number(r.tax_year),
      })),
    );
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => subscribePortfolio(load), [load]);
  useRealtimeRefetch("tax_documents", load);

  return { docs, loading, refetch: load };
}

// Detects coupon payouts that flipped to "confirmed" since the previous docs
// snapshot and returns their payoutIds for a one-shot animation. Keyed by the
// *matched* payout (not the slip's raw date) so the cube pop + card glow land on
// the right month. Keys stay set ~1s, then clear; the initial load is skipped so
// existing confirmations don't all animate on mount.
export function useJustConfirmed(timeline: TimelineMonth[], docs: TaxDoc[]): Set<string> {
  const prev = useRef<Set<string> | null>(null);
  // Data (docs + timeline) arrives async after mount, so the first populated
  // snapshot would otherwise look "all new". Ignore matches during the initial
  // settle window; only animate confirmations that land mid-session.
  const mountedAt = useRef(Date.now());
  const [fresh, setFresh] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    const now = new Set(matchConfirmedPayouts(timeline, docs).keys());
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (prev.current && Date.now() - mountedAt.current > 5000) {
      const added: string[] = [];
      now.forEach((k) => {
        if (!prev.current!.has(k)) added.push(k);
      });
      if (added.length) {
        setFresh(new Set(added));
        timer = setTimeout(() => setFresh(new Set()), 1000);
      }
    }
    prev.current = now;
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [timeline, docs]);
  return fresh;
}

// Matches confirmed 50-ทวิ slips to the coupon payouts they belong to. A slip's
// pay_date can drift from the scheduled payout_date by a couple of weeks (coupon
// accrues end-of-month, is paid early next month), so we match on symbol +
// nearest payout date within a 45-day window rather than exact month. Coupons
// are ≥ ~1 quarter apart, so the window maps unambiguously; each payout takes at
// most one slip. Returns payoutId → the matched doc.
export function matchConfirmedPayouts(timeline: TimelineMonth[], docs: TaxDoc[]): Map<string, TaxDoc> {
  const WINDOW = 45 * 86_400_000;
  const all = timeline.flatMap((m) =>
    m.payouts
      .filter((p) => p.payoutISO)
      .map((p) => ({ id: p.id, symbol: p.symbol, t: new Date(p.payoutISO as string).getTime() })),
  );
  const map = new Map<string, TaxDoc>();
  const claimed = new Set<string>();
  for (const d of docs) {
    if (d.status !== "confirmed" || !d.symbol || !d.payDate) continue;
    const dt = new Date(d.payDate).getTime();
    let best: { id: string; diff: number } | null = null;
    for (const p of all) {
      if (p.symbol !== d.symbol || claimed.has(p.id)) continue;
      const diff = Math.abs(p.t - dt);
      if (diff <= WINDOW && (!best || diff < best.diff)) best = { id: p.id, diff };
    }
    if (best) {
      claimed.add(best.id);
      map.set(best.id, d);
    }
  }
  return map;
}

// Current Thai tax year in the Buddhist calendar (พ.ศ.).
export function currentTaxYearBE(): number {
  return new Date().getFullYear() + 543;
}

// The timeline year (BE string, e.g. "2568") the user is currently viewing in
// the interest chart, shared with the hero income header so its headline total
// tracks whichever year the chart shows. The timeline owns writes; the header
// reads. Module-level so the two sibling components stay in sync without a
// provider wrapping them.
let viewedYearBE: string | null = null;
const viewedYearListeners = new Set<() => void>();

export function setViewedYear(year: string | null): void {
  if (year === viewedYearBE) return;
  viewedYearBE = year;
  viewedYearListeners.forEach((l) => l());
}

export function useViewedYear(): string | null {
  return useSyncExternalStore(
    (cb) => {
      viewedYearListeners.add(cb);
      return () => viewedYearListeners.delete(cb);
    },
    () => viewedYearBE,
    () => viewedYearBE,
  );
}

// Total coupon income received/scheduled in a given calendar year — the
// headline number in the hero. Defaults to the current year; the hero passes
// the year the user is viewing in the timeline. Live-refreshes on payout changes.
export function useAnnualIncome(yearCE?: number): { total: number } {
  const year = yearCE ?? new Date().getFullYear();
  const [total, setTotal] = useState(0);

  const load = useCallback(async () => {
    if (!supabaseEnabled || !supabase) return;
    if (!sessionReady) return; // stay on skeleton until signed in; auth listener refetches
    const { data, error } = await supabase
      .from("payouts")
      .select("amount")
      .gte("payout_date", `${year}-01-01`)
      .lte("payout_date", `${year}-12-31`);
    if (error) return;
    setTotal((data as { amount: number }[]).reduce((s, p) => s + Number(p.amount), 0));
  }, [year]);

  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => subscribePortfolio(load), [load]);
  useRealtimeRefetch("payouts", load);

  return { total };
}

// The user's OWN entered annual (net taxable) income, persisted per user. Distinct
// from useAnnualIncome above (that's coupon income earned in a year). Re-reads on
// notifyPortfolioChanged() — the tax-base page fires it after saving — so every
// tax card stays in sync. `income` is null until loaded / when unset.
export function useUserIncome(): { income: number | null; loading: boolean; refetch: () => void } {
  const [income, setIncome] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!sessionReady) return; // stay on skeleton until signed in; auth listener refetches
    const v = await getAnnualIncome();
    setIncome(v);
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);
  useEffect(() => subscribePortfolio(load), [load]);

  return { income, loading, refetch: load };
}

// Portfolio-level summary stats derived from the signed-in user's holdings:
// total invested, face-value-weighted average coupon, and weighted average
// years remaining to maturity.
export interface PortfolioStats {
  totalValue: number;
  avgCoupon: number;
  avgRemainingYears: number;
  loading: boolean;
  error: boolean;
}

export function usePortfolioStats(): PortfolioStats {
  const { holdings, loading, error } = useHoldings();
  const totalValue = holdings.reduce((s, h) => s + h.faceValue, 0);
  if (!holdings.length) return { totalValue: 0, avgCoupon: 0, avgRemainingYears: 0, loading, error };

  // Coupon = yield on invested capital, so it's face-value-weighted (a big
  // holding pulls the average toward its rate). Remaining years = a plain
  // per-bond average (each bond counts the same), matching beBond.
  const now = Date.now();
  const YEAR_MS = 365.25 * 24 * 60 * 60 * 1000;

  const avgCoupon = totalValue
    ? holdings.reduce((s, h) => s + h.couponRate * h.faceValue, 0) / totalValue
    : 0;

  const dated = holdings.filter((h) => h.maturityDate);
  const avgRemainingYears = dated.length
    ? dated.reduce(
        (s, h) => s + Math.max(0, (new Date(h.maturityDate!).getTime() - now) / YEAR_MS),
        0,
      ) / dated.length
    : 0;

  return { totalValue, avgCoupon, avgRemainingYears, loading, error };
}
