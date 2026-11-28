import { describe, it, expect, beforeEach, vi } from "vitest";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { freshEnv } from "./helpers.js";
import type { DB } from "../src/db/index.js";
import type { JobPosting } from "../src/types.js";
import example from "../examples/profile.example.json" with { type: "json" };

const applyCalls: { dryRun: boolean; company: string }[] = [];
vi.mock("../src/sources/index.js", () => ({
  fetchAllSources: async () => ({ jobs: JOBS, perSource: { greenhouse: { count: JOBS.length, ms: 1 } } }),
}));
vi.mock("../src/sources/http.js", () => ({ createHttp: () => ({}) }));
vi.mock("../src/apply/index.js", () => ({
  canAutoApply: (j: { ats: string | null }) => ["greenhouse", "lever", "ashby", "workable"].includes(j.ats ?? ""),
  applyToJob: async (i: { dryRun: boolean; job: { company: string } }) => {
    applyCalls.push({ dryRun: i.dryRun, company: i.job.company });
    return { status: i.dryRun ? "dry_run" : "submitted", screenshots: [], answers: {}, unanswered: [], formUrl: "https://job-boards.greenhouse.io/x/jobs/1" };
  },
}));
vi.mock("../src/notify/telegram.js", () => ({ sendTelegram: async () => 0, hasTelegramConfig: () => false }));
vi.mock("../src/notify/macos.js", () => ({ notify: () => undefined }));
vi.mock("../src/mail/secrets.js", () => ({ getGmailAppPassword: () => null }));

const job = (i: number, o: Partial<JobPosting> = {}): JobPosting => ({
  source: "greenhouse", sourceId: String(i), title: "Senior Full-Stack Engineer", company: `Company ${i}`, location: "Remote - Worldwide", remote: true, relocation: null,
  description: "TypeScript, React, Node.js, PostgreSQL, AWS. Work from anywhere in the world.", url: `https://job-boards.greenhouse.io/c${i}/jobs/${i}`,
  applyUrl: `https://job-boards.greenhouse.io/c${i}/jobs/${i}`, ats: "greenhouse", atsCompany: `c${i}`, salaryMin: null, salaryMax: null, salaryCurrency: null, tags: [], postedAt: null, ...o,
});
let JOBS: JobPosting[] = [];

const FACTS = `full_name: Test Person\nemail: test.person@example.net\nphone: "+1 555 0100"\nwork_authorization:\n  Azerbaijan: yes - citizen\nrequires_sponsorship: true\nwilling_to_relocate: true\n`;

function fakeLlm() {
  return {
    name: "fake",
    calls: 0,
    async json(req: { schema: Record<string, any>; prompt: string }) {
      this.calls++;
      const p = req.schema.properties ?? {};
      if (p.targetRoles) return example;
      if (p.issues) return { overall: 70, issues: [] };
      if (p.letter) return { letter: "Dear team, ".padEnd(400, "x") + "\nTest Person", injectionSuspected: false };
      if (p.score) return { score: 90, eligible: true, reasons: ["fit"], injectionSuspected: false };
      if (p.r) return { r: [...req.prompt.matchAll(/^\[(\d+)\] /gm)].map((m) => ({ i: Number(m[1]), s: 90, e: true, why: "fit", inj: false })) };
      throw new Error("unexpected schema");
    },
  };
}

let db: DB;
let dir: string;
beforeEach(async () => {
  ({ db, dir } = freshEnv());
  applyCalls.length = 0;
  JOBS = [job(1), job(2), job(3), job(4, { location: "USA Only", title: "Senior Full-Stack Engineer (US)" }), job(5, { title: "Account Executive", description: "sales" })];
  mkdirSync(join(dir, "cv"), { recursive: true });
  writeFileSync(join(dir, "cv", "cv.txt"), "Test Person\nSenior engineer\nExperience\n• Built things for 2M users\nEducation\nSkills: TypeScript React");
  writeFileSync(join(dir, "profile-facts.yaml"), FACTS);
});

