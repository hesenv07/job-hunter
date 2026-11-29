// Regressions from the first live run (2026-11-29): reply counting, outreach site discovery,
// budget reserve for apply, seniority scoring.
import { describe, it, expect, beforeEach } from "vitest";
import { freshEnv } from "./helpers.js";
import { now, type DB } from "../src/db/index.js";
import { processInbox } from "../src/mail/track.js";
import { FakeLlm, mail } from "./mail/fakeLlm.js";
import { siteFromJobText } from "../src/outreach/discover.js";
import { stageCap, budgetHooks } from "../src/llm/claudeCli.js";
import { recordUsage } from "../src/llm/usage.js";
import { BudgetExceededError } from "../src/llm/types.js";
import { ruleScore } from "../src/match/score.js";
import { DEFAULT_SETTINGS } from "../src/config/settings.js";
import type { CandidateProfile, JobPosting } from "../src/types.js";
import example from "../examples/profile.example.json" with { type: "json" };

let db: DB;
beforeEach(() => ({ db } = freshEnv()));
const llm = (cls: string) => new FakeLlm(() => ({ cls, confidence: 0.9, summary: "x", optOut: false }));

describe("inbox: only real replies to OUR applications/outreach count", () => {
  it("a job-board mail naming a company we only PARKED (needs_founder) is not a reply", async () => {
    db.prepare("INSERT INTO applications(company_norm, role_norm, method, status, created_at, updated_at) VALUES ('anthropic','engineer','ats','needs_founder',?,?)").run(now(), now());
    const l = new FakeLlm(() => { throw new Error("must not classify"); });
    const r = await processInbox(db, l, {
      fetcher: async () => [
        mail({ messageId: "<gd1>", from: "noreply@glassdoor.com", fromDomain: "glassdoor.com", subject: "If you were one of the founders of Anthropic - what would you do" }),
        mail({ messageId: "<n2>", from: "news@random.example", fromDomain: "random.example", subject: "Weekly digest" }),
      ],
    });
    expect(r.processed).toBe(2);
    expect(r.replies).toBe(0);
    expect(l.calls).toHaveLength(0);
    expect((db.prepare("SELECT COUNT(*) n FROM suppression").get() as { n: number }).n).toBe(0);
  });

  it("aggregator mail is never linked even when we did apply to that company", async () => {
    db.prepare("INSERT INTO applications(company_norm, role_norm, method, status, created_at, updated_at) VALUES ('anthropic','engineer','ats','submitted',?,?)").run(now(), now());
    const r = await processInbox(db, llm("question"), { fetcher: async () => [mail({ messageId: "<gd2>", from: "noreply@glassdoor.com", fromDomain: "glassdoor.com", subject: "Anthropic is hiring" })] });
    expect(r.replies).toBe(0);
  });

  it("a human reply to a submitted application counts once", async () => {
    db.prepare("INSERT INTO applications(company_norm, role_norm, method, status, created_at, updated_at) VALUES ('globex','engineer','ats','submitted',?,?)").run(now(), now());
    const r = await processInbox(db, llm("question"), { fetcher: async () => [mail({ messageId: "<g1>", from: "no-reply@greenhouse-mail.example", fromDomain: "greenhouse-mail.example", subject: "Globex: a question about your application" })] });
    expect(r.replies).toBe(1);
  });
});

describe("outreach: company site from the posting text, never guessed", () => {
  it("uses the company's own domain named in the post", () => {
    expect(siteFromJobText("Tebra", "Tebra only initiates contact via email from an official Tebra email address (@ tebra.com , @ patientpop.com)")).toBe("https://tebra.com");
    expect(siteFromJobText("Acme", "Learn more at https://www.acme.io/careers")).toBe("https://acme.io");
  });
  it("ignores ATS / job-board / free-mail / other-brand domains", () => {
    expect(siteFromJobText("Acme", "Apply at https://job-boards.greenhouse.io/acme/jobs/1 or mail acme@gmail.com")).toBeNull(); // secret-scan:allow (fake test addresses)
    expect(siteFromJobText("Acme", "We are part of https://bigcorp.com")).toBeNull();
    expect(siteFromJobText("Acme", "No links here")).toBeNull();
  });
});

