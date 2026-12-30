// End-to-end test of the real, unpacked extension in Chromium.
//
//   npm run test:ext
//
// Both sites are answered locally: the beond origin by a blank page (the bridge
// only needs the origin) and efiling.rd.go.th by extension/test/form.html, so
// nothing here ever touches the Revenue Department's servers.
import { chromium } from "playwright";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const EXT = resolve("extension");
const FORM = readFileSync(join(EXT, "test/form.html"), "utf8");
const APP = "https://beond-dashboard.vercel.app/";
const RD = "https://efiling.rd.go.th/rd-efiling-web/tax/pit/pnd9091/";
const BOND_TYPE = "ดอกเบี้ย (เฉพาะที่ไม่เลือกเสียภาษีในอัตราร้อยละ 15.0)/เงินเทียบเท่าเงินปันผลจาก THAI NVDR";
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const SHOTS = process.argv[2]; // optional folder for screenshots

const ROWS = [
  { issuer_name: "บมจ. บีทีเอส กรุ๊ป โฮลดิ้งส์", issuer_tax_id: "0107536000421", gross_interest: 47830.14, wht_amount: 7174.52, tax_year: 2569, logo: PNG },
  { issuer_name: "บมจ. แสนสิริ", issuer_tax_id: "0107537002460", gross_interest: 38460, wht_amount: 5769, tax_year: 2569, logo: "https://img.logo.dev/x.com" },
  { issuer_name: "บมจ. บริทาเนีย", issuer_tax_id: "0107564000294", gross_interest: 24120.55, wht_amount: 3618.08, tax_year: 2569, logo: null },
];
const OTHER = { type: BOND_TYPE, gross: "1000", wht: "150", id: "0107555000111" };
const DEPOSIT = { type: "ดอกเบี้ยเงินฝากธนาคาร", gross: "900", wht: "135", id: ROWS[0].issuer_tax_id };

let failed = 0;
function check(name, ok, detail) {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok || detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
}

const profile = mkdtempSync(join(tmpdir(), "beond-ext-test-"));
const ctx = await chromium.launchPersistentContext(profile, {
  channel: "chromium",
  headless: true,
  viewport: { width: 1280, height: 800 },
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});
// An unpacked extension's id is a hash of the folder it was loaded from.
const id = [...createHash("sha256").update(EXT).digest("hex").slice(0, 32)]
  .map((c) => String.fromCharCode(97 + parseInt(c, 16)))
  .join("");

const outside = [];
await ctx.route("**/*", (route) => {
  const url = new URL(route.request().url());
  const html = (body) => route.fulfill({ contentType: "text/html; charset=utf-8", body });
  if (url.protocol === "chrome-extension:" || url.protocol === "data:") return route.continue();
  if (url.origin + "/" === APP) return html("<!doctype html><title>app</title>");
  if (url.hostname === "efiling.rd.go.th") return html(url.pathname.endsWith("/home") ? "<!doctype html><h1>หน้าหลัก</h1>" : FORM);
  outside.push(url.href);
  return route.abort();
});

const app = await ctx.newPage();
await app.goto(APP);
const send = (type, payload) =>
  app.evaluate(
    ({ type, payload }) =>
      new Promise((done) => {
        const nonce = String(Math.random());
        window.addEventListener("message", (e) => e.data?.dir === "ack" && e.data.nonce === nonce && done(e.data.ok));
        window.postMessage({ marker: "beond-efiling", dir: "req", type, nonce, payload }, location.origin);
        setTimeout(() => done("timeout"), 3000);
      }),
    { type, payload },
  );
const popup = async () => {
  const page = await ctx.newPage();
  await page.goto(`chrome-extension://${id}/popup/popup.html`);
  await page.waitForFunction(() => !document.getElementById("status").textContent.startsWith("กำลัง"));
  return page;
};
const form = async (rows, { year = 2569, extra = "" } = {}) => {
  const page = await ctx.newPage();
  await page.goto(`${RD}${year}?rows=${encodeURIComponent(JSON.stringify(rows))}${extra}`);
  await page.waitForSelector("#beond-efiling-panel .beond-card");
  await page.waitForTimeout(700); // the panel's own rescan debounce
  return page;
};
const fill = async (page) => {
  await page.click(".beond-primary");
  await page.waitForFunction(() => /^กรอกได้|^กรอกแล้ว/.test(document.querySelector(".beond-primary").textContent), null, { timeout: 30_000 });
  return page.textContent(".beond-primary");
};
const model = (page) => page.evaluate(() => window.model);
const sub = (page) => page.textContent("#beond-efiling-panel .beond-sub");
const isRow = (m, r) => m && m.type === BOND_TYPE && m.id === r.issuer_tax_id && Number(m.gross) === r.gross_interest && Number(m.wht) === r.wht_amount;

