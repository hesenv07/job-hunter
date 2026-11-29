import { describe, expect, it } from "vitest";
import { openDb, type DB } from "../../src/db/index.js";
import { HttpError } from "../../src/sources/http.js";
import { canonicalApplyUrl, extractAtsUrls, matchPosting, resolveAggregatorJobs, slugCandidates, titleSimilarity } from "../../src/sources/resolve.js";
import { makeJob } from "../../src/sources/util.js";
import { upsertJobs } from "../../src/run/jobsRepo.js";
import { atsQueue, jobForApply } from "../../src/run/daily.js";
import { canAutoApply } from "../../src/apply/index.js";
import type { JobRowDb } from "../../src/run/jobsRepo.js";
import type { JobPosting } from "../../src/types.js";
import { fakeHttp } from "./helpers.js";

const notFound = (url: string) => () => { throw new HttpError(404, url); };

function seedJob(db: DB, p: Partial<JobPosting> & Pick<JobPosting, "source" | "sourceId" | "title" | "company" | "url">, status = "scored"): number {
  const job = makeJob({ location: "Remote", remote: true, ...p } as Parameters<typeof makeJob>[0]);
  upsertJobs(db, [job], null);
  const row = db.prepare("SELECT id FROM jobs WHERE key = ?").get(`${p.source}:${p.sourceId}`) as { id: number };
  db.prepare("UPDATE jobs SET status = ?, eligible = 1, score = 80 WHERE id = ?").run(status, row.id);
  return row.id;
}
const row = (db: DB, id: number) => db.prepare("SELECT * FROM jobs WHERE id = ?").get(id) as JobRowDb;

describe("resolver helpers", () => {
  it("derives board slugs from the full company name only", () => {
    expect(slugCandidates("Gusto, Inc.")).toContain("gusto");
    expect(slugCandidates("Customer.io")).toEqual(expect.arrayContaining(["customerio", "customer-io"]));
    expect(slugCandidates("Cockroach Labs")).toEqual(expect.arrayContaining(["cockroachlabs", "cockroach-labs", "cockroach"]));
    expect(slugCandidates("Rubrik Job Board")).toContain("rubrik");
    expect(slugCandidates("Ping Identity")).not.toContain("ping");
  });

  it("matches titles across sources but never across seniority", () => {
    expect(titleSimilarity("Software Engineer, Payments", "Software Engineer, Payments")).toBe(1);
    expect(titleSimilarity("Sr. Backend Engineer (Remote, EU)", "Senior Backend Engineer")).toBe(1);
    expect(titleSimilarity("Senior Backend Engineer", "Staff Backend Engineer")).toBe(0);
    expect(titleSimilarity("Senior Backend Engineer", "Senior Data Analyst")).toBeLessThan(0.5);
    const p = (title: string, location: string) => makeJob({ source: "greenhouse", sourceId: title + location, title, company: "A", url: "https://x.test/" + encodeURIComponent(title + location), location });
    const m = matchPosting({ title: "Senior Frontend Engineer", location: "Remote - Germany" }, [p("Senior Frontend Engineer", "New York"), p("Senior Frontend Engineer", "Germany"), p("Product Designer", "Germany")]);
    expect(m?.location).toBe("Germany");
    expect(matchPosting({ title: "Head of Sales", location: "" }, [p("Senior Frontend Engineer", "")])).toBeNull();
  });

  it("extracts ATS URLs from HTML and JSON-escaped scripts", () => {
    const html = `<a href="https://jobs.lever.co/acme/2a55d6c9-c564-443a-be3e-a3851db5a93b">Apply</a>
      <script>{"url":"https:\\/\\/job-boards.greenhouse.io\\/foo\\/jobs\\/123?gh_src=a&amp;x=1"}</script> https://example.com/jobs`;
    expect(extractAtsUrls(html)).toEqual([
      "https://jobs.lever.co/acme/2a55d6c9-c564-443a-be3e-a3851db5a93b",
      "https://job-boards.greenhouse.io/foo/jobs/123?gh_src=a&x=1",
    ]);
  });

  it("builds adapter-friendly apply URLs for company-hosted Greenhouse boards and Workable", () => {
    const gh = makeJob({ source: "greenhouse", sourceId: "7412345", title: "T", company: "Airbnb", url: "https://careers.airbnb.com/positions/7412345" });
    expect(canonicalApplyUrl("greenhouse", "airbnb", gh)).toBe("https://careers.airbnb.com/positions/7412345?gh_jid=7412345");
    const wk = makeJob({ source: "workable", sourceId: "ABC123", title: "T", company: "X", url: "https://apply.workable.com/j/ABC123" });
    expect(canonicalApplyUrl("workable", "xco", wk)).toBe("https://apply.workable.com/xco/j/ABC123/");
  });
});

