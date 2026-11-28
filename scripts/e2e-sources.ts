// Live, READ-ONLY smoke run of every job source against an in-memory DB.
// Usage: npx tsx scripts/e2e-sources.ts   (E2E_BOARDS=40 caps ATS board fetches)
process.env.JOB_HUNTER_QUIET ??= "1";
import { openDb } from "../src/db/index.js";
import { createHttp } from "../src/sources/http.js";
import { fetchAllSources } from "../src/sources/index.js";

const db = openDb(":memory:");
const http = createHttp();
const boardCap = Number(process.env.E2E_BOARDS ?? 40);
const t0 = Date.now();
const { jobs, perSource } = await fetchAllSources(
  { http, db, searchTerms: ["software engineer", "backend", "typescript", "node"], boardBudget: { remaining: boardCap } },
);

console.log(`\nTotal jobs: ${jobs.length} in ${((Date.now() - t0) / 1000).toFixed(1)}s (board cap ${boardCap})\n`);
for (const [id, r] of Object.entries(perSource)) {
  const sample = jobs.filter((j) => j.source === id).slice(0, 5).map((j) => `${j.title} @ ${j.company}`);
  console.log(`${id.padEnd(16)} count=${String(r.count).padStart(4)} ${String(r.ms).padStart(6)}ms${r.error ? "  ERROR: " + r.error : ""}`);
  for (const s of sample) console.log(`    - ${s.slice(0, 110)}`);
}
const n = (f: (j: (typeof jobs)[number]) => boolean) => jobs.filter(f).length;
console.log(`\nremote=${n((j) => j.remote === true)} relocation=${n((j) => j.relocation === true)} withSalary=${n((j) => j.salaryMin !== null)} withApplyUrl=${n((j) => !!j.applyUrl)} withAts=${n((j) => !!j.ats)}`);
const b = db.prepare("SELECT origin, COUNT(*) AS n, SUM(CASE WHEN last_fetched_at IS NOT NULL THEN 1 ELSE 0 END) AS fetched, SUM(CASE WHEN failures > 0 THEN 1 ELSE 0 END) AS failing FROM ats_boards GROUP BY origin").all();
console.log("boards:", JSON.stringify(b));
