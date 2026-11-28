// READ-ONLY probe of live ATS application forms: opens the page (GET), detects blockers and
// lists the fields and which ones the facts file could answer. It never types, uploads,
// clicks or submits anything.
//   npx tsx scripts/probe-live-forms.ts <job-hunter.db> [perAts=2]
//   npx tsx scripts/probe-live-forms.ts --url https://job-boards.greenhouse.io/<slug>/jobs/<id>
import { readFileSync } from "node:fs";
import Database from "better-sqlite3";
import { launchBrowser, newApplicationContext } from "../src/apply/browser.js";
import { BLOCKER_SCRIPT, SCAN_SCRIPT } from "../src/apply/pageScripts.js";
import { resolveFormUrl } from "../src/apply/urls.js";
import { resolveQuestion, type Question } from "../src/apply/questions.js";
import { parseFacts } from "../src/config/facts.js";

const facts = parseFacts(readFileSync(new URL("../examples/profile-facts.example.yaml", import.meta.url), "utf8"));
const args = process.argv.slice(2);
let targets: { label: string; url: string }[] = [];
if (args[0] === "--url") targets = [{ label: "manual", url: args[1] }];
else {
  const db = new Database(args[0], { readonly: true });
  const per = Number(args[1] ?? 2);
  for (const ats of ["greenhouse", "lever", "ashby", "workable"]) {
    const rows = db.prepare("SELECT id, title, company, url, apply_url, ats, ats_company, description FROM jobs WHERE ats = ? AND eligible = 1 ORDER BY score DESC LIMIT ?").all(ats, per) as Record<string, any>[];
    for (const r of rows) {
      const u = resolveFormUrl({ id: r.id, title: r.title, company: r.company, url: r.url, applyUrl: r.apply_url, ats: r.ats, atsCompany: r.ats_company, description: "" });
      if (u) targets.push({ label: `${ats}: ${r.company} — ${r.title}`, url: u });
    }
  }
}

const browser = await launchBrowser({ headless: true, channel: "chrome" });
for (const t of targets) {
  const ctx = await newApplicationContext(browser, 30_000);
  const page = await ctx.newPage();
  try {
    await page.goto(t.url, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(3500);
    const b = (await page.evaluate(BLOCKER_SCRIPT + "()")) as { captcha: string | null; login: boolean };
    const root = (await page.locator("form").count()) ? "form" : "body";
    const fields = (await page.evaluate(`${SCAN_SCRIPT}(${JSON.stringify(root)})`)) as { label: string; kind: Question["kind"]; required: boolean; options: string[]; inputType: string; name: string; placeholder: string }[];
    const rows: string[] = [];
    let unanswered = 0;
    for (const f of fields) {
      if (f.kind === "file") { rows.push(`   [file${f.required ? "*" : ""}] ${f.label}`); continue; }
      const r = await resolveQuestion({ label: f.label, kind: f.kind, required: f.required, options: f.options, inputType: f.inputType, hints: [f.name, f.placeholder] }, { facts, coverLetter: "(cover letter)" });
      if (!r.answer && f.required) unanswered++;
      rows.push(`   ${r.answer ? "ok " : f.required ? "?? " : "-- "}${f.required ? "*" : " "} ${f.label.slice(0, 90)} ${r.factKey ? `<- ${r.factKey}` : ""}`);
    }
    console.log(`\n${t.label}\n  ${t.url}\n  blockers: captcha=${b.captcha ?? "none"} login=${b.login}  fields=${fields.length} required-unanswered=${unanswered}`);
    console.log(rows.join("\n"));
  } catch (e) {
    console.log(`\n${t.label}\n  ${t.url}\n  ERROR ${(e as Error).message.slice(0, 160)}`);
  } finally {
    await ctx.close();
  }
}
await browser.close();
