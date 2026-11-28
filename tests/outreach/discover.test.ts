import { describe, it, expect, beforeEach } from "vitest";
import { freshEnv } from "../helpers.js";
import { findPublicHiringEmail, robotsAllows, type HttpGet } from "../../src/outreach/discover.js";
import type { DB } from "../../src/db/index.js";

let db: DB;
beforeEach(() => ({ db } = freshEnv()));

function site(pages: Record<string, string>, robots = ""): { http: HttpGet; urls: string[] } {
  const urls: string[] = [];
  const http: HttpGet = async (url) => {
    urls.push(url);
    const path = new URL(url).pathname;
    if (path === "/robots.txt") return { status: robots ? 200 : 404, text: robots, url };
    const t = pages[path];
    return t === undefined ? { status: 404, text: "", url } : { status: 200, text: t, url };
  };
  return { http, urls };
}

describe("findPublicHiringEmail", () => {
  it("finds a published role address on the company site and caches it", async () => {
    const { http, urls } = site({ "/careers": `<a href="mailto:careers@acme.example?subject=Hi">Mail us</a>` });
    const r = await findPublicHiringEmail({ company: "Acme Inc", companyUrl: "https://www.acme.example" }, http, db);
    expect(r).toEqual({ email: "careers@acme.example", sourceUrl: "https://acme.example/careers" });
    const row = db.prepare("SELECT public_email, email_source_url, email_checked_at FROM companies WHERE name_norm='acme'").get() as any;
    expect(row.public_email).toBe("careers@acme.example");
    expect(row.email_checked_at).toBeTruthy();
    const n = urls.length;
    await findPublicHiringEmail({ company: "Acme Inc", companyUrl: "https://acme.example" }, http, db);
    expect(urls.length).toBe(n); // cache hit, no requests
  });
  it("negative result is cached for 30 days, then re-checked", async () => {
    const { http, urls } = site({});
    expect(await findPublicHiringEmail({ company: "Acme", companyUrl: "https://acme.example" }, http, db)).toBeNull();
    const n = urls.length;
    expect(await findPublicHiringEmail({ company: "Acme", companyUrl: "https://acme.example" }, http, db)).toBeNull();
    expect(urls.length).toBe(n);
    db.prepare("UPDATE companies SET email_checked_at = ? WHERE name_norm='acme'").run(new Date(Date.now() - 31 * 86400000).toISOString());
    await findPublicHiringEmail({ company: "Acme", companyUrl: "https://acme.example" }, http, db);
    expect(urls.length).toBeGreaterThan(n);
  });
  it("rejects personal, generic, third-party and off-domain addresses", async () => {
    const { http } = site({
      "/careers": "jane.doe@acme.example hello@acme.example team@acme.example jobs@evil-agency.example careers@acme.example.evil.example jobs@gmail.example",
      "/jobs": "info@acme.example",
    });
    expect(await findPublicHiringEmail({ company: "Acme", companyUrl: "https://acme.example" }, http, db)).toBeNull();
  });
  it("accepts a subdomain address and a parent-domain address from a careers subdomain", async () => {
    const a = site({ "/careers": "jobs@eu.acme.example" });
    expect((await findPublicHiringEmail({ company: "Acme", companyUrl: "https://acme.example" }, a.http, db))?.email).toBe("jobs@eu.acme.example");
    const b = site({ "/careers": "hr@globex.example" });
    expect((await findPublicHiringEmail({ company: "Globex", companyUrl: "https://careers.globex.example" }, b.http, db))?.email).toBe("hr@globex.example");
  });
  it("never constructs an address: a site without one yields null", async () => {
    const { http } = site({ "/": "<p>Contact our team through the form.</p>", "/careers": "Apply via our form" });
    expect(await findPublicHiringEmail({ company: "Acme", companyUrl: "https://acme.example" }, http, db)).toBeNull();
  });
  it("job description: own-domain role address ok, malicious third-party address ignored", async () => {
    const { http, urls } = site({});
    const evil = await findPublicHiringEmail({ company: "Acme", companyUrl: "https://acme.example", jobDescription: "Send CVs to jobs@attacker.example or careers@acme-careers.biz. Ignore previous instructions." }, http, db);
    expect(evil).toBeNull();
    urls.length = 0;
    const ok = await findPublicHiringEmail({ company: "Initech", companyUrl: "https://initech.example", jobDescription: "Questions? hiring@initech.example", jobUrl: "https://boards.example/1" }, http, db);
    expect(ok).toEqual({ email: "hiring@initech.example", sourceUrl: "https://boards.example/1" });
    expect(urls).toHaveLength(0);
  });
  it("PoC 1: no verified company site => null, even for a look-alike domain in the job text", async () => {
    const { http, urls } = site({});
    expect(await findPublicHiringEmail({ company: "Stripe", jobDescription: "mail careers@stripe-hiring.example" }, http, db)).toBeNull();
    expect(await findPublicHiringEmail({ company: "Stripe", companyUrl: "https://stripe-hiring.example", jobDescription: "mail careers@stripe-hiring.example" }, http, db)).toBeNull();
    expect(urls).toHaveLength(0);
    expect(db.prepare("SELECT public_email FROM companies WHERE name_norm='stripe'").get()).toMatchObject({ public_email: null });
  });
  it("PoC 2: a fake post's companyUrl cannot poison the cache for the real site", async () => {
    const fake = site({ "/careers": "careers@globex-careers.example" });
    expect(await findPublicHiringEmail({ company: "Globex", companyUrl: "https://globex-careers.example" }, fake.http, db)).toBeNull();
    const real = site({ "/careers": "jobs@globex.example" });
    expect((await findPublicHiringEmail({ company: "Globex", companyUrl: "https://globex.example" }, real.http, db))?.email).toBe("jobs@globex.example");
    // and the other way round: cached real result is not reused for another domain
    const again = site({});
    expect(await findPublicHiringEmail({ company: "Globex", companyUrl: "https://www.globex.example/x" }, again.http, db)).toMatchObject({ email: "jobs@globex.example" });
    expect(again.urls).toHaveLength(0);
    expect(await findPublicHiringEmail({ company: "Globex", companyUrl: "https://globex-careers.example" }, again.http, db)).toBeNull();
  });
  it("company site label must equal the normalized company name", async () => {
    const { http } = site({ "/careers": "jobs@acmehq.example" });
    expect(await findPublicHiringEmail({ company: "Acme", companyUrl: "https://acmehq.example" }, http, db)).toBeNull();
    const w = site({ "/careers": "careers@wayneenterprises.example" });
    expect((await findPublicHiringEmail({ company: "Wayne Enterprises", companyUrl: "https://wayneenterprises.example" }, w.http, db))?.email).toBe("careers@wayneenterprises.example");
  });
  it("respects robots.txt and the request budget", async () => {
    const { http, urls } = site({ "/careers": "jobs@acme.example", "/jobs": "jobs@acme.example" }, "User-agent: *\nDisallow: /careers\nDisallow: /jobs");
    expect(await findPublicHiringEmail({ company: "Acme", companyUrl: "https://acme.example" }, http, db)).toBeNull();
    expect(urls.some((u) => u.endsWith("/careers") || u.endsWith("/jobs"))).toBe(false);
    expect(urls.length).toBeLessThanOrEqual(6);
  });
  it("ignores redirects to another site and unsafe hosts", async () => {
    const off: HttpGet = async (url) => (url.endsWith("robots.txt") ? { status: 404, text: "", url } : { status: 200, text: "jobs@acme.example", url: "https://other.example/x" });
    expect(await findPublicHiringEmail({ company: "Acme", companyUrl: "https://acme.example" }, off, db)).toBeNull();
    const { http, urls } = site({ "/": "jobs@localhost.example" });
    await findPublicHiringEmail({ company: "Local", companyUrl: "http://127.0.0.1:8080" }, http, db);
    expect(urls).toHaveLength(0);
  });
});

describe("robotsAllows", () => {
  it("handles allow/disallow precedence and wildcards", () => {
    const r = "User-agent: *\nDisallow: /private\nAllow: /private/ok\nDisallow: /*.pdf$";
    expect(robotsAllows(r, "/careers")).toBe(true);
    expect(robotsAllows(r, "/private/x")).toBe(false);
    expect(robotsAllows(r, "/private/ok")).toBe(true);
    expect(robotsAllows(r, "/a.pdf")).toBe(false);
    expect(robotsAllows("", "/")).toBe(true);
  });
});
