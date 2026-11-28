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
  it("without a company site, description address must match the company name", async () => {
    const { http } = site({});
    expect(await findPublicHiringEmail({ company: "Umbrella Corp", jobDescription: "mail jobs@totally-other.example" }, http, db)).toBeNull();
    expect((await findPublicHiringEmail({ company: "Wayne Enterprises", jobDescription: "mail careers@wayneenterprises.example" }, http, db))?.email).toBe("careers@wayneenterprises.example");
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
