// Live run #5 regression: with the LLM budget spent, forms were skipped as "not answerable" for good.
// Now the apply phase stops and the jobs stay queued.
import { describe, it, expect, beforeEach, vi } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import YAML from "yaml";
import { FACTS } from "./apply/helpers.js";
import { join } from "node:path";
import { freshEnv } from "./helpers.js";
import type { DB } from "../src/db/index.js";
import type { JobPosting } from "../src/types.js";
import example from "../examples/profile.example.json" with { type: "json" };

let JOBS: JobPosting[] = [];
const applyCalls: number[] = [];
vi.mock("../src/sources/index.js", () => ({ fetchAllSources: async () => ({ jobs: JOBS, perSource: {} }) }));
vi.mock("../src/sources/http.js", () => ({ createHttp: () => ({}) }));
vi.mock("../src/notify/telegram.js", () => ({ sendTelegram: async () => 0, hasTelegramConfig: () => false }));
vi.mock("../src/notify/macos.js", () => ({ notify: () => undefined }));
vi.mock("../src/mail/secrets.js", () => ({ getGmailAppPassword: () => null }));
vi.mock("../src/apply/index.js", () => ({
  canAutoApply: () => true,
  applyToJob: async (input: { job: { id: number }; llm?: { json: (r: unknown) => Promise<unknown> } }) => {
    applyCalls.push(input.job.id);
    // the form needs the LLM (question mapper); the call fails like a spent budget / outage
    try { await input.llm?.json({ system: "", prompt: "", schema: {}, stage: "form_map" }); } catch { /* swallowed like the mapper does */ }
    return { status: "needs_founder", reason: "required question(s) not answerable from profile facts: Where do you plan on working from?", screenshots: [], answers: {}, unanswered: ["x"], formUrl: "https://job-boards.greenhouse.io/acme/jobs/1" };
  },
}));

const job = (i: number): JobPosting => ({
  source: "greenhouse", sourceId: `d${i}`, title: "Senior Full-Stack Engineer", company: `Company ${i}`, location: "Remote - Worldwide", remote: true, relocation: null,
  description: "Responsibilities\n- Build TypeScript, React, Node.js and PostgreSQL services.\nRequirements\n- 5+ years. Work from anywhere in the world.",
  url: `https://job-boards.greenhouse.io/acme/jobs/${500 + i}`, applyUrl: null, ats: "greenhouse", atsCompany: "acme", salaryMin: null, salaryMax: null, salaryCurrency: null, tags: [], postedAt: null,
});

let db: DB;
beforeEach(() => {
  let dir: string;
  ({ db, dir } = freshEnv());
  mkdirSync(join(dir, "cv"), { recursive: true });
  writeFileSync(join(dir, "cv", "cv.txt"), "Test Person\nSenior engineer\nExperience\n• Built things for 2M users\nEducation\nSkills: TypeScript React");
  writeFileSync(join(dir, "profile-facts.yaml"), YAML.stringify({ ...FACTS, full_name: "Test Person", email: "test.person@mail.test" }));
  applyCalls.length = 0;
});

describe("LLM unavailable during apply", () => {
  it("stops the apply phase after the first affected form and leaves every job queued ('scored')", async () => {
    JOBS = [job(1), job(2), job(3)];
    const llm = {
      name: "down",
      json: async (req: { schema: Record<string, any>; stage?: string }) => {
        if (req.stage === "form_map") throw new Error("daily LLM token budget reached (151983/150000)");
        const p = req.schema.properties ?? {};
        if (p.targetRoles) return example;
        if (p.r) return { r: [] };
        if (p.issues) return { overall: 70, issues: [] };
        if (p.gaps) return { gaps: [] };
        throw new Error("unexpected");
      },
    };
    const { runDaily } = await import("../src/run/daily.js");
    const r = await runDaily({ dryRun: true, noEmail: true, noInbox: true, noNotify: true, llm: llm as never });
    expect(r.status).toBe("ok");
    expect(applyCalls).toHaveLength(1);
    expect(r.stats?.deferred).toBe(true);
    expect(r.stats?.skipped ?? 0).toBe(0);
    const statuses = (db.prepare("SELECT status FROM jobs").all() as { status: string }[]).map((x) => x.status);
    expect(statuses.every((s) => s === "scored")).toBe(true);
    expect((db.prepare("SELECT status, error FROM applications").get() as { status: string; error: string })).toMatchObject({ status: "failed" });
  });
});

describe("rules answer confirm boxes and recent title without the LLM", () => {
  it("Acknowledge/Confirm, privacy-notice confirm (combobox), Most Recent Job Title", async () => {
    const { resolveQuestion } = await import("../src/apply/questions.js");
    const { FACTS } = await import("./apply/helpers.js");
    const facts = { ...FACTS, current_title: "Technical Lead", consent_policy: { certify_truthful: "yes" } } as never;
    const r = (label: string, kind: string, options: string[] = []) => resolveQuestion({ label, kind, required: true, options } as never, { facts, coverLetter: "" });
    expect((await r("Acknowledge/Confirm", "checkbox")).answer).toEqual({ kind: "check", checked: true });
    expect((await r("Acknowledge/Confirm", "select", ["Acknowledge/Confirm"])).answer).toEqual({ kind: "option", option: "Acknowledge/Confirm" });
    expect((await r("I confirm, that I have read the Celonis Privacy Notice for the handling of my personal data.", "combobox", ["Yes"])).answer).toEqual({ kind: "option", option: "Yes" });
    expect((await r("Most Recent Job Title", "text")).answer).toEqual({ kind: "text", value: "Technical Lead" });
    // without the founder's certify_truthful opt-in a bare confirm is not ticked
    const strict = { ...FACTS, consent_policy: {} } as never;
    expect((await resolveQuestion({ label: "Acknowledge/Confirm", kind: "checkbox", required: true } as never, { facts: strict, coverLetter: "" })).answer).toBeNull();
  });
});

describe("migration 5", () => {
  it("requeues questions-only skips once more; captcha skips stay", async () => {
    const { MIGRATIONS } = await import("../src/db/schema.js");
    const Database = (await import("better-sqlite3")).default;
    const raw = new Database(":memory:");
    for (let i = 0; i < 4; i++) raw.exec(MIGRATIONS[i]);
    const t = new Date().toISOString();
    for (const [id, reason] of [[1, "required question(s) not answerable from profile facts: Location"], [2, "captcha widget present: cannot be completed automatically"]] as const) {
      raw.prepare("INSERT INTO jobs(id, key, dedupe_key, source, source_id, title, company, company_norm, role_norm, url, first_seen_at, last_seen_at, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?, 'skipped')")
        .run(id, `k${id}`, `d${id}`, "greenhouse", String(id), "Engineer", `Co${id}`, `co${id}`, "engineer", `https://x/${id}`, t, t);
      raw.prepare("INSERT INTO applications(job_id, company_norm, role_norm, method, status, needs_reason, created_at, updated_at) VALUES (?,?,?,'ats','skipped',?,?,?)").run(id, `co${id}`, "engineer", reason, t, t);
    }
    raw.exec(MIGRATIONS[4]);
    const st = (sql: string, id: number) => (raw.prepare(sql).get(id) as { status: string }).status;
    expect(st("SELECT status FROM jobs WHERE id = ?", 1)).toBe("scored");
    expect(st("SELECT status FROM applications WHERE job_id = ?", 1)).toBe("superseded");
    expect(st("SELECT status FROM jobs WHERE id = ?", 2)).toBe("skipped");
    expect(st("SELECT status FROM applications WHERE job_id = ?", 2)).toBe("skipped");
  });
});
