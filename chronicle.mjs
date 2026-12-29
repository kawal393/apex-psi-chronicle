// chronicle.mjs — APEX PSI public notary, first working version.
// Watches public terms / privacy / disclosure pages: fetches each one,
// hashes its readable text, diffs against the last snapshot, and seals
// every first-sight and every change into the APEX PSI ledger. Facts
// only — what the page said, when, and what changed. No judgments.
//
// Usage: node chronicle.mjs --out <dir> [--targets targets.json]
// State in <dir>: state.json (last hash per target), snapshots/<name>.txt
// (last text), chronicle-log.jsonl (one sealed record per observation).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const sha256hex = (s) => createHash("sha256").update(s, "utf8").digest("hex");
function jcs(value) {
  if (value === null || typeof value === "number" || typeof value === "boolean")
    return JSON.stringify(value);
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(jcs).join(",")}]`;
  if (typeof value === "object") {
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${keys.map((k) => `${JSON.stringify(k)}:${jcs(value[k])}`).join(",")}}`;
  }
  throw new Error("JCS: unsupported value");
}

const API_BASE = (process.env.APEX_API_BASE || "https://qhtntebpcribjiwrdtdd.supabase.co/functions/v1").replace(/\/$/, "");
const args = process.argv.slice(2);
const argOf = (flag, fallback) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const OUT = argOf("--out", join(dirname(fileURLToPath(import.meta.url)), "out"));
const TARGETS = JSON.parse(readFileSync(argOf("--targets", join(dirname(fileURLToPath(import.meta.url)), "targets.json")), "utf8"));

mkdirSync(join(OUT, "snapshots"), { recursive: true });
const statePath = join(OUT, "state.json");
const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : {};

function readableText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function diffSummary(oldText, newText) {
  if (oldText == null) return { first_sight: true, lines_added: null, lines_removed: null };
  const oldLines = new Set(oldText.split(/(?<=[.!?])\s+/));
  const newLines = new Set(newText.split(/(?<=[.!?])\s+/));
  let added = 0;
  let removed = 0;
  for (const l of newLines) if (!oldLines.has(l)) added++;
  for (const l of oldLines) if (!newLines.has(l)) removed++;
  return { first_sight: false, lines_added: added, lines_removed: removed };
}

async function seal(record) {
  const res = await fetch(`${API_BASE}/notarize`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      decision: jcs(record),
      model_id: "apex-psi-chronicle/0.1.0",
      context: "chronicle",
      predicate: "public-page-snapshot",
    }),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`notarize failed: HTTP ${res.status}`);
  return res.json();
}

const report = { ran_at: new Date().toISOString(), observations: [] };

for (const target of TARGETS) {
  const obs = { name: target.name, url: target.url, kind: target.kind };
  try {
    const res = await fetch(target.url, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; APEX-PSI-Chronicle/0.1)" },
      signal: AbortSignal.timeout(30000),
      redirect: "follow",
    });
    obs.http_status = res.status;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = readableText(await res.text());
    const hash = sha256hex(text);
    const snapPath = join(OUT, "snapshots", `${target.name}.txt`);
    const oldText = existsSync(snapPath) ? readFileSync(snapPath, "utf8") : null;
    const oldHash = state[target.name]?.text_sha256 || null;
    obs.text_sha256 = hash;
    obs.text_chars = text.length;
    obs.changed = oldHash !== hash;
    obs.diff = diffSummary(oldText, text);
    if (obs.changed) {
      const record = {
        v: 1,
        type: "chronicle-observation",
        target: target.name,
        url: target.url,
        kind: target.kind,
        fetched_at: obs.ran_at || new Date().toISOString(),
        http_status: obs.http_status,
        text_sha256: hash,
        prev_text_sha256: oldHash,
        diff: obs.diff,
      };
      try {
        const receipt = await seal(record);
        obs.receipt_id = receipt.receipt_id;
        obs.sealed = true;
      } catch (e) {
        obs.sealed = false;
        obs.seal_error = e.message;
      }
      writeFileSync(snapPath, text);
      state[target.name] = { text_sha256: hash, receipt_id: obs.receipt_id || null, at: record.fetched_at };
      appendFileSync(join(OUT, "chronicle-log.jsonl"), JSON.stringify({ ...record, receipt_id: obs.receipt_id || null }) + "\n");
    }
  } catch (e) {
    obs.error = e.message;
  }
  report.observations.push(obs);
  console.log(`${obs.name}: ${obs.error ? `ERROR ${obs.error}` : `status ${obs.http_status}, ${obs.text_chars} chars, changed=${obs.changed}, receipt=${obs.receipt_id || "—"}`}`);
}

writeFileSync(statePath, JSON.stringify(state, null, 2));
writeFileSync(join(OUT, "run-report.json"), JSON.stringify(report, null, 2));
console.log(`report written to ${join(OUT, "run-report.json")}`);