describe("token budget: apply always has a reserve", () => {
  it("discovery stages stop at 60%, apply stages may use the whole budget", () => {
    expect(stageCap("scoring", 150000)).toBe(90000);
    expect(stageCap("cv_review", 150000)).toBe(90000);
    expect(stageCap("form_map", 150000)).toBe(150000);
    expect(stageCap("letter", 150000)).toBe(150000);
    const hooks = budgetHooks(() => db, () => 1000);
    recordUsage(db, "scoring", "haiku", { input: 700, output: 0, cacheRead: 0, cacheCreation: 0, estimated: false });
    expect(() => hooks.beforeCall!("scoring")).toThrow(BudgetExceededError);
    expect(() => hooks.beforeCall!("form_map")).not.toThrow();
  });
});

describe("scoring: senior+ titles are never penalised for level", () => {
  const profile = { ...(example as unknown as CandidateProfile), seniority: "senior" } as CandidateProfile;
  const job = (title: string): JobPosting => ({
    source: "greenhouse", sourceId: title, title, company: "Acme", location: "Remote - Worldwide", remote: true, relocation: null,
    description: "TypeScript, React, Node.js. Work from anywhere in the world.", url: "https://x.example", applyUrl: null, ats: null, atsCompany: null,
    salaryMin: null, salaryMax: null, salaryCurrency: null, tags: [], postedAt: null,
  });
  it("Staff / Principal / Head of get full seniority points", () => {
    for (const t of ["Senior Software Engineer", "Staff Software Engineer", "Principal Engineer", "Head of Engineering"]) {
      const r = ruleScore(job(t), profile, DEFAULT_SETTINGS);
      expect(r.parts.seniority).toBe(15);
      expect(r.reasons.join(" ")).not.toMatch(/seniority mismatch/);
    }
  });
});

describe("freshness: postings older than 60 days are never acted on", () => {
  it("isStale uses posted_at, else first_seen_at", async () => {
    const { isStale } = await import("../src/run/daily.js");
    const d = (days: number) => new Date(Date.now() - days * 86400000).toISOString();
    expect(isStale({ posted_at: d(61), first_seen_at: d(1) })).toBe(true);
    expect(isStale({ posted_at: d(45), first_seen_at: d(1) })).toBe(false); // founder: 60-day window
    expect(isStale({ posted_at: d(5), first_seen_at: d(80) })).toBe(false);
    expect(isStale({ posted_at: null, first_seen_at: d(70) })).toBe(true);
    expect(isStale({ posted_at: d(31), first_seen_at: d(1) }, Date.now(), 30)).toBe(true);
    expect(isStale({ posted_at: "garbage", first_seen_at: d(2) })).toBe(false);
  });
});

