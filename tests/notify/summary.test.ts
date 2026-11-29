import { describe, it, expect, beforeEach } from "vitest";
import { freshEnv } from "../helpers.js";
import { now, type DB } from "../../src/db/index.js";
import { localDay } from "../../src/llm/usage.js";
import { buildDailySummary, instantAlert } from "../../src/notify/summary.js";

let db: DB;
beforeEach(() => ({ db } = freshEnv()));
const ts = now();

function seed(dry = false) {
  const run = Number(db.prepare("INSERT INTO runs(started_at, dry_run, status) VALUES (?,?,'ok')").run(ts, dry ? 1 : 0).lastInsertRowid);
  const job = (key: string, company: string, source: string, score: number) =>
    Number(db.prepare("INSERT INTO jobs(key, dedupe_key, source, source_id, title, company, company_norm, role_norm, location, url, first_seen_at, last_seen_at, score) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(key, key, source, key, "Backend <Engineer>", company, company.toLowerCase(), "backend engineer", "Berlin, Germany", `https://jobs.example/${key}`, ts, ts, score).lastInsertRowid);
  const j1 = job("remotive:1", "Acme", "remotive", 88);
  job("greenhouse:2", "Globex", "greenhouse", 75);
  job("greenhouse:3", "Initech", "greenhouse", 70);
  db.prepare("INSERT INTO applications(job_id, company_norm, role_norm, method, status, dry_run, run_id, created_at, submitted_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)").run(j1, "acme", "backend engineer", "ats", dry ? "dry_run" : "submitted", dry ? 1 : 0, run, ts, dry ? null : ts, ts);
  const j2 = Number((db.prepare("SELECT id FROM jobs WHERE key='greenhouse:2'").get() as any).id);
  db.prepare("INSERT INTO applications(job_id, company_norm, role_norm, method, status, needs_reason, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)").run(j2, "globex", "backend engineer", "ats", "needs_founder", "CAPTCHA <blocked>", ts, ts);
  db.prepare("INSERT INTO companies(name, name_norm, domain, created_at) VALUES ('Acme Inc','acme','acme.example',?)").run(ts);
  db.prepare("INSERT INTO outreach(company_norm, to_email, email_source_url, subject, body, kind, status, dry_run, sent_at, created_at) VALUES ('acme','careers@acme.example','https://acme.example','s','b','initial',?,?,?,?)").run(dry ? "dry_run" : "sent", dry ? 1 : 0, dry ? null : ts, ts);
  db.prepare("INSERT INTO emails(message_id, from_addr, from_domain, subject, received_at, snippet, classification, summary, company_norm, created_at) VALUES ('<1>','j@acme.example','acme.example','Re','" + ts + "','', 'interview','Müsahibə dəvəti <test>','acme',?)").run(ts);
  db.prepare("INSERT INTO cv_versions(sha256, filename, text, created_at) VALUES ('h','cv.pdf','t',?)").run(ts);
  db.prepare("INSERT INTO cv_reports(cv_version_id, report_json, created_at) VALUES (1, ?, ?)").run(JSON.stringify({
    cvVersionId: 1, score: 60, generatedAt: ts, missingKeywords: [], feedbackInsights: ["Layihə nəticələrini rəqəmlərlə yaz"],
    issues: [
      { severity: "low", category: "other", message: "low issue", suggestion: "s" },
      { severity: "high", category: "metrics", message: "No metrics", suggestion: "Add numbers" },
      { severity: "medium", category: "keywords", message: "Missing keywords", suggestion: "Add them" },
      { severity: "high", category: "ats_parse", message: "Tables break parsing", suggestion: "Use plain text" },
    ],
  }), ts);
}

describe("buildDailySummary", () => {
  it("contains all sections in Azerbaijani with domain-only email display", () => {
    seed();
    const s = buildDailySummary(db, { kind: "run" });
    for (const t of [s.text, s.html]) {
      expect(t).toContain("Tapılan vakansiyalar: 3");
      expect(t).toContain("greenhouse 2");
      expect(t).toContain("Göndərilən müraciətlər: 1");
      expect(t).toContain("Soyuq e-poçtlar: 1");
      expect(t).toContain("@acme.example");
      expect(t).toContain("Alınan cavablar: 1");
      expect(t).toContain("Ümumi say");
      expect(t).not.toContain("careers@acme.example"); // never the full address
      expect(t).not.toContain("SINAQ REJİMİ");
    }
    expect(s.text).toContain("Acme — Backend <Engineer> — Berlin, Germany — 88 — https://jobs.example/remotive:1");
    expect(s.text).toContain("Globex — Backend <Engineer>: CAPTCHA <blocked>");
    expect(s.text).toMatch(/Cavab nisbəti: \d+%/);
  });
  it("escapes HTML in the Telegram version (job titles, reasons, reply summaries)", () => {
    seed();
    const { html } = buildDailySummary(db, { kind: "run" });
    expect(html).toContain("Backend &lt;Engineer&gt;");
    expect(html).toContain("CAPTCHA &lt;blocked&gt;");
    expect(html).toContain("Müsahibə dəvəti &lt;test&gt;");
    expect(html).not.toMatch(/<(?!\/?(b|i|a)\b)[^>]+>/);
  });
  it("shows CV issues top 3 sorted by severity plus one suggestion", () => {
    seed();
    const { text } = buildDailySummary(db, { kind: "evening" });
    const i = text.split("\n").filter((l) => l.startsWith("• [")).filter((l) => /No metrics|Tables|Missing keywords|low issue/.test(l));
    expect(i).toHaveLength(3);
    expect(i[0]).toContain("[yüksək]");
    expect(i[1]).toContain("[yüksək]");
    expect(i[2]).toContain("[orta]");
    expect(text).not.toContain("low issue");
    expect(text).toContain("Təkmilləşdirmə təklifi: Layihə nəticələrini rəqəmlərlə yaz");
    expect(text).toContain("axşam icmalı");
  });
  it("marks dry runs and does not count simulated work as sent", () => {
    seed(true);
    const s = buildDailySummary(db, { kind: "run" });
    expect(s.text).toContain("SINAQ REJİMİ");
    expect(s.text).toContain("Göndərilən müraciətlər: 0");
    expect(s.text).toContain("Soyuq e-poçtlar: 0");
    expect(s.text).toContain("Sınaq e-poçtlar (göndərilməyib): 1");
  });
  it("includes the AI token usage line", () => {
    db.prepare("INSERT INTO llm_usage(ts, day, stage, model, input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens, estimated, ok) VALUES (?,?,?,?,?,?,?,?,?,?)").run(ts, localDay(), "reply", "haiku", 2000, 500, 0, 0, 0, 1);
    const s = buildDailySummary(db, { kind: "run" });
    expect(s.text).toContain("AI token: 3k / 400k (1 çağırış: reply 3k)");
    expect(s.html).toContain("AI token: 3k / 400k");
  });
  it("works on an empty database and rejects a bad date", () => {
    expect(buildDailySummary(db, { kind: "run" }).text).toContain("Tapılan vakansiyalar: 0");
    expect(() => buildDailySummary(db, { kind: "run", date: "nope" })).toThrow();
  });
  it("date filter excludes other days", () => {
    seed();
    expect(buildDailySummary(db, { kind: "run", date: "2001-01-01" }).text).toContain("Tapılan vakansiyalar: 0");
  });
});

describe("instantAlert", () => {
  it("pushes to Telegram (escaped) and macOS, audits, and never throws", async () => {
    const tg: string[] = [];
    const mac: string[][] = [];
    const r = await instantAlert(db, { company: "Acme <Inc>", cls: "interview", subject: "Interview & next steps", summary: "Dəvət" }, { sendTelegram: async (h) => { tg.push(h); return 1; }, notify: (t, x) => mac.push([t, x]) });
    expect(r.telegram).toBe(true);
    expect(tg[0]).toContain("Acme &lt;Inc&gt;");
    expect(tg[0]).toContain("Interview &amp; next steps");
    expect(mac[0][0]).toContain("müsahibə");
    expect((db.prepare("SELECT COUNT(*) n FROM audit WHERE action='notify.instant_alert'").get() as any).n).toBe(1);
    const r2 = await instantAlert(db, { company: "X", cls: "question", subject: "s", summary: "m" }, { sendTelegram: async () => { throw new Error("down"); }, notify: () => {} });
    expect(r2.telegram).toBe(false);
  });
});
