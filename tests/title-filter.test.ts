import { describe, expect, it } from "vitest";
import { openDb } from "../src/db/index.js";
import { DEFAULT_SETTINGS } from "../src/config/settings.js";
import { DEFAULT_EXCLUDE_TITLE_KEYWORDS, excludedTitle, isCoreRole } from "../src/match/titleFilter.js";
import { ruleScore } from "../src/match/score.js";
import { applyOrder, excludeQueuedTitles } from "../src/run/daily.js";
import { upsertJobs } from "../src/run/jobsRepo.js";
import { makeJob } from "../src/sources/util.js";
import type { CandidateProfile } from "../src/types.js";
import example from "../examples/profile.example.json" with { type: "json" };

describe("excludedTitle (founder: engineering roles only, by title)", () => {
  const kept = [
    "Engineering Manager", "Engineering Manager, Payments", "Technical Lead", "Tech Lead - Platform", "Head of Engineering", "VP Engineering",
    "Director of Engineering", "Staff Software Engineer", "Principal Engineer", "Senior Full-Stack Engineer", "Senior Frontend Engineer",
    "Backend Engineer (Go)", "AI Engineer", "Senior ML Engineer", "LLM Engineer", "Solutions Architect", "Software Architect",
    "Design Engineer", "Product Engineer", "Analytics Engineer", "Senior Software Engineer, Customer Support Tools",
    "Software Engineer - Sales Platform", "Consultant Software Engineer", "Content Platform Engineer", "Director of AI",
    "Salesforce Developer",
  ];
  it.each(kept)("keeps %s", (t) => expect(excludedTitle(t)).toBeNull());

  const dropped: [string, string][] = [
    ["Technical Writer", "technical writer"], ["Senior Program Manager", "program manager"], ["Technical Program Manager", "program manager"],
    ["Project Manager", "project manager"], ["Senior Product Manager, AI", "product manager"], ["Scrum Master", "scrum master"],
    ["Technical Recruiter", "recruiter"], ["Talent Acquisition Partner", "talent"], ["Sales Engineer", "sales"], ["Account Executive", "account executive"],
    ["Account Manager", "account manager"], ["Customer Success Manager", "customer success"], ["Support Engineer", "support"],
    ["Product Marketing Manager", "marketing"], ["Senior Product Designer", "designer"], ["Instructional Designer", "designer"],
    ["Content Strategist", "content"], ["Community Manager", "community"], ["Data Analyst", "analyst"], ["Security Analyst", "analyst"],
    ["Solutions Consultant", "consultant"], ["Director of Finance", "non-engineering leadership"], ["VP of People", "non-engineering leadership"],
    ["Head of Partnerships", "non-engineering leadership"],
  ];
  it.each(dropped)("drops %s (%s)", (t, why) => expect(excludedTitle(t)).toBe(why));

  it("uses only the configured list (empty list keeps keyword roles)", () => {
    expect(excludedTitle("Sales Engineer", [])).toBeNull();
    expect(excludedTitle("Growth Hacker", ["growth hacker"])).toBe("growth hacker");
    expect(DEFAULT_SETTINGS.excludeTitleKeywords).toEqual(DEFAULT_EXCLUDE_TITLE_KEYWORDS);
  });

  it("never looks at the description", () => {
    const profile = example as unknown as CandidateProfile;
    const job = makeJob({ source: "greenhouse", sourceId: "1", title: "Senior Software Engineer", company: "A", url: "https://x.test/1", location: "Remote - Worldwide",
      description: "Work with sales, support, marketing, recruiters and product managers. Remote from anywhere." });
    expect(ruleScore(job, profile, DEFAULT_SETTINGS).reasons.join(" ")).not.toMatch(/role excluded/);
    const pm = ruleScore({ ...job, title: "Product Manager" }, profile, DEFAULT_SETTINGS);
    expect(pm.eligible).toBe(false);
    expect(pm.reasons[0]).toBe("role excluded: product manager");
  });
});

describe("core roles (founder: Software / Frontend / Backend / Full-stack, any seniority, + TL / EM / AI / Architect)", () => {
  const core = [
    "Frontend Engineer (Design Systems)", "Full Stack Developer", "Full-Stack Engineer", "Fullstack Engineer", "Backend Developer", "Back-end Engineer",
    "Software Developer", "Software Engineer", "Mid-level Software Engineer", "Senior Software Engineer", "Staff Frontend Engineer", "Lead Backend Engineer",
    "Principal Software Engineer", "React/Node/TypeScript Engineer", "TypeScript Engineer", "Product Engineer", "Senior Software Engineer, Frontend",
    "Tech Lead", "Technical Lead", "Engineering Manager", "AI Engineer", "Senior LLM Engineer", "Solutions Architect", "Software Architect",
    "Frontend Engineer - Content Platform", "Full Stack Engineer, Sales Tools", "Backend Engineer (Support Systems)",
  ];
  it.each(core)("%s is core and never excluded", (t) => {
    expect(isCoreRole(t)).toBe(true);
    expect(excludedTitle(t)).toBeNull();
  });
  it.each(["Data Analyst", "Sales Engineer", "Product Manager", "Support Engineer", "Recruiter", "Site Reliability Engineer"])("%s is not core", (t) => expect(isCoreRole(t)).toBe(false));

  it("orders the apply queue: form adapter first, then core roles, else SQL order", () => {
    const rows = [
      { ats: "greenhouse", title: "Site Reliability Engineer" },
      { ats: null, title: "Senior Software Engineer" },
      { ats: "smartrecruiters", title: "Frontend Engineer" },
      { ats: "lever", title: "Full Stack Developer" },
      { ats: "ashby", title: "Data Engineer" },
      { ats: "greenhouse", title: "Engineering Manager" },
    ];
    expect([...rows].sort(applyOrder).map((r) => r.title)).toEqual([
      "Full Stack Developer", "Engineering Manager", "Site Reliability Engineer", "Data Engineer", "Senior Software Engineer", "Frontend Engineer",
    ]);
  });
});

describe("excludeQueuedTitles", () => {
  it("moves already-queued non-engineering jobs to ineligible and leaves engineering ones", () => {
    const db = openDb(":memory:");
    const titles = ["Staff Engineer", "Technical Writer", "Engineering Manager", "Account Executive"];
    upsertJobs(db, titles.map((title, i) => makeJob({ source: "greenhouse", sourceId: String(i), title, company: `C${i}`, url: `https://x.test/${i}` })), null);
    db.prepare("UPDATE jobs SET status = 'scored', eligible = 1, score = 80, score_reasons_json = '[\"skills: ts\"]'").run();
    expect(excludeQueuedTitles(db, DEFAULT_SETTINGS)).toBe(2);
    const rows = db.prepare("SELECT title, status, eligible, score_reasons_json AS r FROM jobs ORDER BY id").all() as { title: string; status: string; eligible: number; r: string }[];
    expect(rows.map((r) => [r.title, r.status])).toEqual([["Staff Engineer", "scored"], ["Technical Writer", "ineligible"], ["Engineering Manager", "scored"], ["Account Executive", "ineligible"]]);
    expect(JSON.parse(rows[1].r)).toEqual(["role excluded: technical writer", "skills: ts"]);
    expect(rows[1].eligible).toBe(0);
  });
});
