import { describe, expect, it } from "vitest";
import { parseRemotive } from "../../src/sources/remotive.js";
import { parseRemoteOk } from "../../src/sources/remoteok.js";
import { parseWwrRss } from "../../src/sources/weworkremotely.js";
import { parseArbeitnow, arbeitnow } from "../../src/sources/arbeitnow.js";
import { parseHimalayas } from "../../src/sources/himalayas.js";
import { parseJobicy } from "../../src/sources/jobicy.js";
import { parseRelocateJobPage, parseRelocateSitemap, relocateme } from "../../src/sources/relocateme.js";
import { remotive } from "../../src/sources/remotive.js";
import { fakeHttp, fixtureJson, fixtureText } from "./helpers.js";

describe("remotive", () => {
  const jobs = parseRemotive(fixtureJson("remotive.json"));
  it("normalises fields and drops unsafe URLs", () => {
    expect(jobs).toHaveLength(1);
    const j = jobs[0];
    expect(j).toMatchObject({
      source: "remotive",
      sourceId: "1001",
      title: "Senior Backend Engineer",
      company: "Acme Example",
      remote: true,
      relocation: true,
      salaryMin: 80000,
      salaryMax: 120000,
      salaryCurrency: "USD",
      postedAt: "2026-11-25T11:26:35.000Z",
    });
    expect(j.description).toContain("relocation assistance");
    expect(j.description).not.toContain("<");
    expect(j.tags).toContain("python");
  });
  it("queries per search term (max 3) and dedupes", async () => {
    const http = fakeHttp({ "https://remotive.com/api/remote-jobs": fixtureJson("remotive.json") });
    const out = await remotive.fetch({ http, searchTerms: ["a", "b", "c", "d"] });
    expect(http.calls).toHaveLength(3);
    expect(out).toHaveLength(1);
  });
});

describe("remoteok", () => {
  const jobs = parseRemoteOk(fixtureJson("remoteok.json"));
  it("skips the legal notice and keeps the link-back url", () => {
    expect(jobs).toHaveLength(2);
    expect(jobs[0].url).toMatch(/^https:\/\/remoteOK\.com\//i);
    expect(jobs[0]).toMatchObject({ salaryMin: 50000, salaryMax: 140000, salaryCurrency: "USD", remote: true });
  });
  it("detects explicit no-sponsorship", () => {
    expect(jobs[0].relocation).toBe(false);
  });
  it("zero salary means none", () => {
    expect(jobs[1]).toMatchObject({ salaryMin: null, salaryMax: null, salaryCurrency: null });
  });
});

describe("weworkremotely", () => {
  const jobs = parseWwrRss(fixtureText("wwr.rss"));
  it("splits Company: Role and parses description/location", () => {
    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toMatchObject({ company: "Example Corp", title: "Staff Platform Engineer", remote: true, relocation: true, location: "Europe Only" });
    expect(jobs[0].tags).toEqual(expect.arrayContaining(["DevOps and Sysadmin", "Go"]));
    expect(jobs[0].postedAt).toBe("2026-11-28T21:00:48.000Z");
    expect(jobs[0].description).not.toContain("&lt;");
  });
  it("handles titles without a company", () => {
    expect(jobs[1]).toMatchObject({ company: "", title: "Solo Title Without Company", location: "Remote" });
  });
});

describe("arbeitnow", () => {
  const jobs = parseArbeitnow(fixtureJson("arbeitnow.json"));
  it("parses and detects relocation/remote", () => {
    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toMatchObject({ relocation: true, remote: null, location: "Berlin", company: "Beispiel GmbH" });
    expect(jobs[1].remote).toBe(true);
  });
  it("stops paging when there is no next link", async () => {
    const http = fakeHttp({ "https://www.arbeitnow.com/api/job-board-api": fixtureJson("arbeitnow.json") });
    const out = await arbeitnow.fetch({ http, searchTerms: [], maxPages: 5 });
    expect(http.calls).toHaveLength(1);
    expect(out).toHaveLength(2);
  });
});

describe("himalayas", () => {
  it("annualises hourly pay and joins location restrictions", () => {
    const [j] = parseHimalayas(fixtureJson("himalayas.json"));
    expect(j).toMatchObject({ salaryMin: 115200, salaryMax: 172800, salaryCurrency: "USD", location: "Germany, Poland", relocation: true, remote: true });
    expect(j.applyUrl).toContain("utm_source=api");
    expect(j.companyUrl).toBe("https://himalayas.app/companies/beispiel-remote");
  });
});

describe("jobicy", () => {
  it("annualises monthly pay and keeps the credit link", () => {
    const [j] = parseJobicy(fixtureJson("jobicy.json"));
    expect(j).toMatchObject({ salaryMin: 96000, salaryMax: 120000, salaryCurrency: "EUR", relocation: true, location: "Europe" });
    expect(j.url).toBe("https://jobicy.com/jobs/164721-senior-ai-infra");
  });
});

describe("relocateme", () => {
  it("reads the sitemap newest first and ignores foreign hosts", () => {
    const e = parseRelocateSitemap(fixtureText("relocateme-sitemap.xml"));
    expect(e.map((x) => x.lastmod)).toEqual(["2026-11-27", "2026-11-19"]);
  });
  it("parses JSON-LD and marks relocation", () => {
    const url = "https://relocate.me/netherlands/amsterdam/example-co/security-engineer-10303";
    const j = parseRelocateJobPage(fixtureText("relocateme-job.html"), url)!;
    expect(j).toMatchObject({ source: "relocateme", sourceId: "10303", company: "Example Co", location: "Amsterdam, Netherlands", relocation: true, companyUrl: "https://www.example.com/" });
    expect(j.description).toContain("Protect our marketplace");
    expect(parseRelocateJobPage("<html></html>", url)).toBeNull();
  });
  it("returns [] with a logged reason when the sitemap is unavailable", async () => {
    const http = fakeHttp({}); // every URL throws
    expect(await relocateme.fetch({ http, searchTerms: [] })).toEqual([]);
  });
  it("fetches only the newest N pages", async () => {
    const http = fakeHttp({
      "https://relocate.me/sitemap-jobs.xml": fixtureText("relocateme-sitemap.xml"),
      "https://relocate.me/netherlands": fixtureText("relocateme-job.html"),
    });
    const out = await relocateme.fetch({ http, searchTerms: [], maxPages: 1 });
    expect(out).toHaveLength(1);
    expect(http.calls).toHaveLength(2);
  });
});
