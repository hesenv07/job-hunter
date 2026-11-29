import { describe, it, expect, beforeEach, vi } from "vitest";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { freshEnv } from "./helpers.js";
import type { DB } from "../src/db/index.js";
import type { JobPosting } from "../src/types.js";
import example from "../examples/profile.example.json" with { type: "json" };

vi.mock("../src/sources/index.js", () => ({ fetchAllSources: async () => ({ jobs: JOBS, perSource: {} }) }));
vi.mock("../src/sources/http.js", () => ({ createHttp: () => ({}) }));
vi.mock("../src/notify/telegram.js", () => ({ sendTelegram: async () => 0, hasTelegramConfig: () => false }));
vi.mock("../src/notify/macos.js", () => ({ notify: () => undefined }));
vi.mock("../src/mail/secrets.js", () => ({ getGmailAppPassword: () => null }));

let JOBS: JobPosting[] = [];
const BENEFITS = "\nBenefits\nUnlimited PTO, free snacks, gym. ".repeat(20) + "\nEqual Opportunity Employer: we celebrate diversity regardless of race or gender.";
const job = (i: number, o: Partial<JobPosting> = {}): JobPosting => ({
  source: "greenhouse", sourceId: `${i}-${Math.random()}`, title: "Senior Full-Stack Engineer", company: `Company ${i}`, location: "Remote - Worldwide", remote: true, relocation: null,
  description: `Responsibilities\n- Build TypeScript, React, Node.js and PostgreSQL services on AWS.\nRequirements\n- 5+ years. Work from anywhere in the world.${BENEFITS}`,
  url: `https://job-boards.greenhouse.io/acme/jobs/${1000 + i}`, applyUrl: null, ats: "greenhouse", atsCompany: "acme", salaryMin: null, salaryMax: null, salaryCurrency: null, tags: [], postedAt: null, ...o,
});

class CountingLlm {
  name = "counting";
  calls: { stage?: string; tier?: string; prompt: string }[] = [];
  constructor(private hooks?: { beforeCall?: (s: string) => void; onUsage?: (s: string, m: string, u: any, ok: boolean) => void }) {}
  async json(req: { schema: Record<string, any>; prompt: string; stage?: string; tier?: string; system: string }) {
    this.hooks?.beforeCall?.(req.stage ?? "other");
    this.calls.push({ stage: req.stage, tier: req.tier, prompt: req.prompt });
    this.hooks?.onUsage?.(req.stage ?? "other", "haiku", { input: Math.ceil((req.system.length + req.prompt.length) / 4), output: 200, cacheRead: 0, cacheCreation: 0, estimated: true }, true);
    const p = req.schema.properties ?? {};
    if (p.r) return { r: [...req.prompt.matchAll(/^\[(\d+)\] /gm)].map((m) => ({ i: Number(m[1]), s: 88, e: true, why: "fit", inj: false })) };
    if (p.targetRoles) return example;
    if (p.issues) return { overall: 70, issues: [] };
    if (p.gaps) return { gaps: [] };
    if (p.letter) return { letter: "Dear team, ".padEnd(300, "x"), injectionSuspected: false };
    throw new Error("unexpected schema");
  }
}

let db: DB;
let dir: string;
beforeEach(() => {
  ({ db, dir } = freshEnv());
  mkdirSync(join(dir, "cv"), { recursive: true });
  writeFileSync(join(dir, "cv", "cv.txt"), "Test Person\nSenior engineer\nExperience\n• Built things for 2M users\nEducation\nSkills: TypeScript React");
});

const run = async (llm: unknown) => {
  const { runDaily } = await import("../src/run/daily.js");
  return runDaily({ dryRun: true, noApply: true, noEmail: true, noInbox: true, noNotify: true, llm: llm as never });
};

