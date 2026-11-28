import { describe, expect, it } from "vitest";
import { openDb } from "../../src/db/index.js";
import { fetchAllSources, ALL_SOURCES } from "../../src/sources/index.js";
import { fakeHttp, fixtureJson, fixtureText } from "./helpers.js";

describe("fetchAllSources", () => {
  const routes = () => ({
    "https://remotive.com/api/remote-jobs": fixtureJson("remotive.json"),
    "https://remoteok.com/api": () => {
      throw new Error("HTTP 503 for https://remoteok.com/api");
    },
    "https://jobicy.com/api/v2/remote-jobs": fixtureJson("jobicy.json"),
    "https://himalayas.app/jobs/api": fixtureJson("himalayas.json"),
    "https://boards-api.greenhouse.io/v1/boards/": fixtureJson("greenhouse.json"),
    "https://relocate.me/sitemap-jobs.xml": () => {
      throw new Error("down");
    },
  });

  it("exposes every source id once", () => {
    const ids = ALL_SOURCES.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(expect.arrayContaining(["remotive", "remoteok", "weworkremotely", "arbeitnow", "himalayas", "jobicy", "hn", "relocateme", "greenhouse", "lever", "ashby", "workable", "smartrecruiters"]));
  });

  it("one failing source never kills the run; errors are reported", async () => {
    const http = fakeHttp(routes());
    const { jobs, perSource } = await fetchAllSources({ http, searchTerms: [], boardBudget: { remaining: 2 } }, { weworkremotely: false, arbeitnow: false, hn: false, lever: false, ashby: false, workable: false, smartrecruiters: false });
    expect(perSource.remoteok.error).toContain("503");
    expect(perSource.remotive.count).toBe(1);
    expect(perSource.jobicy.count).toBe(1);
    expect(perSource.himalayas.count).toBe(1);
    expect(perSource.relocateme.count).toBe(0); // graceful []
    expect(perSource.weworkremotely).toBeUndefined(); // disabled
    expect(jobs.length).toBeGreaterThanOrEqual(3);
    expect(perSource.greenhouse.count).toBeGreaterThan(0);
  });

  it("dedupes by source+sourceId", async () => {
    const http = fakeHttp(routes());
    const { jobs } = await fetchAllSources({ http, searchTerms: [], boardBudget: { remaining: 4 } }, { remoteok: false, weworkremotely: false, arbeitnow: false, himalayas: false, jobicy: false, hn: false, relocateme: false, lever: false, ashby: false, workable: false, smartrecruiters: false });
    const keys = jobs.map((j) => `${j.source}:${j.sourceId}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("with a db: seeds boards, discovers new ones from aggregator jobs, caps board fetches", async () => {
    const db = openDb(":memory:");
    const remotive = fixtureJson("remotive.json") as { jobs: { description: string }[] };
    remotive.jobs[0].description += " Apply https://jobs.lever.co/discoveredco/11111111-aaaa-bbbb ";
    const http = fakeHttp({ ...routes(), "https://remotive.com/api/remote-jobs": remotive, "https://api.lever.co/v0/postings/": [] });
    const { perSource } = await fetchAllSources({ http, db, searchTerms: [], boardBudget: { remaining: 5 } }, { remoteok: false, weworkremotely: false, arbeitnow: false, himalayas: false, jobicy: false, hn: false, relocateme: false, ashby: false, workable: false, smartrecruiters: false });
    const discovered = db.prepare("SELECT slug FROM ats_boards WHERE origin = 'discovered'").all();
    expect(discovered).toEqual([{ slug: "discoveredco" }]);
    const boardCalls = http.calls.filter((c) => c.includes("/boards/") || c.includes("api.lever.co"));
    expect(boardCalls.length).toBeLessThanOrEqual(5);
    expect(perSource.greenhouse).toBeDefined();
    void fixtureText;
  });
});
