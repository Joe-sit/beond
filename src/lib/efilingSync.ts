import type { TaxDoc } from "../hooks/usePortfolio";
import { getIssuerLogoUrl } from "./issuerLogo";

// One 40(4) income row as the beond browser extension expects it (matches the
// extension's `beond_bond_data` schema — see extension/README.md). The
// extension autofills these into efiling.rd.go.th, one row per payer.
export interface EfilingRow {
  issuer_name: string;
  issuer_tax_id: string;
  gross_interest: number;
  wht_amount: number;
  /** พ.ศ. The panel shows it, and warns when the open return is another year's. */
  tax_year: number;
  /** Where the app finds the payer's logo. Never sent as a link: see inlineLogo. */
  logo_url?: string | null;
}

// Envelope for the window→extension bridge (content script `bridge.js`). The
// extension only trusts messages with this exact marker + our own origin.
const BRIDGE_MARKER = "beond-efiling";

// Aggregate a tax year's slips into per-payer 40(4) rows. e-Filing groups income
// by payer (ผู้จ่ายเงินได้), so multiple coupons from one issuer collapse into a
// single row with summed gross + withholding. Only `confirmed` slips count —
// pending/unverified must never enter a real filing. Rows without a payer tax id
// can't be filed, so they're dropped (caller surfaces the count).
export function buildEfilingRows(docs: TaxDoc[], taxYear: number): EfilingRow[] {
  const byPayer = new Map<string, EfilingRow>();

  for (const d of docs) {
    if (d.status !== "confirmed") continue;
    if (d.taxYear !== taxYear) continue;
    const taxId = (d.payerTaxId ?? "").replace(/\D/g, "");
    if (taxId.length !== 13) continue; // needs a valid 13-digit payer id to file

    const row = byPayer.get(taxId);
    if (row) {
      row.gross_interest += d.grossAmount ?? 0;
      row.wht_amount += d.whtAmount ?? 0;
    } else {
      byPayer.set(taxId, {
        issuer_name: d.payerName ?? d.symbol ?? "",
        issuer_tax_id: taxId,
        logo_url: d.symbol ? getIssuerLogoUrl(d.symbol) : null,
        gross_interest: d.grossAmount ?? 0,
        wht_amount: d.whtAmount ?? 0,
        tax_year: taxYear,
      });
    }
  }

  return [...byPayer.values()].map((r) => ({
    ...r,
    gross_interest: Math.round(r.gross_interest * 100) / 100,
    wht_amount: Math.round(r.wht_amount * 100) / 100,
  }));
}

// How many confirmed slips in a year can't be filed (missing/short payer tax id)
// — shown as a warning so the user knows some slips were skipped.
export function countUnfilable(docs: TaxDoc[], taxYear: number): number {
  return docs.filter(
    (d) =>
      d.status === "confirmed" &&
      d.taxYear === taxYear &&
      (d.payerTaxId ?? "").replace(/\D/g, "").length !== 13,
  ).length;
}

// Round-trip a message to the extension bridge and resolve its ack (or false on
// timeout). Used both for presence detection (PING) and the actual sync.
function bridgeRequest(type: string, payload?: unknown, timeoutMs = 1500): Promise<boolean> {
  return new Promise((resolve) => {
    const nonce = Math.random().toString(36).slice(2);
    const onAck = (e: MessageEvent) => {
      if (e.source !== window) return;
      const d = e.data;
      if (d?.marker === BRIDGE_MARKER && d?.dir === "ack" && d?.nonce === nonce) {
        cleanup();
        resolve(Boolean(d.ok));
      }
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve(false);
    }, timeoutMs);
    function cleanup() {
      clearTimeout(timer);
      window.removeEventListener("message", onAck);
    }
    window.addEventListener("message", onAck);
    window.postMessage({ marker: BRIDGE_MARKER, dir: "req", type, nonce, payload }, window.location.origin);
  });
}

// Is the beond extension installed + its bridge active on this page?
export function detectExtension(): Promise<boolean> {
  return bridgeRequest("PING", undefined, 800);
}

// Fetch a logo and shrink it into a small data URL. The panel draws it on
// efiling.rd.go.th, where loading it from logo.dev would tell a third party who
// is on their tax return and when — so the pixels travel, not the link. Null on
// any failure; the panel then draws a monogram.
const LOGO_PX = 96;
const LOGO_TIMEOUT_MS = 2000;
async function inlineLogo(url: string | null | undefined): Promise<string | null> {
  if (!url) return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(LOGO_TIMEOUT_MS) });
    if (!res.ok) return null;
    const bmp = await createImageBitmap(await res.blob());
    const scale = Math.min(1, LOGO_PX / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bmp.width * scale));
    canvas.height = Math.max(1, Math.round(bmp.height * scale));
    canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
    return canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}

// Push rows into the extension's storage. Resolves true once the bridge acks the
// write; false if the extension isn't there or didn't respond.
export async function syncToExtension(rows: EfilingRow[]): Promise<boolean> {
  const payload = await Promise.all(
    rows.map(async ({ logo_url, ...row }) => ({ ...row, logo: await inlineLogo(logo_url) })),
  );
  return bridgeRequest("SYNC_BONDS", payload, 2500);
}