describe("resolveAggregatorJobs", () => {
  it("resolves by company board, by page link, skips login walls, caches misses and learns boards", async () => {
    const db = openDb(":memory:");
    const airbnb = seedJob(db, { source: "weworkremotely", sourceId: "w1", title: "Software Engineer, Payments", company: "Airbnb", url: "https://weworkremotely.com/remote-jobs/airbnb-software-engineer-payments", applyUrl: "https://weworkremotely.com/remote-jobs/airbnb-software-engineer-payments" });
    const hn = seedJob(db, { source: "hn", sourceId: "h1", title: "Senior Full-Stack Engineer", company: "Distru", url: "https://news.ycombinator.com/item?id=1", applyUrl: "https://distru.com/careers" });
    const nobody = seedJob(db, { source: "arbeitnow", sourceId: "a1", title: "Staff Engineer", company: "Nowhere GmbH", url: "https://www.arbeitnow.com/jobs/companies/nowhere/staff-engineer-1" });
    const walled = seedJob(db, { source: "jobicy", sourceId: "j1", title: "Lead Engineer", company: "Walled", url: "https://jobicy.com/jobs/1-lead-engineer" });

    const routes: Record<string, unknown> = {
      "https://boards-api.greenhouse.io/v1/boards/airbnb/jobs": { jobs: [
        { id: 7412345, title: "Software Engineer, Payments", absolute_url: "https://careers.airbnb.com/positions/7412345", location: { name: "United States" } },
        { id: 7412346, title: "Senior Data Scientist", absolute_url: "https://careers.airbnb.com/positions/7412346", location: { name: "Remote" } },
      ] },
      "https://distru.com/careers": `<html><a href="https://jobs.lever.co/distru/11111111-2222-3333-4444-555555555555">Senior Full-Stack Engineer</a></html>`,
      "https://www.arbeitnow.com/jobs/companies/nowhere/staff-engineer-1": "<html>Apply now on Arbeitnow.</html>",
      "https://jobicy.com/jobs/1-lead-engineer": `<a class="apply-btn apply-btn--locked">Create an account to view full job details.</a>`,
    };
    for (const ats of ["boards-api.greenhouse.io/v1/boards", "api.lever.co/v0/postings", "api.ashbyhq.com/posting-api/job-board", "apply.workable.com/api/v1/widget/accounts"])
      for (const slug of ["nowhere", "walled"]) routes[`https://${ats}/${slug}`] = notFound(`https://${ats}/${slug}`);
    const http = fakeHttp(routes);

    const s = await resolveAggregatorJobs(db, http, { nowMs: Date.parse("2026-11-29T00:00:00Z") });
    expect(s).toMatchObject({ considered: 4, resolved: 2, viaBoard: 1, viaLink: 1, loginWalled: 2, unresolved: 2 });
    // WWR is login-gated: never fetched.
    expect(http.calls.some((u) => u.includes("weworkremotely.com"))).toBe(false);

    const a = row(db, airbnb);
    expect(a).toMatchObject({ ats: "greenhouse", ats_company: "airbnb", apply_url: "https://careers.airbnb.com/positions/7412345?gh_jid=7412345" });
    expect(canAutoApply(jobForApply(a))).toBe(true);
    const h = row(db, hn);
    expect(h).toMatchObject({ ats: "lever", ats_company: "distru" });
    expect(canAutoApply(jobForApply(h))).toBe(true);
    expect(row(db, nobody).ats).toBeNull();
    expect(row(db, walled).ats).toBeNull();

    const learned = db.prepare("SELECT ats, slug FROM ats_boards WHERE origin = 'discovered' ORDER BY slug").all();
    expect(learned).toEqual([{ ats: "greenhouse", slug: "airbnb" }, { ats: "lever", slug: "distru" }]);

    // Second call within the retry window: nothing is re-fetched.
    const before = http.calls.length;
    const s2 = await resolveAggregatorJobs(db, http, { nowMs: Date.parse("2026-11-29T01:00:00Z") });
    expect(s2.considered).toBe(0);
    expect(s2.cached).toBe(2);
    expect(http.calls.length).toBe(before);
  });

  it("marks a resolved job as duplicate when the same company + role is already queued via an ATS", async () => {
    const db = openDb(":memory:");
    seedJob(db, { source: "greenhouse", sourceId: "1", title: "Senior Backend Engineer", company: "Acme", url: "https://job-boards.greenhouse.io/acme/jobs/1", applyUrl: "https://job-boards.greenhouse.io/acme/jobs/1", ats: "greenhouse", atsCompany: "acme" });
    // Seeded straight into the queue (as if it had slipped past the insert-time dedupe): caught when it resolves.
    const agg = seedJob(db, { source: "remoteok", sourceId: "r1", title: "Senior Backend Engineer", company: "Acme Inc", url: "https://remoteok.com/remote-jobs/1" });
    const http = fakeHttp({
      "https://remoteok.com/remote-jobs/1": "<html></html>",
      "https://boards-api.greenhouse.io/v1/boards/acme/jobs": { jobs: [{ id: 1, title: "Senior Backend Engineer", absolute_url: "https://job-boards.greenhouse.io/acme/jobs/1" }] },
    });
    db.prepare("INSERT INTO ats_boards (ats, slug, company, origin) VALUES ('greenhouse', 'acme', 'Acme', 'seed')").run();
    const s = await resolveAggregatorJobs(db, http);
    expect(s.duplicates).toBe(1);
    expect(row(db, agg).status).toBe("duplicate");
  });

  it("stops asking an ATS API that answered 429 for the rest of the call", async () => {
    const db = openDb(":memory:");
    seedJob(db, { source: "arbeitnow", sourceId: "1", title: "Staff Engineer", company: "Alpha", url: "https://www.arbeitnow.com/jobs/1" });
    seedJob(db, { source: "arbeitnow", sourceId: "2", title: "Staff Engineer", company: "Beta", url: "https://www.arbeitnow.com/jobs/2" });
    const routes: Record<string, unknown> = { "https://www.arbeitnow.com/jobs/": "<html></html>", "https://apply.workable.com/": () => { throw new HttpError(429, "https://apply.workable.com/"); } };
    for (const h of ["https://boards-api.greenhouse.io/", "https://api.lever.co/", "https://api.ashbyhq.com/"]) routes[h] = () => { throw new HttpError(404, h); };
    const http = fakeHttp(routes);
    await resolveAggregatorJobs(db, http);
    expect(http.calls.filter((u) => u.startsWith("https://apply.workable.com/")).length).toBe(1);
  });

  it("does not touch the board budget beyond its cap and retries budget-starved jobs next time", async () => {
    const db = openDb(":memory:");
    const id = seedJob(db, { source: "arbeitnow", sourceId: "x", title: "Staff Engineer", company: "Budgetco", url: "https://www.arbeitnow.com/jobs/x" });
    const http = fakeHttp({ "https://www.arbeitnow.com/jobs/x": "<html></html>" });
    const s = await resolveAggregatorJobs(db, http, { maxBoardRequests: 0 });
    expect(s.boardRequests).toBe(0);
    expect(row(db, id).ats).toBeNull();
    expect(db.prepare("SELECT 1 FROM kv WHERE key = ?").get(`resolve:job:${id}`)).toBeUndefined();
  });
});

describe("apply queue", () => {
  it("counts only jobs with a form adapter (SmartRecruiters and aggregators excluded)", () => {
    const db = openDb(":memory:");
    seedJob(db, { source: "greenhouse", sourceId: "1", title: "Senior Engineer", company: "A", url: "https://job-boards.greenhouse.io/a/jobs/1", applyUrl: "https://job-boards.greenhouse.io/a/jobs/1", ats: "greenhouse", atsCompany: "a" });
    seedJob(db, { source: "greenhouse", sourceId: "2", title: "Staff Engineer", company: "A", url: "https://job-boards.greenhouse.io/a/jobs/2", applyUrl: "https://job-boards.greenhouse.io/a/jobs/2", ats: "greenhouse", atsCompany: "a" });
    seedJob(db, { source: "smartrecruiters", sourceId: "3", title: "Lead Engineer", company: "B", url: "https://jobs.smartrecruiters.com/B/3", ats: "smartrecruiters", atsCompany: "B" });
    seedJob(db, { source: "remoteok", sourceId: "4", title: "Architect", company: "C", url: "https://remoteok.com/remote-jobs/4" });
    expect(atsQueue(db, 50)).toEqual({ jobs: 2, companies: 1 });
  });
});
