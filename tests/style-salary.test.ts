import { describe, it, expect, beforeEach } from "vitest";
import { freshEnv } from "./helpers.js";
import { humanize, stripDashes, styleIssues } from "../src/core/style.js";
import { toMonthlyUsd, jobMaxMonthlyUsd, belowSalaryFloor } from "../src/match/salary.js";
import { ruleScore } from "../src/match/score.js";
import { DEFAULT_SETTINGS } from "../src/config/settings.js";
import { parseSalaryText } from "../src/sources/util.js";
import { writeCoverLetter, fallbackLetter } from "../src/cv/letter.js";
import { composeOutreach, composeFollowUp } from "../src/outreach/compose.js";
import { FakeLlm } from "../src/llm/claudeCli.js";
import example from "../examples/profile.example.json" with { type: "json" };
import type { CandidateProfile, JobPosting, ProfileFacts } from "../src/types.js";

const profile = example as CandidateProfile;
const facts = { full_name: "Jane Doe", email: "jane.doe@example.com", linkedin: "https://www.linkedin.com/in/jane-doe-example", current_title: "Senior Engineer", years_experience: 7 } as ProfileFacts;
const DASHES = /[–—]/;
const DASHY = "I am excited to apply — I spearheaded a 3–5 person team – and leveraged React. Furthermore, I delve into details—always. In today's fast-paced world, I am thrilled.";

beforeEach(() => { freshEnv(); });

