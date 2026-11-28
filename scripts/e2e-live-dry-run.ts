// End-to-end READ-ONLY dry run against live job sources with a fictional example profile.
// Uses a temp data dir: never touches your real data, never applies, never emails, never notifies.
//   npm run e2e:live            (rule scoring + LLM refinement of the shortlist via claude CLI)
//   npm run e2e:live -- --no-llm
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "jobhunter-e2e-"));
process.env.JOB_HUNTER_DATA = dir;
const { runDaily } = await import("../src/run/daily.js");
const { getDb } = await import("../src/db/index.js");
const { saveSettings } = await import("../src/config/settings.js");

saveSettings({ dryRun: true, telegramEnabled: false });
const profile = JSON.parse(readFileSync(new URL("../examples/profile.example.json", import.meta.url), "utf8"));
const noLlm = process.argv.includes("--no-llm");
const t0 = Date.now();
const r = await runDaily({ dryRun: true, noApply: true, noEmail: true, noInbox: true, noNotify: true, noLlm, profileOverride: profile });
const db = getDb();
console.log(`\nrun ${r.runId}: ${r.status} in ${Math.round((Date.now() - t0) / 1000)}s  (data: ${dir})`);
console.log("\nper source:");
for (const [k, v] of Object.entries(r.stats?.perSource ?? {})) console.log(`  ${k.padEnd(16)} ${String(v.count).padStart(5)}  ${v.ms}ms ${v.error ? "ERROR " + v.error : ""}`);
const n = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
console.log(`\ntotal stored: ${n("SELECT COUNT(*) n FROM jobs")}, duplicates: ${n("SELECT COUNT(*) n FROM jobs WHERE status='duplicate'")}, ineligible: ${n("SELECT COUNT(*) n FROM jobs WHERE status='ineligible'")}, >= threshold: ${n("SELECT COUNT(*) n FROM jobs WHERE status='scored'")}, LLM-refined: ${n("SELECT COUNT(*) n FROM jobs WHERE score_llm IS NOT NULL")}`);
console.log("\ntop 15 matches:");
const top = db.prepare("SELECT score, score_rule, score_llm, title, company, location, source, ats, url, score_reasons_json FROM jobs WHERE eligible = 1 ORDER BY score DESC LIMIT 15").all() as Record<string, any>[];
for (const j of top) console.log(`  ${String(j.score).padStart(3)} (rule ${j.score_rule}${j.score_llm != null ? ", llm " + j.score_llm : ""})  ${j.title} — ${j.company} — ${j.location} [${j.source}${j.ats ? "/" + j.ats : ""}]\n        ${j.url}\n        ${JSON.parse(j.score_reasons_json || "[]").slice(0, 4).join("; ")}`);
