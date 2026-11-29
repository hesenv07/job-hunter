import { describe, expect, it } from "vitest";
import { openDb } from "../../src/db/index.js";
import { activeBoards, detectAtsFromUrl, discoverBoardsFromJobs, markBoardResult, seedBoards } from "../../src/sources/boards.js";
import { SEEDS } from "../../src/sources/seeds.js";
import { makeJob } from "../../src/sources/util.js";

describe("detectAtsFromUrl", () => {
  const cases: [string, unknown][] = [
    ["https://boards.greenhouse.io/Acme/jobs/12345", { ats: "greenhouse", slug: "acme", jobId: "12345" }],
    ["https://job-boards.greenhouse.io/acme/jobs/9?gh_src=x", { ats: "greenhouse", slug: "acme", jobId: "9" }],
    ["https://job-boards.eu.greenhouse.io/acme", { ats: "greenhouse", slug: "acme" }],
    ["https://boards.greenhouse.io/embed/job_app?for=acme&token=777", { ats: "greenhouse", slug: "acme", jobId: "777" }],
    ["https://jobs.lever.co/acme/2a55d6c9-c564-443a-be3e-a3851db5a93b/apply", { ats: "lever", slug: "acme", jobId: "2a55d6c9-c564-443a-be3e-a3851db5a93b" }],
    ["https://jobs.eu.lever.co/acme", { ats: "lever", slug: "acme" }],
    ["https://jobs.ashbyhq.com/PostHog/db808740-242e-4a40-ad43-d41f26c049d7", { ats: "ashby", slug: "PostHog", jobId: "db808740-242e-4a40-ad43-d41f26c049d7" }],
    ["https://apply.workable.com/huggingface/j/81B46579FE/", { ats: "workable", slug: "huggingface", jobId: "81B46579FE" }],
    ["https://acme.workable.com/", { ats: "workable", slug: "acme" }],
    ["https://jobs.smartrecruiters.com/BoschGroup/744000164121139-platform-engineer", { ats: "smartrecruiters", slug: "BoschGroup", jobId: "744000164121139-platform-engineer" }],
  ];
  it.each(cases)("%s", (url, expected) => {
    expect(detectAtsFromUrl(url)).toMatchObject(expected as object);
  });
  it("returns null for non-ATS, board-less or unsafe URLs", () => {
    for (const u of ["https://example.com/careers", "https://apply.workable.com/j/81B46579FE", "https://boards.greenhouse.io/", "javascript:alert(1)", "not a url", "", null, undefined]) {
      expect(detectAtsFromUrl(u as string)).toBeNull();
    }
  });
});

describe("board registry", () => {
  const fresh = () => openDb(":memory:");

  it("seedBoards is idempotent and uses origin=seed", () => {
    const db = fresh();
    expect(seedBoards(db)).toBe(SEEDS.length);
    expect(seedBoards(db)).toBe(0);
    const n = db.prepare("SELECT COUNT(*) AS n FROM ats_boards WHERE origin = 'seed'").get() as { n: number };
    expect(n.n).toBe(SEEDS.length);
  });

  it("seed list is clean and big enough", () => {
    expect(SEEDS.length).toBeGreaterThanOrEqual(500);
    const keys = new Set(SEEDS.map((s) => `${s.ats}:${s.slug.toLowerCase()}`));
    expect(keys.size).toBe(SEEDS.length);
    for (const s of SEEDS) expect(s.slug).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
  });

  it("discovers boards from applyUrl, url and descriptions without duplicating seeds", () => {
    const db = fresh();
    seedBoards(db);
    const base = { source: "remotive" as const, sourceId: "1", title: "T", company: "Newco" };
    const jobs = [
      makeJob({ ...base, url: "https://remotive.com/x", applyUrl: "https://boards.greenhouse.io/newco/jobs/1" }),
      makeJob({ ...base, sourceId: "2", company: "Other", url: "https://jobs.lever.co/othercorp/abc12345-0000", description: "Apply: https://jobs.ashbyhq.com/FooBar/11111111-2222. Thanks" }),
      makeJob({ ...base, sourceId: "3", url: "https://boards.greenhouse.io/gitlab/jobs/5" }), // already a seed
      makeJob({ ...base, sourceId: "4", url: "https://example.com/x" }),
    ];
    const added = discoverBoardsFromJobs(db, jobs);
    expect(added).toBe(3);
    const rows = db.prepare("SELECT ats, slug, company, origin FROM ats_boards WHERE origin = 'discovered' ORDER BY slug").all();
    expect(rows).toEqual([
      { ats: "ashby", slug: "FooBar", company: null, origin: "discovered" },
      { ats: "greenhouse", slug: "newco", company: "Newco", origin: "discovered" },
      { ats: "lever", slug: "othercorp", company: "Other", origin: "discovered" },
    ]);
    expect(discoverBoardsFromJobs(db, jobs)).toBe(0);
  });

  it("deactivates a board after 5 consecutive failures; success resets", () => {
    const db = fresh();
    seedBoards(db);
    const b = activeBoards(db, "lever")[0];
    for (let i = 0; i < 4; i++) markBoardResult(db, b.id, false);
    expect(activeBoards(db, "lever").some((x) => x.id === b.id)).toBe(true);
    markBoardResult(db, b.id, true);
    for (let i = 0; i < 4; i++) markBoardResult(db, b.id, false);
    expect(activeBoards(db, "lever").some((x) => x.id === b.id)).toBe(true);
    markBoardResult(db, b.id, false);
    expect(activeBoards(db, "lever").some((x) => x.id === b.id)).toBe(false);
    seedBoards(db); // never reactivates
    expect(activeBoards(db, "lever").some((x) => x.id === b.id)).toBe(false);
  });

  it("rotates: least recently fetched boards come first", () => {
    const db = fresh();
    seedBoards(db);
    const all = activeBoards(db, "ashby");
    markBoardResult(db, all[0].id, true);
    const after = activeBoards(db, "ashby");
    expect(after[0].id).not.toBe(all[0].id);
    expect(after[after.length - 1].id).toBe(all[0].id);
  });
});
