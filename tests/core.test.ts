import { describe, it, expect, beforeEach } from "vitest";
import { freshEnv } from "./helpers.js";
import { normCompany, normRole, dedupeKey, stripHtml } from "../src/core/normalize.js";
import { companyContactBlocked, canApplyMore, emailCapToday, isBlacklisted, isSuppressed } from "../src/core/guards.js";
import { DEFAULT_SETTINGS, emailCapForDay, saveSettings, loadSettings } from "../src/config/settings.js";
import { isHalted, setKill, assertNotHalted } from "../src/core/killswitch.js";
import { kvSet, now, type DB } from "../src/db/index.js";

let db: DB;
beforeEach(() => ({ db } = freshEnv()));

describe("normalize", () => {
  it("normalizes company names", () => {
    expect(normCompany("Stripe, Inc.")).toBe("stripe");
    expect(normCompany("GitLab B.V.")).toBe("gitlab");
    expect(normCompany("Zalando SE (Berlin)")).toBe("zalando se");
  });
  it("normalizes role across seniority / location noise", () => {
    expect(normRole("Senior Backend Engineer (Remote)")).toBe(normRole("Backend Developer - EMEA"));
    expect(dedupeKey("Acme Inc", "Sr. Frontend Engineer")).toBe(dedupeKey("ACME", "Frontend Engineer II"));
  });
  it("strips html", () => {
    expect(stripHtml("<p>Hello&nbsp;<b>world</b></p><script>x()</script>")).toBe("Hello world");
  });
});

describe("caps & dedupe", () => {
  it("blocks same company within cooldown and same role forever", () => {
    db.prepare("INSERT INTO applications(company_norm, role_norm, method, status, created_at, updated_at, submitted_at) VALUES (?,?,?,?,?,?,?)")
      .run(normCompany("Acme"), normRole("Backend Engineer"), "ats", "submitted", now(), now(), now());
    expect(companyContactBlocked(db, "ACME Inc.", "Senior Backend Engineer", 60)).toBe("already_applied_same_role");
    expect(companyContactBlocked(db, "Acme", "Data Scientist", 60)).toBe("company_cooldown");
    expect(companyContactBlocked(db, "Other Co", "Data Scientist", 60)).toBeNull();
  });
  it("old applications outside cooldown do not block other roles", () => {
    const old = new Date(Date.now() - 61 * 86400000).toISOString();
    db.prepare("INSERT INTO applications(company_norm, role_norm, method, status, created_at, updated_at) VALUES (?,?,?,?,?,?)")
      .run("acme", "backend engineer", "ats", "submitted", old, old);
    expect(companyContactBlocked(db, "Acme", "Data Scientist", 60)).toBeNull();
  });
  it("enforces daily application cap", () => {
    const s = { ...DEFAULT_SETTINGS, caps: { ...DEFAULT_SETTINGS.caps, applicationsPerDay: 2 } };
    expect(canApplyMore(db, s)).toBe(true);
    for (let i = 0; i < 2; i++)
      db.prepare("INSERT INTO applications(company_norm, role_norm, method, status, created_at, updated_at, submitted_at) VALUES (?,?,?,?,?,?,?)")
        .run("c" + i, "r", "ats", "submitted", now(), now(), now());
    expect(canApplyMore(db, s)).toBe(false);
  });
  it("dry-run applications do not consume the cap", () => {
    const s = { ...DEFAULT_SETTINGS, caps: { ...DEFAULT_SETTINGS.caps, applicationsPerDay: 1 } };
    db.prepare("INSERT INTO applications(company_norm, role_norm, method, status, dry_run, created_at, updated_at, submitted_at) VALUES (?,?,?,?,1,?,?,?)")
      .run("c", "r", "ats", "dry_run", now(), now(), now());
    expect(canApplyMore(db, s)).toBe(true);
  });
  it("email warm-up: 5 first day, +2/day, max 12", () => {
    const W = { ...DEFAULT_SETTINGS, caps: { ...DEFAULT_SETTINGS.caps, warmupStart: 5, warmupStep: 2, emailsPerDay: 12 } };
    expect(emailCapForDay(W, null)).toBe(5);
    expect(emailCapForDay(W, 1)).toBe(7);
    expect(emailCapForDay(W, 10)).toBe(12);
    kvSet(db, "first_email_sent_at", new Date(Date.now() - 2 * 86400000).toISOString());
    expect(emailCapToday(db, W)).toBe(9);
    // defaults (founder, high volume): 8 first day, +3/day, max 20; ATS applications have no warm-up
    expect(emailCapForDay(DEFAULT_SETTINGS, null)).toBe(8);
    expect(emailCapForDay(DEFAULT_SETTINGS, 10)).toBe(20);
    expect(DEFAULT_SETTINGS.caps.applicationsPerDay).toBe(80);
  });
  it("blacklist by company, keyword, country", () => {
    const s = { ...DEFAULT_SETTINGS, blacklist: { companies: ["Evil Corp"], keywords: ["crypto"], countries: ["Narnia"] } };
    const j = { company: "Evil Corp Ltd", title: "Dev", description: "", location: "" };
    expect(isBlacklisted(s, j)).toMatch(/company/);
    expect(isBlacklisted(s, { ...j, company: "Good", description: "Crypto exchange" })).toMatch(/keyword/);
    expect(isBlacklisted(s, { ...j, company: "Good", location: "Remote, Narnia" })).toMatch(/country/);
    expect(isBlacklisted(s, { ...j, company: "Good" })).toBeNull();
  });
  it("suppression by address and domain", () => {
    db.prepare("INSERT INTO suppression(value, reason, created_at) VALUES ('jobs@a.com','opt_out',?),('@b.com','bounced',?)").run(now(), now());
    expect(isSuppressed(db, "Jobs@A.com")).toBe(true);
    expect(isSuppressed(db, "hr@b.com")).toBe(true);
    expect(isSuppressed(db, "hr@c.com")).toBe(false);
  });
});

describe("kill switch & settings", () => {
  it("halts on KILL file and on pause", () => {
    expect(isHalted().halted).toBe(false);
    setKill(true);
    expect(isHalted().reason).toBe("kill_switch");
    expect(() => assertNotHalted()).toThrow();
    setKill(false);
    expect(isHalted().halted).toBe(false);
    saveSettings({ paused: true });
    expect(isHalted().reason).toBe("paused");
  });
  it("validates settings", () => {
    expect(() => saveSettings({ scoreThreshold: 500 } as never)).toThrow();
    expect(loadSettings().scoreThreshold).toBe(55);
    expect(loadSettings().dryRun).toBe(true);
  });
});