describe("contacts store + one application follow-up per company per 2 weeks", () => {
  it("keeps only company-domain hiring addresses", async () => {
    const { harvestContacts, listContacts } = await import("../src/outreach/contacts.js");
    const n = harvestContacts(db, "Tebra", "Questions: jane.recruiter@tebra.com or talent@tebra.com. Not: noreply@tebra.com, someone@gmail.com, x@greenhouse.io, ceo@other.com", "job_text", "https://x"); // secret-scan:allow (fake test addresses)
    expect(n).toBe(2);
    const l = listContacts(db);
    expect(l.items.map((c) => [c.email, c.kind]).sort()).toEqual([["jane.recruiter@tebra.com", "person"], ["talent@tebra.com", "role"]]); // secret-scan:allow (fake test addresses)
    expect(harvestContacts(db, "Tebra", "talent@tebra.com", "ats_page")).toBe(0); // deduped
  });

  it("follows up once on a submitted application to the stored contact, then never again within 14 days", async () => {
    const { writeFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { runOutreach } = await import("../src/outreach/run.js");
    const { saveContact } = await import("../src/outreach/contacts.js");
    const { facts, profile, goodLetter } = await import("./outreach/fixtures.js");
    const { dir } = { dir: (await import("node:os")).tmpdir() };
    const cvPath = join(dir, `cv-${Date.now()}.pdf`);
    writeFileSync(cvPath, "%PDF-1.4 fake");
    const old = new Date(Date.now() - 10 * 86400000).toISOString();
    for (const role of ["backend engineer", "platform engineer"]) {
      db.prepare("INSERT INTO applications(company_norm, role_norm, method, status, created_at, submitted_at, updated_at) VALUES ('tebra',?,'ats','submitted',?,?,?)").run(role, old, old, old);
    }
    saveContact(db, { company: "Tebra", email: "talent@tebra.com", source: "job_text" });
    const sent: string[] = [];
    const ctx = { runId: null, dryRun: false, cvPath, cvVersionId: null, profile, facts, candidates: [], sender: async (m: { to: string }) => { sent.push(m.to); return `<id${sent.length}@x>`; }, sleep: async () => undefined };
    const s = { ...structuredClone(DEFAULT_SETTINGS), dryRun: false, gmailAddress: "me@gmail.example" };
    const llm = new FakeLlm(() => goodLetter);
    const r1 = await runOutreach(db, llm, s, ctx as never);
    expect(r1.appFollowUps).toBe(1); // two applications, one company: one mail
    expect(sent).toEqual(["talent@tebra.com"]);
    const r2 = await runOutreach(db, llm, s, ctx as never);
    expect(r2.appFollowUps).toBe(0);
    expect(sent).toHaveLength(1);
  });
});

describe("dedupe holds with the lower threshold", () => {
  it("same company + role is never applied twice; a parked application blocks only that role", async () => {
    const { companyContactBlocked } = await import("../src/core/guards.js");
    const { normRole } = await import("../src/core/normalize.js");
    const role = normRole("Senior Engineer");
    db.prepare("INSERT INTO applications(company_norm, role_norm, method, status, created_at, updated_at) VALUES ('acme',?,'ats','submitted',?,?)").run(role, now(), now());
    db.prepare("INSERT INTO applications(company_norm, role_norm, method, status, created_at, updated_at) VALUES ('globex',?,'ats','needs_founder',?,?)").run(role, now(), now());
    expect(companyContactBlocked(db, "Acme", "Senior Engineer", 14)).toBe("already_applied_same_role");
    expect(companyContactBlocked(db, "Acme", "Product Designer", 14)).toBe("company_cooldown");
    expect(companyContactBlocked(db, "Globex", "Senior Engineer", 14)).toBe("already_applied_same_role");
    expect(companyContactBlocked(db, "Globex", "Product Designer", 14)).toBeNull();
  });
});

describe("migration 4: parked applications", () => {
  it("unanswerable-question parks get exactly one retry; captcha/attestation parks become skipped", async () => {
    const { openDb } = await import("../src/db/index.js");
    const { MIGRATIONS } = await import("../src/db/schema.js");
    const { companyContactBlocked } = await import("../src/core/guards.js");
    const { normRole } = await import("../src/core/normalize.js");
    const Database = (await import("better-sqlite3")).default;
    const raw = new Database(":memory:");
    for (let i = 0; i < 3; i++) raw.exec(MIGRATIONS[i]);
    raw.pragma("user_version = 3");
    const t = now();
    const job = (id: number) => raw.prepare("INSERT INTO jobs(id, key, dedupe_key, source, source_id, title, company, company_norm, role_norm, url, first_seen_at, last_seen_at, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?, 'needs_founder')")
      .run(id, `k${id}`, `d${id}`, "greenhouse", String(id), "Senior Engineer", `Co${id}`, `co${id}`, normRole("Senior Engineer"), `https://x/${id}`, t, t);
    const app = (jobId: number, reason: string) => raw.prepare("INSERT INTO applications(job_id, company_norm, role_norm, method, status, needs_reason, created_at, updated_at) VALUES (?,?,?,'ats','needs_founder',?,?,?)").run(jobId, `co${jobId}`, normRole("Senior Engineer"), reason, t, t);
    job(1); app(1, "required question(s) not answerable from profile facts: Where do you plan on working from?");
    job(2); app(2, "captcha widget present: cannot be completed automatically");
    void openDb;
    raw.exec(MIGRATIONS[3]);
    const st = (sql: string, id: number) => (raw.prepare(sql).get(id) as { status: string }).status;
    expect(st("SELECT status FROM jobs WHERE id = ?", 1)).toBe("scored");
    expect(st("SELECT status FROM applications WHERE job_id = ?", 1)).toBe("superseded");
    expect(st("SELECT status FROM jobs WHERE id = ?", 2)).toBe("skipped");
    expect(st("SELECT status FROM applications WHERE job_id = ?", 2)).toBe("skipped");
    // dedupe lets the retry through (and only a non-superseded application would block it)
    expect(companyContactBlocked(raw as never, "Co1", "Senior Engineer", 14)).toBeNull();
  });
});
