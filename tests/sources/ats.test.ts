import { describe, expect, it } from "vitest";
import { openDb } from "../../src/db/index.js";
import { parseGreenhouse, greenhouse } from "../../src/sources/greenhouse.js";
import { parseLever } from "../../src/sources/lever.js";
import { parseAshby } from "../../src/sources/ashby.js";
import { parseWorkable } from "../../src/sources/workable.js";
import { parseSmartRecruitersDetail, parseSmartRecruitersList, smartrecruiters } from "../../src/sources/smartrecruiters.js";
import { seedBoards, activeBoards } from "../../src/sources/boards.js";
import { fakeHttp, fixtureJson } from "./helpers.js";

const board = (slug: string) => ({ slug, company: null as string | null });

describe("greenhouse", () => {
  const jobs = parseGreenhouse(fixtureJson("greenhouse.json"), board("examplegh"));
  it("decodes escaped content, fills ATS fields and pay", () => {
    expect(jobs).toHaveLength(3);
    expect(jobs[0]).toMatchObject({
      source: "greenhouse",
      sourceId: "111",
      company: "Example GH",
      ats: "greenhouse",
      atsCompany: "examplegh",
      applyUrl: "https://job-boards.greenhouse.io/examplegh/jobs/111",
      remote: true,
      salaryMin: 90000,
      salaryMax: 120000,
      salaryCurrency: "USD",
      tags: ["Engineering"],
    });
    expect(jobs[0].description).toBe("Build services & APIs.");
  });
  it("detects relocation without remote", () => {
    expect(jobs[2]).toMatchObject({ remote: null, relocation: true });
  });
  it("source keeps only remote/relocation jobs and filters by search terms", async () => {
    const http = fakeHttp({ "https://boards-api.greenhouse.io/v1/boards/": fixtureJson("greenhouse.json") });
    const db = openDb(":memory:");
    db.prepare("INSERT INTO ats_boards (ats, slug, company) VALUES ('greenhouse', 'examplegh', 'Example GH')").run();
    const out = await greenhouse.fetch({ http, db, searchTerms: [] });
    expect(out.map((j) => j.sourceId)).toEqual(["111", "113"]); // NYC onsite sales dropped
    const termed = await greenhouse.fetch({ http, db, searchTerms: ["platform"] });
    expect(termed.map((j) => j.sourceId)).toEqual(["113"]);
  });
  it("tracks board health and honours the shared budget", async () => {
    const db = openDb(":memory:");
    db.prepare("INSERT INTO ats_boards (ats, slug) VALUES ('greenhouse', 'dead')").run();
    db.prepare("INSERT INTO ats_boards (ats, slug) VALUES ('greenhouse', 'alive')").run();
    const http = fakeHttp({
      "https://boards-api.greenhouse.io/v1/boards/dead": () => {
        throw new Error("HTTP 404");
      },
      "https://boards-api.greenhouse.io/v1/boards/alive": fixtureJson("greenhouse.json"),
    });
    const out = await greenhouse.fetch({ http, db, searchTerms: [] });
    expect(out.length).toBe(2);
    const row = db.prepare("SELECT failures FROM ats_boards WHERE slug = 'dead'").get() as { failures: number };
    expect(row.failures).toBe(1);
    const budget = { remaining: 1 };
    http.calls.length = 0;
    await greenhouse.fetch({ http, db, searchTerms: [], boardBudget: budget });
    expect(http.calls).toHaveLength(1);
    expect(budget.remaining).toBe(0);
  });
  it("without a db it uses the seed list", async () => {
    const http = fakeHttp({ "https://boards-api.greenhouse.io/v1/boards/": { jobs: [] } });
    await greenhouse.fetch({ http, searchTerms: [], boardBudget: { remaining: 3 } });
    expect(http.calls).toHaveLength(3);
  });
});

describe("lever", () => {
  const jobs = parseLever(fixtureJson("lever.json"), { slug: "examplelv", company: "Example LV" });
  it("parses workplaceType, salary range and description lists", () => {
    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toMatchObject({ remote: true, salaryMin: 75000, salaryMax: 95000, salaryCurrency: "EUR", ats: "lever", atsCompany: "examplelv", company: "Example LV", location: "Remote - Europe" });
    expect(jobs[0].description).toContain("Own our platform.");
    expect(jobs[0].description).toContain("What you will do");
    expect(jobs[0].applyUrl).toMatch(/\/apply$/);
    expect(jobs[1].remote).toBeNull();
  });
});

describe("ashby", () => {
  const jobs = parseAshby(fixtureJson("ashby.json"), { slug: "ExampleAB", company: "Example AB" });
  it("skips unlisted, uses structured remote + compensation", () => {
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ remote: true, salaryMin: 211400, salaryMax: 290600, salaryCurrency: "USD", ats: "ashby", atsCompany: "ExampleAB", location: "Remote; Berlin" });
    expect(jobs[0].title).toBe("Technical Support Engineer");
  });
});

describe("workable", () => {
  const jobs = parseWorkable(fixtureJson("workable.json"), { slug: "examplewk", company: null });
  it("uses telecommuting and account name", () => {
    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toMatchObject({ company: "Example WK", remote: true, relocation: true, location: "Paris, Ile-de-France, France", applyUrl: "https://apply.workable.com/j/81B46579FE/apply", atsCompany: "examplewk" });
    expect(jobs[1].remote).toBeNull();
  });
});

describe("smartrecruiters", () => {
  const listings = parseSmartRecruitersList(fixtureJson("sr-list.json"));
  it("lists then details only remote postings", async () => {
    expect(listings).toHaveLength(2);
    const detail = parseSmartRecruitersDetail(fixtureJson("sr-detail.json"), listings[0], { slug: "ExampleSR", company: null })!;
    expect(detail).toMatchObject({ remote: true, relocation: true, ats: "smartrecruiters", atsCompany: "ExampleSR", company: "Example SR", sourceId: "744000164121139" });
    expect(detail.description).toContain("Run our platform");

    const http = fakeHttp({
      "https://api.smartrecruiters.com/v1/companies/ExampleSR/postings?": fixtureJson("sr-list.json"),
      "https://api.smartrecruiters.com/v1/companies/ExampleSR/postings/744000164121139": fixtureJson("sr-detail.json"),
    });
    const db = openDb(":memory:");
    db.prepare("INSERT INTO ats_boards (ats, slug) VALUES ('smartrecruiters', 'ExampleSR')").run();
    const out = await smartrecruiters.fetch({ http, db, searchTerms: [] });
    expect(out).toHaveLength(1);
    expect(http.calls.some((c) => c.endsWith("/744000164121140"))).toBe(false);
  });
});

describe("seed boards feed the sources", () => {
  it("activeBoards returns seeds after seeding", () => {
    const db = openDb(":memory:");
    seedBoards(db);
    expect(activeBoards(db, "greenhouse").length).toBeGreaterThan(30);
    expect(activeBoards(db).length).toBeGreaterThan(80);
  });
});
