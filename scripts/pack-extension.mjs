// Package extension/ for the Edge Add-ons / Chrome Web Store upload.
// Named after the manifest version so uploads are never ambiguous.
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const manifest = JSON.parse(readFileSync("extension/manifest.json", "utf8"));
const out = resolve(`beond-extension-${manifest.version}.zip`);

// localhost is for development only. Published, it would let any local server
// on the user's machine write filing figures, and a reviewer would ask why.
for (const script of manifest.content_scripts) {
  script.matches = script.matches.filter((m) => !m.includes("localhost"));
}

const stage = mkdtempSync(join(tmpdir(), "beond-ext-"));
// Only what the extension runs: no README, no store/ material.
for (const dir of ["content", "icons", "popup"]) cpSync(join("extension", dir), join(stage, dir), { recursive: true });
writeFileSync(join(stage, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);

rmSync(out, { force: true });
execFileSync("zip", ["-qr", out, ".", "-x", ".*", "*/.*"], { cwd: stage });
rmSync(stage, { recursive: true });
console.log(out);