describe("token budget: rules first, LLM last, batched, cached", () => {
  it("only the top N new rule-passing jobs reach the LLM, 10 per call, with compact text", async () => {
    JOBS = [
      ...Array.from({ length: 50 }, (_, i) => job(i)),
      ...Array.from({ length: 30 }, (_, i) => job(100 + i, { location: "USA Only" })), // rule-ineligible: never sent
      // not actionable (no ATS form, no company site): never worth LLM tokens
      ...Array.from({ length: 5 }, (_, i) => job(200 + i, { ats: null, atsCompany: null, url: `https://board.example/${i}`, company: `NoSite ${i}` })),
    ];
    const llm = new CountingLlm();
    await run(llm);
    const scoring = llm.calls.filter((c) => c.stage === "scoring");
    expect(scoring).toHaveLength(4); // N = 40 => 10 x 4
    expect(scoring.every((c) => c.tier === "fast")).toBe(true);
    for (const c of scoring) {
      expect(c.prompt).not.toMatch(/Unlimited PTO|Equal Opportunity/);
      expect(c.prompt).not.toMatch(/USA Only|NoSite/);
      expect(c.prompt.length).toBeLessThan(10 * 1400 + 2500);
    }
    const n = (db.prepare("SELECT COUNT(*) n FROM jobs WHERE score_llm IS NOT NULL").get() as { n: number }).n;
    expect(n).toBe(40);
  });

  it("never re-scores an unchanged posting (content-hash cache), even from another source", async () => {
    JOBS = Array.from({ length: 5 }, (_, i) => job(i));
    const llm = new CountingLlm();
    await run(llm);
    const first = llm.calls.filter((c) => c.stage === "scoring").length;
    JOBS = Array.from({ length: 5 }, (_, i) => job(i, { source: "lever" })); // same text, new ids
    db.prepare("UPDATE jobs SET first_seen_at = first_seen_at").run();
    await run(llm);
    expect(first).toBe(1);
    expect(llm.calls.filter((c) => c.stage === "scoring").length).toBe(1);
  });

  it("stops LLM work at the daily token cap and continues rules-only", async () => {
    const { saveSettings } = await import("../src/config/settings.js");
    const { budgetHooks } = await import("../src/llm/claudeCli.js");
    saveSettings({ llmDailyTokenBudget: 1000 });
    JOBS = Array.from({ length: 30 }, (_, i) => job(i));
    const llm = new CountingLlm(budgetHooks(() => db, () => 1000));
    const r = await run(llm);
    expect(r.status).toBe("ok");
    const scoring = llm.calls.filter((c) => c.stage === "scoring").length;
    expect(scoring).toBeLessThanOrEqual(2); // first call(s) exceed 1k tokens, then the budget stops further calls
    expect((db.prepare("SELECT COUNT(*) n FROM jobs WHERE status IN ('scored','below_threshold','ineligible')").get() as { n: number }).n).toBe(30);
    const { usageView } = await import("../src/llm/usage.js");
    const v = usageView(db, 1000);
    expect(v.today.byStage.scoring.calls).toBe(scoring);
    expect(v.today.total).toBeGreaterThan(0);
  });

  it("full CV review runs once per CV/notes version, then is reused for N days", async () => {
    JOBS = [];
    const llm = new CountingLlm();
    await run(llm);
    await run(llm);
    expect(llm.calls.filter((c) => c.stage === "cv_review")).toHaveLength(1);
    expect(llm.calls.filter((c) => c.stage === "profile")).toHaveLength(1);
    writeFileSync(join(dir, "cv", "cv.txt"), "Test Person v2\nSenior engineer\nExperience\n• Built things\nEducation\nSkills");
    await run(llm);
    expect(llm.calls.filter((c) => c.stage === "cv_review")).toHaveLength(2);
  });
});

describe("model tiering", () => {
  it("haiku for fast, sonnet for writing, never opus", async () => {
    const { ClaudeCliClient, safeModel } = await import("../src/llm/claudeCli.js");
    const c = new ClaudeCliClient();
    expect(c.model("fast")).toBe("haiku");
    expect(c.model("smart")).toBe("sonnet");
    expect(new ClaudeCliClient({ smartModel: "opus", fastModel: "claude-opus-5-5" }).model("smart")).toBe("sonnet");
    expect(safeModel("claude-sonnet-4-5", "sonnet")).toBe("claude-sonnet-4-5");
    const { saveSettings } = await import("../src/config/settings.js");
    expect(() => saveSettings({ models: { fast: "haiku", smart: "opus" } })).toThrow(/Opus/);
  });
  it("compact description keeps requirements, drops benefits and EEO", async () => {
    const { compactDescription, profileSummary } = await import("../src/match/compact.js");
    const c = compactDescription(job(1).description);
    expect(c).toMatch(/TypeScript/);
    expect(c).not.toMatch(/PTO|Equal Opportunity/);
    expect(c.length).toBeLessThanOrEqual(1200);
    expect(profileSummary(example as never).length).toBeLessThanOrEqual(1300);
  });
});

describe("thinking budget", () => {
  it("disables extended thinking for the fast tier (set in the child env)", async () => {
    const src = (await import("node:fs")).readFileSync(new URL("../src/llm/claudeCli.ts", import.meta.url), "utf8");
    expect(src).toMatch(/MAX_THINKING_TOKENS = req\.tier === "smart" \? "2048" : "0"/);
  });
});