describe("daily run (orchestrator)", () => {
  it("dry run scores, applies only to eligible matches, never submits", async () => {
    const { runDaily } = await import("../src/run/daily.js");
    const r = await runDaily({ dryRun: true, noEmail: true, noInbox: true, noNotify: true, llm: fakeLlm() as never });
    expect(r.status).toBe("ok");
    expect(r.stats!.found).toBe(5);
    expect(applyCalls.map((c) => c.company).sort()).toEqual(["Company 1", "Company 2", "Company 3"]);
    expect(applyCalls.every((c) => c.dryRun)).toBe(true);
    const st = db.prepare("SELECT status, COUNT(*) n FROM applications GROUP BY status").all();
    expect(st).toEqual([{ status: "dry_run", n: 3 }]);
    expect((db.prepare("SELECT status FROM jobs WHERE company = 'Company 4'").get() as { status: string }).status).toBe("ineligible");
    expect(db.prepare("SELECT COUNT(*) n FROM cv_reports").get()).toEqual({ n: 1 });
    expect((db.prepare("SELECT COUNT(*) n FROM audit WHERE action LIKE 'apply.%'").get() as { n: number }).n).toBeGreaterThanOrEqual(6);
  });

  it("respects the daily application cap in live mode and the 60-day company cooldown", async () => {
    const { saveSettings, DEFAULT_SETTINGS } = await import("../src/config/settings.js");
    saveSettings({ dryRun: false, caps: { ...DEFAULT_SETTINGS.caps, applicationsPerDay: 2 } });
    const { runDaily } = await import("../src/run/daily.js");
    await runDaily({ noEmail: true, noInbox: true, noNotify: true, llm: fakeLlm() as never });
    expect(applyCalls.filter((c) => !c.dryRun)).toHaveLength(2);
    const first = applyCalls[0].company;
    // same company, new posting, next run: the 60-day cooldown blocks it
    applyCalls.length = 0;
    JOBS = [job(11, { company: first, title: "Senior Backend Engineer" }), job(12, { company: "Company 9" })];
    db.prepare("UPDATE applications SET submitted_at = '2000-01-01T00:00:00.000Z'").run(); // free today's cap, keep cooldown
    await runDaily({ noEmail: true, noInbox: true, noNotify: true, llm: fakeLlm() as never });
    expect(applyCalls.map((c) => c.company)).not.toContain(first);
    expect(applyCalls.map((c) => c.company)).toContain("Company 9");
  });

  it("does nothing when the kill switch is on", async () => {
    const { setKill } = await import("../src/core/killswitch.js");
    setKill(true);
    const { runDaily } = await import("../src/run/daily.js");
    const r = await runDaily({ dryRun: true, noNotify: true, llm: fakeLlm() as never });
    expect(r.status).toBe("killed");
    expect(applyCalls).toHaveLength(0);
    expect(db.prepare("SELECT COUNT(*) n FROM runs").get()).toEqual({ n: 0 });
    setKill(false);
  });

  it("never applies with the template facts file", async () => {
    writeFileSync(join(dir, "profile-facts.yaml"), "full_name: Jane Doe\nemail: jane.doe@example.com\n");
    const { runDaily } = await import("../src/run/daily.js");
    const r = await runDaily({ dryRun: true, noEmail: true, noInbox: true, noNotify: true, llm: fakeLlm() as never });
    expect(r.status).toBe("ok");
    expect(applyCalls).toHaveLength(0);
  });
});

describe("schedule catch-up", () => {
  it("a manual run before the scheduled time does not cancel today's scheduled run", async () => {
    const { isDue } = await import("../src/run/daily.js");
    const { DEFAULT_SETTINGS } = await import("../src/config/settings.js");
    const now = new Date();
    const s = { ...DEFAULT_SETTINGS, scheduleHour: now.getHours(), scheduleMinute: 0 };
    const early = new Date(now); early.setHours(now.getHours(), 0, 0, 0); early.setTime(early.getTime() - 60_000);
    db.prepare("INSERT INTO runs(started_at, dry_run, status) VALUES (?, 1, 'ok')").run(early.toISOString());
    expect(isDue(db, s)).toBe(true);
    db.prepare("INSERT INTO runs(started_at, dry_run, status) VALUES (?, 0, 'ok')").run(new Date().toISOString());
    expect(isDue(db, s)).toBe(false);
  });
});