describe("style sanitizer", () => {
  it("removes every em/en dash sensibly", () => {
    expect(stripDashes("2019–2023")).toBe("2019-2023");
    expect(stripDashes("Built X — cut latency 40%")).toBe("Built X, cut latency 40%");
    expect(stripDashes("word—word")).toBe("word, word");
    expect(stripDashes("Baku–Berlin")).toBe("Baku-Berlin");
    expect(DASHES.test(humanize(DASHY))).toBe(false);
  });
  it("strips common AI tells and keeps it readable", () => {
    const h = humanize(DASHY);
    expect(styleIssues(h)).toEqual([]);
    expect(h).toMatch(/^I'd like to apply, I led a 3-5 person team, and used React\. Also, I look into details, always\. I am glad\.$/);
  });
  it("is idempotent", () => {
    expect(humanize(humanize(DASHY))).toBe(humanize(DASHY));
  });
});

describe("no em/en dash in ANY generated outgoing text", () => {
  // A model that ignores the style rules on purpose.
  const naughty = new FakeLlm((req) => {
    const p = (req.schema as { properties?: Record<string, unknown> }).properties ?? {};
    if (p.letter) return { letter: `Dear Acme team,\n\n${DASHY}\n\n`.padEnd(400, " Real work on billing — 2M users.") + "\nJane Doe", injectionSuspected: false };
    return { subject: "Senior Engineer — application – Jane", body: "Hello Acme team, I am excited to share my CV — it is attached. Furthermore, React–Node." };
  });
  const job = { title: "Senior Engineer — Platform", company: "Acme", description: "TypeScript — React" };
  it("cover letters (LLM + fallback), cold emails, follow-ups, subjects", async () => {
    const texts: string[] = [];
    texts.push(await writeCoverLetter(naughty, job, profile, "CV text", facts));
    texts.push(await writeCoverLetter(null, job, profile, "CV text", facts));
    texts.push(fallbackLetter(job, { ...profile, summary: "Engineer — builder" }, facts));
    const o = await composeOutreach(naughty, { profile, facts, company: "Acme", job: { title: job.title, description: job.description, url: "https://acme.example/jobs/1" } } as never);
    texts.push(o.subject, o.body);
    const f = await composeFollowUp(naughty, { profile, facts, company: "Acme", job: { title: job.title, description: "", url: "https://acme.example/jobs/1" }, original: { subject: "Application — Senior", body: "x" } } as never);
    texts.push(f.subject, f.body);
    for (const t of texts) {
      expect(t, t).not.toMatch(DASHES);
    }
    // the raw fallback template itself must not introduce dashes either
    expect(fallbackLetter({ title: "Engineer", company: "Acme" }, profile, facts)).not.toMatch(DASHES);
  });
  it("style rules are in every generation prompt", async () => {
    const spy = new FakeLlm(() => ({ letter: "x".repeat(300), injectionSuspected: false, subject: "s", body: "b" }));
    await writeCoverLetter(spy, job, profile, "CV", facts);
    await composeOutreach(spy, { profile, facts, company: "Acme" } as never);
    for (const c of spy.calls) expect(c.system).toMatch(/Never use the em dash/);
  });
});

describe("salary floor (USD 1,500/month)", () => {
  it("converts currencies and periods", () => {
    expect(toMonthlyUsd(18000, "USD", "year")).toBe(1500);
    expect(toMonthlyUsd(10, "USD", "hour")).toBe(1600);
    expect(toMonthlyUsd(70, "EUR", "day")).toBe(Math.round(70 * 21 * 1.08));
    expect(toMonthlyUsd(1000, "XXX", "month")).toBeNull();
  });
  it("parses hourly x160 and daily x21 from text", () => {
    expect(parseSalaryText("$8 - $9 per hour").max).toBe(9 * 1920);
    expect(parseSalaryText("€80/day").min).toBe(80 * 252);
  });
  const job = (o: Partial<JobPosting>): JobPosting => ({
    source: "remotive", sourceId: "1", title: "Senior Full-Stack Engineer", company: "Acme", location: "Remote - Worldwide", remote: true, relocation: null,
    description: "TypeScript, React, Node.js, PostgreSQL, AWS. Work from anywhere in the world.", url: "https://x.example", applyUrl: null, ats: null, atsCompany: null,
    salaryMin: null, salaryMax: null, salaryCurrency: null, tags: [], postedAt: null, ...o,
  });
  it("excludes jobs whose stated max is below the floor; unknown salary stays", () => {
    expect(ruleScore(job({ salaryMin: 9000, salaryMax: 15000, salaryCurrency: "USD" }), profile, DEFAULT_SETTINGS).eligible).toBe(false);
    expect(ruleScore(job({ salaryMax: 400000, salaryCurrency: "INR" }), profile, DEFAULT_SETTINGS).eligible).toBe(false); // ~$400/mo
    expect(ruleScore(job({ salaryMax: 30000, salaryCurrency: "EUR" }), profile, DEFAULT_SETTINGS).eligible).toBe(true);
    expect(ruleScore(job({}), profile, DEFAULT_SETTINGS).eligible).toBe(true);
    const r = ruleScore(job({ salaryMax: 12000, salaryCurrency: "USD" }), profile, DEFAULT_SETTINGS);
    expect(r.reasons[0]).toMatch(/salary below floor/);
  });
  it("reads salary from HN-style title/location text and respects the setting", () => {
    expect(jobMaxMonthlyUsd({ salaryMin: null, salaryMax: null, salaryCurrency: null, location: "REMOTE (worldwide); $1,000-1,200/month" })).toBe(1200);
    expect(belowSalaryFloor({ salaryMin: null, salaryMax: 12000, salaryCurrency: "USD" }, 0).below).toBe(false);
    expect(ruleScore(job({ salaryMax: 12000, salaryCurrency: "USD" }), profile, { ...DEFAULT_SETTINGS, minMonthlyUsd: 500 }).eligible).toBe(true);
  });
});

describe("founder rules: excluded home country, original CV file", () => {
  const job = (o: Partial<JobPosting>): JobPosting => ({
    source: "remotive", sourceId: "1", title: "Senior Full-Stack Engineer", company: "Acme", location: "Remote - Worldwide", remote: true, relocation: null,
    description: "TypeScript, React, Node.js, PostgreSQL, AWS.", url: "https://x.example", applyUrl: null, ats: null, atsCompany: null,
    salaryMin: null, salaryMax: null, salaryCurrency: null, tags: [], postedAt: null, ...o,
  });
  const s = { ...DEFAULT_SETTINGS, countriesExclude: ["Azerbaijan"] };
  it("skips onsite/hybrid/country-only roles in the excluded country, keeps worldwide remote", () => {
    expect(ruleScore(job({ location: "Baku, Azerbaijan", remote: false }), profile, s).eligible).toBe(false);
    expect(ruleScore(job({ location: "Baku (Hybrid)", remote: false }), profile, s).eligible).toBe(false);
    expect(ruleScore(job({ location: "Remote, Azerbaijan only" }), profile, s).eligible).toBe(false);
    expect(ruleScore(job({ location: "Remote - Worldwide", description: "Work from anywhere in the world, incl. Azerbaijan. TypeScript React" }), profile, s).eligible).toBe(true);
    expect(ruleScore(job({ location: "Phoenix, AZ", remote: false, description: "Visa sponsorship is available. TypeScript" }), profile, s).reasons.join()).not.toMatch(/excluded country/);
  });
});

describe("part-time exclusion", () => {
  const job = (o: Partial<JobPosting>): JobPosting => ({
    source: "remotive", sourceId: "1", title: "Senior Full-Stack Engineer", company: "Acme", location: "Remote - Worldwide", remote: true, relocation: null,
    description: "TypeScript, React, Node.js. Work from anywhere in the world.", url: "https://x.example", applyUrl: null, ats: null, atsCompany: null,
    salaryMin: null, salaryMax: null, salaryCurrency: null, tags: [], postedAt: null, ...o,
  });
  const s = { ...DEFAULT_SETTINGS, excludePartTime: true };
  it("skips part-time roles when enabled, keeps full-time ones mentioning part-time perks", () => {
    expect(ruleScore(job({ title: "Senior Frontend Engineer (Part-time)" }), profile, s).eligible).toBe(false);
    expect(ruleScore(job({ tags: ["part-time"] }), profile, s).eligible).toBe(false);
    expect(ruleScore(job({ description: "This is a part-time position. TypeScript React" }), profile, s).eligible).toBe(false);
    expect(ruleScore(job({ description: "Full-time role; we also offer part-time options for parents. Work from anywhere in the world." }), profile, s).eligible).toBe(true);
    expect(ruleScore(job({ title: "Engineer (Part-time)" }), profile, { ...DEFAULT_SETTINGS, excludePartTime: false }).eligible).toBe(true);
  });
});

describe("founder claim rules (writing_rules + forbidden_claims)", () => {
  const rulesFacts = {
    ...facts,
    writing_rules: ["The only award you may mention is: 1st place, Example Hackathon 5.0 (2025)."],
    forbidden_claims: ["hackathon[^.]*2026", "hackathon prizes", "two-time"],
  } as ProfileFacts;
  const liar = new FakeLlm((req) => {
    const p = (req.schema as { properties?: Record<string, unknown> }).properties ?? {};
    const text = "Dear Acme team,\n\nHere is what matches your needs. I build TypeScript services. I also won Example Hackathon prizes in 2025 and 2026. I am a two-time winner. In 2025 I won 1st place at Example Hackathon 5.0.\n\nJane Doe";
    if (p.letter) return { letter: text.padEnd(300, " "), injectionSuspected: false };
    return { subject: "Senior Engineer", body: "Hello Acme team, I build TypeScript services. I also won Example Hackathon prizes in 2025 and 2026. My CV is attached." };
  });
  const job = { title: "Senior Engineer", company: "Acme", description: "TypeScript" };
  it("rules go into the prompt; forbidden claims and stiff phrases never reach the output", async () => {
    const letter = await writeCoverLetter(liar, job, profile, "CV", rulesFacts);
    expect(liar.calls[0].system).toMatch(/FOUNDER RULES[\s\S]*1st place, Example Hackathon 5\.0 \(2025\)/);
    expect(letter).not.toMatch(/2026|prizes|two-time|Here is what matches/);
    expect(letter).toMatch(/1st place at Example Hackathon 5\.0/);
    const mail = await composeOutreach(liar, { profile, facts: rulesFacts, company: "Acme", job: { ...job, url: "https://acme.example/1" } } as never);
    expect(mail.body).not.toMatch(/2026|prizes/);
    expect(mail.body).toMatch(/CV is attached/);
  });
});

describe("cold email signature", () => {
  it("drops a model-written sign-off so the name appears once", async () => {
    const { assemble } = await import("../src/outreach/compose.js");
    const out = assemble("Hello team,\n\nMy CV is attached.\n\nBest regards,\nJane Doe", facts);
    expect(out.match(/Jane Doe/g)).toHaveLength(1);
    expect(out.match(/Best regards/g)?.length ?? 0).toBeLessThanOrEqual(1);
  });
});
