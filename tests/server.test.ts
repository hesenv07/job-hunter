import { describe, it, expect, beforeEach } from "vitest";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { freshEnv } from "./helpers.js";
import { createApp } from "../src/server/app.js";
import { now, type DB } from "../src/db/index.js";
import { upsertJobs } from "../src/run/jobsRepo.js";
import type { JobPosting } from "../src/types.js";

let db: DB;
let dir: string;
let runs: boolean[];
let app: ReturnType<typeof createApp>;
beforeEach(() => {
  ({ db, dir } = freshEnv());
  runs = [];
  mkdirSync(join(dir, "web"), { recursive: true });
  writeFileSync(join(dir, "web", "index.html"), "<html>ui</html>");
  app = createApp({
    db, isRunning: () => false, startRun: (d) => { runs.push(d); return { started: true }; }, startCvAnalysis: () => ({ started: false, reason: "no_cv" }),
    summaryToday: () => ({ text: "x", html: "x" }), hasGmail: () => false, hasTelegram: () => false, webDir: join(dir, "web"),
  });
});

const H = { host: "127.0.0.1:4310" };
const req = (path: string, init: RequestInit & { headers?: Record<string, string> } = {}) =>
  app.request(`http://127.0.0.1:4310${path}`, { ...init, headers: { ...H, ...(init.headers ?? {}) } });
const M = { "x-job-hunter": "1", "content-type": "application/json" };

const posting = (id: string, company: string, title: string, source: JobPosting["source"] = "remotive", ats: JobPosting["ats"] = null): JobPosting => ({
  source, sourceId: id, title, company, location: "Remote", remote: true, relocation: null, description: "", url: "https://x.example/" + id,
  applyUrl: null, ats, atsCompany: null, salaryMin: null, salaryMax: null, salaryCurrency: null, tags: [], postedAt: null,
});

describe("dashboard API security", () => {
  it("rejects foreign Host headers (DNS rebinding)", async () => {
    const r = await app.request("http://evil.example/api/overview", { headers: { host: "evil.example" } });
    expect(r.status).toBe(403);
  });
  it("mutations require the custom header and same origin", async () => {
    expect((await req("/api/kill", { method: "POST", body: JSON.stringify({ on: true }) })).status).toBe(403);
    expect((await req("/api/kill", { method: "POST", body: JSON.stringify({ on: true }), headers: { ...M, origin: "https://evil.example" } })).status).toBe(403);
    const ok = await req("/api/kill", { method: "POST", body: JSON.stringify({ on: true }), headers: M });
    expect(await ok.json()).toEqual({ halted: true, reason: "kill_switch" });
  });
  it("kill switch blocks manual runs", async () => {
    await req("/api/kill", { method: "POST", body: JSON.stringify({ on: true }), headers: M });
    const r = await req("/api/run", { method: "POST", body: JSON.stringify({ dryRun: false }), headers: M });
    expect((await r.json()).started).toBe(false);
    expect(runs).toEqual([]);
  });
  it("screenshot endpoint refuses path traversal", async () => {
    expect((await req("/api/screenshots/..%2F..%2Fjob-hunter.db")).status).toBeGreaterThanOrEqual(400);
    expect((await req("/api/screenshots/x.db")).status).toBe(400);
  });
  it("settings validation errors return 400 and gmailAddress cannot be set from the UI", async () => {
    const bad = await req("/api/settings", { method: "PUT", body: JSON.stringify({ scoreThreshold: 999 }), headers: M });
    expect(bad.status).toBe(400);
    const ok = await req("/api/settings", { method: "PUT", body: JSON.stringify({ scoreThreshold: 75, gmailAddress: "attacker@evil.example" }), headers: M });
    const s = await ok.json();
    expect(s.scoreThreshold).toBe(75);
    expect(s.gmailAddress).toBe("");
  });
  it("manual links accept only http(s)", async () => {
    expect((await req("/api/manual-links", { method: "POST", body: JSON.stringify({ url: "javascript:alert(1)" }), headers: M })).status).toBe(400);
    expect((await req("/api/manual-links", { method: "POST", body: JSON.stringify({ url: "https://www.linkedin.com/jobs/view/1" }), headers: M })).status).toBe(200);
  });
  it("serves security headers and the SPA", async () => {
    const r = await req("/");
    expect(r.headers.get("content-security-policy")).toMatch(/default-src 'self'/);
    expect(await r.text()).toMatch(/ui/);
  });
});

describe("dashboard API data", () => {
  it("lists jobs, hides duplicates, filters by score", async () => {
    const r = upsertJobs(db, [posting("1", "Acme Inc", "Senior Backend Engineer"), posting("2", "ACME", "Backend Developer"), posting("3", "Other", "Designer")], null);
    expect(r.inserted).toHaveLength(2);
    db.prepare("UPDATE jobs SET score = 90 WHERE source_id = '1'").run();
    const all = await (await req("/api/jobs")).json();
    expect(all.total).toBe(2);
    const hi = await (await req("/api/jobs?minScore=80")).json();
    expect(hi.items.map((j: { company: string }) => j.company)).toEqual(["Acme Inc"]);
  });
  it("ATS-bearing duplicate replaces the aggregator copy", () => {
    upsertJobs(db, [posting("1", "Acme", "Backend Engineer")], null);
    upsertJobs(db, [posting("2", "Acme", "Backend Engineer", "greenhouse", "greenhouse")], null);
    const rows = db.prepare("SELECT source, status FROM jobs ORDER BY id").all();
    expect(rows).toEqual([{ source: "remotive", status: "duplicate" }, { source: "greenhouse", status: "new" }]);
  });
  it("founder can mark a needs_founder application as submitted", async () => {
    const id = Number(db.prepare("INSERT INTO applications(company_norm, role_norm, method, status, needs_reason, created_at, updated_at) VALUES ('acme','engineer','ats','needs_founder','captcha',?,?)").run(now(), now()).lastInsertRowid);
    const bad = await req(`/api/applications/${id}/mark`, { method: "POST", body: JSON.stringify({ status: "hacked" }), headers: M });
    expect(bad.status).toBe(400);
    const r = await (await req(`/api/applications/${id}/mark`, { method: "POST", body: JSON.stringify({ status: "submitted" }), headers: M })).json();
    expect(r.status).toBe("submitted");
    const list = await (await req("/api/applications?status=needs_founder,submitted")).json();
    expect(list.total).toBe(1);
  });
  it("overview reports setup state", async () => {
    const o = await (await req("/api/overview")).json();
    expect(o.setup.cv).toBe(false);
    expect(o.dryRun).toBe(true);
    expect(o.halted.halted).toBe(false);
  });
});