try {
  // ── hand-over from the app ───────────────────────────────────────────────
  check("bridge answers PING", (await send("PING")) === true);
  let pop = await popup();
  check("popup is empty before a sync", (await pop.textContent("#status")).startsWith("ยังไม่มีข้อมูล") && (await pop.isHidden("#clear")));
  await pop.close();
  check("bad tax id is refused whole", (await send("SYNC_BONDS", [ROWS[0], { ...ROWS[1], issuer_tax_id: "123" }])) === false);
  check("negative amount is refused", (await send("SYNC_BONDS", [{ ...ROWS[0], gross_interest: -1 }])) === false);
  check("rows are accepted", (await send("SYNC_BONDS", ROWS)) === true);
  pop = await popup();
  check("popup shows the year and payers", /ปีภาษี 2569 · 3 ผู้จ่าย/.test(await pop.textContent("#status")), await pop.textContent("#status"));
  const stored = await pop.evaluate(() => chrome.storage.local.get(null));
  check("inline logo kept, linked logo dropped", stored.beond_bond_data[0].logo === PNG && stored.beond_bond_data[1].logo === null);
  if (SHOTS) await pop.screenshot({ path: `${SHOTS}/popup.png` });

  // ── filling ──────────────────────────────────────────────────────────────
  // Independent forms, so they run side by side.
  const fills = {
    "empty form": async (name) => {
      const page = await form([{}]);
      check(`${name}: panel names the year`, /ปีภาษี 2569/.test(await sub(page)), await sub(page));
      check(`${name}: button reports 3`, (await fill(page)) === "กรอกแล้ว 3");
      const m = await model(page);
      check(`${name}: three rows, right figures`, m.length === 3 && ROWS.every((r, i) => isRow(m[i], r)), m);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/filled.png` });
      await page.waitForFunction(() => document.querySelector(".beond-primary").textContent === "กรอกซ้ำ");
      await fill(page);
      check(`${name}: filling again adds nothing`, (await model(page)).length === 3, await model(page));
      await page.close();
    },
    "other payer first": async (name) => {
      const page = await form([OTHER]);
      check(`${name}: button reports 3`, (await fill(page)) === "กรอกแล้ว 3");
      const m = await model(page);
      check(`${name}: left alone`, JSON.stringify(m[0]) === JSON.stringify(OTHER), m[0]);
      check(`${name}: ours go below`, m.length === 4 && ROWS.every((r, i) => isRow(m[i + 1], r)), m);
      await page.close();
    },
    "same payer, other income type": async (name) => {
      const page = await form([DEPOSIT, {}]);
      await fill(page);
      const m = await model(page);
      check(`${name}: left alone`, JSON.stringify(m[0]) === JSON.stringify(DEPOSIT), m[0]);
      check(`${name}: ours added`, m.length === 4 && isRow(m[1], ROWS[0]), m);
      await page.close();
    },
    "our payer with old figures": async (name) => {
      const page = await form([{ ...OTHER, id: ROWS[1].issuer_tax_id }]);
      await fill(page);
      const m = await model(page);
      check(`${name}: corrected in place`, m.length === 3 && isRow(m[0], ROWS[1]), m);
      await page.close();
    },
    "form that drops values": async (name) => {
      const page = await form([{}], { extra: "&deaf" });
      const label = await fill(page);
      check(`${name}: not reported as done`, label === "กรอกได้ 0/3 · ติดขัด", label);
      await page.close();
    },
  };
  await Promise.all(Object.entries(fills).map(([name, run]) => run(name)));

  let page = await form([OTHER]);
  await page.click(".beond-ghost");
  await page.click(".beond-row:nth-of-type(2) .beond-fill");
  await page.waitForFunction(() => window.model.length === 2 && window.model[1].wht);
  await page.waitForTimeout(400);
  const m = await model(page);
  check("one payer at a time: goes to its own row", m[0].id === OTHER.id && isRow(m[1], ROWS[1]), m);

  // ── the rest of the panel ────────────────────────────────────────────────
  // Read back by pasting, so the test needs no clipboard permission either.
  await page.click(".beond-row .beond-copy");
  check("copy works without a permission", (await page.waitForFunction(() => document.querySelector(".beond-copy").textContent === "คัดลอกแล้ว", null, { timeout: 2000 }).catch(() => null)) !== null);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/details.png` });
  const wide = await page.$eval(".beond-panel", (n) => n.offsetWidth);
  await page.click(".beond-icon-btn");
  const narrow = await page.$eval(".beond-panel", (n) => n.offsetWidth);
  check("collapse shrinks the panel", narrow < wide / 2 && (await page.isHidden(".beond-main")), { wide, narrow });
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/collapsed.png` });
  await page.close();

  page = await form([{}], { year: 2568 });
  check("another year's return is called out", /ปีภาษี 2569 แต่แบบที่เปิดอยู่เป็นปี 2568/.test(await sub(page)), await sub(page));
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/wrong-year.png` });
  await page.close();

  page = await ctx.newPage();
  await page.goto(`${RD}home`);
  await page.waitForSelector("#beond-efiling-panel .beond-card");
  check("page without the form: says where to go", /ไปที่หน้าเงินได้ 40\(4\)/.test(await sub(page)) && (await page.textContent(".beond-primary")) === "วิธีเข้าหน้า", await sub(page));
  await page.click(".beond-primary");
  check("page without the form: guide opens", await page.isVisible(".beond-guide"));
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/home.png` });

  const login = await ctx.newPage();
  await login.goto("https://efiling.rd.go.th/rd-efiling-web/login/home");
  await login.waitForSelector("#beond-efiling-panel .beond-card");
  await login.waitForTimeout(500);
  check("login page: panel stays small", await login.isHidden(".beond-main"));
  await login.click(".beond-icon-btn");
  check("login page: opens when asked", await login.isVisible(".beond-main"));
  if (SHOTS) await login.screenshot({ path: `${SHOTS}/login.png` });
  await login.close();

  // ── leaving nothing behind ───────────────────────────────────────────────
  await pop.click("#clear");
  await pop.waitForFunction(() => document.getElementById("status").textContent.startsWith("ล้างข้อมูลแล้ว"));
  check("clear empties the storage", Object.keys(await pop.evaluate(() => chrome.storage.local.get(null))).length === 0);
  check("clear empties an open panel", (await page.textContent(".beond-headline")) === "ยังไม่มีข้อมูลจาก beond");
  check("no request left for another host", outside.length === 0, outside);
} finally {
  await ctx.close();
  rmSync(profile, { recursive: true, force: true });
}
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
