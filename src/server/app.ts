import { listContacts } from "../outreach/contacts.js";
import { existsSync, readFileSync } from "node:fs";
import { join, basename, extname, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { Hono } from "hono";
import type { DB } from "../db/index.js";
import { now } from "../db/index.js";
import { paths } from "../config/paths.js";
import { loadSettings, saveSettings } from "../config/settings.js";
import { isHalted, setKill } from "../core/killswitch.js";
import { audit } from "../core/audit.js";
import { findActiveCv } from "../cv/extract.js";
import { computeFeedback } from "../cv/feedback.js";
import { findClaude } from "../llm/claudeCli.js";
import { usageView } from "../llm/usage.js";
import type { ApplicationRow, AuditRow, CvView, JobRow, ManualLink, OutreachRow, Overview, Paged, ReplyRow, RunSummary } from "./api-types.js";

export interface ServerDeps {
  db: DB;
  /** Starts a run in the background. Returns false with a reason if it can't. */
  startRun: (dryRun: boolean) => { started: boolean; reason?: string };
  startCvAnalysis: () => { started: boolean; reason?: string };
  isRunning: () => boolean;
  summaryToday: () => { text: string; html: string };
  hasGmail: () => boolean;
  hasTelegram: () => boolean;
  webDir?: string;
}

const ALLOWED_HOSTS = /^(127\.0\.0\.1|localhost)(:\d+)?$/;

function runRow(r: Record<string, unknown> | undefined): RunSummary | null {
  if (!r) return null;
  return {
    id: r.id as number,
    startedAt: r.started_at as string,
    finishedAt: (r.finished_at as string) ?? null,
    dryRun: !!r.dry_run,
    status: r.status as RunSummary["status"],
    stats: JSON.parse((r.stats_json as string) || "{}"),
    error: (r.error as string) ?? null,
  };
}

const int = (v: string | undefined, d: number, max = 1000) => Math.max(0, Math.min(max, Number.parseInt(v ?? "", 10) || d));

export function nextRunAt(): string {
  const s = loadSettings();
  const d = new Date();
  const n = new Date(d);
  n.setHours(s.scheduleHour, s.scheduleMinute, 0, 0);
  if (n <= d) n.setDate(n.getDate() + 1);
  return n.toISOString();
}

export function createApp(deps: ServerDeps): Hono {
  const { db } = deps;
  const app = new Hono();

  // DNS-rebinding + CSRF protection: only localhost Host headers; mutations need custom header + same-origin.
  app.use("*", async (c, next) => {
    const host = c.req.header("host") ?? "";
    if (!ALLOWED_HOSTS.test(host)) return c.text("forbidden host", 403);
    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      if (c.req.header("x-job-hunter") !== "1") return c.json({ error: "missing X-Job-Hunter header" }, 403);
      const origin = c.req.header("origin");
      if (origin && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) return c.json({ error: "bad origin" }, 403);
    }
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header("X-Frame-Options", "DENY");
    c.header("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'");
  });

  app.get("/api/overview", (c) => {
    const s = loadSettings();
    const start = new Date(); start.setHours(0, 0, 0, 0);
    const t0 = start.toISOString();
    const one = (sql: string, ...a: unknown[]) => (db.prepare(sql).get(...a) as { n: number }).n;
    const apps = one("SELECT COUNT(*) n FROM applications WHERE dry_run = 0 AND status IN ('submitted','replied','interview','rejected','offer')");
    const emails = one("SELECT COUNT(*) n FROM outreach WHERE dry_run = 0 AND kind = 'initial' AND status IN ('sent','replied','bounced')");
    const replies = one("SELECT COUNT(*) n FROM emails WHERE classification IN ('interview','rejection','question','other') AND (application_id IS NOT NULL OR outreach_id IS NOT NULL)");
    let claude = false;
    try { claude = existsSync(findClaude()) || !!execFileSync("which", ["claude"]).toString().trim(); } catch { claude = false; }
    const o: Overview = {
      halted: isHalted(),
      dryRun: s.dryRun,
      paused: s.paused,
      setup: { cv: !!findActiveCv(), facts: existsSync(paths.facts), gmail: deps.hasGmail(), telegram: deps.hasTelegram(), claude },
      lastRun: runRow(db.prepare("SELECT * FROM runs ORDER BY id DESC LIMIT 1").get() as Record<string, unknown> | undefined),
      runningNow: deps.isRunning(),
      today: {
        found: one("SELECT COUNT(*) n FROM jobs WHERE first_seen_at >= ?", t0),
        applied: one("SELECT COUNT(*) n FROM applications WHERE status = 'submitted' AND dry_run = 0 AND submitted_at >= ?", t0),
        needsFounder: one("SELECT COUNT(*) n FROM applications WHERE status = 'needs_founder'"),
        emailsSent: one("SELECT COUNT(*) n FROM outreach WHERE dry_run = 0 AND status IN ('sent','replied','bounced') AND sent_at >= ?", t0),
        replies: one("SELECT COUNT(*) n FROM emails WHERE received_at >= ? AND classification IN ('interview','rejection','question','other') AND (application_id IS NOT NULL OR outreach_id IS NOT NULL)", t0),
        interviews: one("SELECT COUNT(*) n FROM emails WHERE received_at >= ? AND classification = 'interview'", t0),
      },
      totals: {
        jobs: one("SELECT COUNT(*) n FROM jobs"),
        applications: apps,
        emails,
        replies,
        interviews: one("SELECT COUNT(*) n FROM emails WHERE classification = 'interview'"),
        replyRate: apps + emails ? Math.round((replies / (apps + emails)) * 1000) / 10 : 0,
      },
      nextRunAt: nextRunAt(),
    };
    return c.json(o);
  });

  app.get("/api/runs", (c) => {
    const rows = db.prepare("SELECT * FROM runs ORDER BY id DESC LIMIT ?").all(int(c.req.query("limit"), 20, 200)) as Record<string, unknown>[];
    return c.json(rows.map(runRow));
  });

  app.get("/api/jobs", (c) => {
    const where: string[] = [];
    const args: unknown[] = [];
    const q = c.req.query("q");
    if (q) { where.push("(title LIKE ? OR company LIKE ? OR location LIKE ?)"); args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
    const status = c.req.query("status");
    if (status) { where.push("status = ?"); args.push(status); } else where.push("status != 'duplicate'");
    const source = c.req.query("source");
    if (source) { where.push("source = ?"); args.push(source); }
    const min = c.req.query("minScore");
    if (min) { where.push("score >= ?"); args.push(int(min, 0, 100)); }
    const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const total = (db.prepare(`SELECT COUNT(*) n FROM jobs ${w}`).get(...args) as { n: number }).n;
    const rows = db.prepare(`SELECT * FROM jobs ${w} ORDER BY COALESCE(score,-1) DESC, id DESC LIMIT ? OFFSET ?`).all(...args, int(c.req.query("limit"), 50, 500), int(c.req.query("offset"), 0, 1e9)) as Record<string, any>[];
    const items: JobRow[] = rows.map((r) => ({
      id: r.id, title: r.title, company: r.company, location: r.location, remote: r.remote === null ? null : !!r.remote, relocation: r.relocation === null ? null : !!r.relocation,
      source: r.source, url: r.url, applyUrl: r.apply_url, ats: r.ats, score: r.score, scoreReasons: JSON.parse(r.score_reasons_json || "[]"), status: r.status,
      salary: r.salary_min || r.salary_max ? `${r.salary_min ?? "?"}–${r.salary_max ?? "?"} ${r.salary_currency ?? ""}`.trim() : null, firstSeenAt: r.first_seen_at,
    }));
    return c.json({ items, total } satisfies Paged<JobRow>);
  });

  const appRow = (r: Record<string, any>): ApplicationRow => ({
    id: r.id, jobId: r.job_id, title: r.title ?? r.role_norm, company: r.company ?? r.company_norm, location: r.location ?? "", method: r.method, status: r.status, dryRun: !!r.dry_run,
    needsReason: r.needs_reason ?? r.error ?? (r.status === "unconfirmed" ? "submitted but no confirmation seen: check your email / the screenshot" : null), url: r.url ?? null, applyUrl: r.apply_url ?? null, score: r.score ?? null, coverLetter: r.cover_letter, screenshots: JSON.parse(r.screenshots_json || "[]"),
    createdAt: r.created_at, submittedAt: r.submitted_at, outcome: r.outcome,
  });
  const APP_SQL = "SELECT a.*, j.title, j.company, j.location, j.url, j.apply_url, j.score FROM applications a LEFT JOIN jobs j ON j.id = a.job_id";

  app.get("/api/applications", (c) => {
    const st = (c.req.query("status") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    if (st.includes("needs_founder") && !st.includes("unconfirmed")) st.push("unconfirmed"); // clicked submit, no confirmation seen
    const w = st.length ? `WHERE a.status IN (${st.map(() => "?").join(",")})` : "";
    const total = (db.prepare(`SELECT COUNT(*) n FROM applications a ${w}`).get(...st) as { n: number }).n;
    const rows = db.prepare(`${APP_SQL} ${w} ORDER BY a.id DESC LIMIT ? OFFSET ?`).all(...st, int(c.req.query("limit"), 100, 500), int(c.req.query("offset"), 0, 1e9)) as Record<string, any>[];
    return c.json({ items: rows.map(appRow), total } satisfies Paged<ApplicationRow>);
  });

  app.post("/api/applications/:id/mark", async (c) => {
    const id = int(c.req.param("id"), 0, 1e12);
    const body = (await c.req.json().catch(() => ({}))) as { status?: string };
    const allowed = ["submitted", "skipped", "interview", "rejected", "offer"];
    if (!body.status || !allowed.includes(body.status)) return c.json({ error: "invalid status" }, 400);
    const t = now();
    const outcome = ["interview", "rejected", "offer"].includes(body.status) ? (body.status === "rejected" ? "rejection" : body.status) : null;
    db.prepare("UPDATE applications SET status = ?, outcome = COALESCE(?, outcome), outcome_at = CASE WHEN ? IS NOT NULL THEN ? ELSE outcome_at END, submitted_at = CASE WHEN ? = 'submitted' THEN COALESCE(submitted_at, ?) ELSE submitted_at END, dry_run = CASE WHEN ? = 'submitted' THEN 0 ELSE dry_run END, updated_at = ? WHERE id = ?")
      .run(body.status, outcome, outcome, t, body.status, t, body.status, t, id);
    const job = db.prepare("SELECT job_id FROM applications WHERE id = ?").get(id) as { job_id: number } | undefined;
    if (job?.job_id && body.status === "submitted") db.prepare("UPDATE jobs SET status = 'applied' WHERE id = ?").run(job.job_id);
    if (job?.job_id && body.status === "skipped") db.prepare("UPDATE jobs SET status = 'skipped' WHERE id = ?").run(job.job_id);
    audit(db, "founder.mark", { target: String(id), detail: { status: body.status } });
    const r = db.prepare(`${APP_SQL} WHERE a.id = ?`).get(id) as Record<string, any> | undefined;
    return r ? c.json(appRow(r)) : c.json({ error: "not found" }, 404);
  });

  app.get("/api/outreach", (c) => {
    const total = (db.prepare("SELECT COUNT(*) n FROM outreach").get() as { n: number }).n;
    const rows = db.prepare("SELECT o.*, COALESCE(j.company, o.company_norm) company FROM outreach o LEFT JOIN jobs j ON j.id = o.job_id ORDER BY o.id DESC LIMIT ? OFFSET ?").all(int(c.req.query("limit"), 100, 500), int(c.req.query("offset"), 0, 1e9)) as Record<string, any>[];
    const items: OutreachRow[] = rows.map((r) => ({ id: r.id, company: r.company, toEmail: r.to_email, emailSourceUrl: r.email_source_url, subject: r.subject, body: r.body, kind: r.kind, status: r.status, dryRun: !!r.dry_run, sentAt: r.sent_at, createdAt: r.created_at }));
    return c.json({ items, total } satisfies Paged<OutreachRow>);
  });

  /** Recruiter / HR contacts collected per company (job posts, ATS pages, careers pages, replies). Read-only. */
  app.get("/api/contacts", (c) => {
    return c.json(listContacts(db, { limit: int(c.req.query("limit"), 200, 1000), offset: int(c.req.query("offset"), 0, 1e9) }));
  });

  app.get("/api/replies", (c) => {
    const total = (db.prepare("SELECT COUNT(*) n FROM emails").get() as { n: number }).n;
    const rows = db.prepare("SELECT * FROM emails ORDER BY received_at DESC LIMIT ? OFFSET ?").all(int(c.req.query("limit"), 100, 500), int(c.req.query("offset"), 0, 1e9)) as Record<string, any>[];
    const items: ReplyRow[] = rows.map((r) => ({ id: r.id, fromAddr: r.from_addr, subject: r.subject, receivedAt: r.received_at, classification: r.classification, summary: r.summary, company: r.company_norm, applicationId: r.application_id, outreachId: r.outreach_id }));
    return c.json({ items, total } satisfies Paged<ReplyRow>);
  });

  app.get("/api/cv", (c) => {
    const versions = (db.prepare("SELECT id, filename, created_at, active FROM cv_versions ORDER BY id DESC").all() as Record<string, any>[]).map((v) => ({ id: v.id, filename: v.filename, createdAt: v.created_at, active: !!v.active }));
    const active = db.prepare("SELECT id, profile_json FROM cv_versions WHERE active = 1 ORDER BY id DESC LIMIT 1").get() as { id: number; profile_json: string | null } | undefined;
    const rep = db.prepare("SELECT report_json FROM cv_reports ORDER BY id DESC LIMIT 1").get() as { report_json: string } | undefined;
    const fb = computeFeedback(db);
    const view: CvView = {
      versions,
      profile: active?.profile_json ? JSON.parse(active.profile_json) : null,
      report: rep ? JSON.parse(rep.report_json) : null,
      feedback: { byCvVersion: fb.byCvVersion, byRole: fb.byRole.slice(0, 20), bySource: fb.bySource, byCountry: fb.byCountry.slice(0, 20), byKeyword: fb.byKeyword.slice(0, 20) },
    };
    return c.json(view);
  });

  app.post("/api/cv/analyze", (c) => c.json(deps.startCvAnalysis()));

  app.get("/api/settings", (c) => c.json(loadSettings()));
  app.put("/api/settings", async (c) => {
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object") return c.json({ error: "invalid body" }, 400);
    delete body.gmailAddress; // only via npm run setup:gmail
    try {
      const s = saveSettings(body);
      audit(db, "settings.update", { detail: { keys: Object.keys(body) } });
      return c.json(s);
    } catch (e) {
      return c.json({ error: (e as Error).message.slice(0, 1000) }, 400);
    }
  });

  app.post("/api/kill", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { on?: boolean };
    setKill(!!body.on);
    audit(db, body.on ? "kill.on" : "kill.off", {});
    return c.json(isHalted());
  });

  app.post("/api/run", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { dryRun?: boolean };
    if (isHalted().halted) return c.json({ started: false, reason: isHalted().reason });
    return c.json(deps.startRun(body.dryRun !== false));
  });

  app.get("/api/audit", (c) => {
    const rows = db.prepare("SELECT * FROM audit ORDER BY id DESC LIMIT ?").all(int(c.req.query("limit"), 200, 2000)) as Record<string, any>[];
    return c.json(rows.map((r): AuditRow => ({ id: r.id, ts: r.ts, action: r.action, target: r.target, dryRun: !!r.dry_run, detail: JSON.parse(r.detail_json || "{}") })));
  });

  app.get("/api/summary/today", (c) => c.json(deps.summaryToday()));
  app.get("/api/llm-usage", (c) => c.json(usageView(db, loadSettings().llmDailyTokenBudget, 14)));

  app.get("/api/manual-links", (c) => {
    const rows = db.prepare("SELECT * FROM manual_links ORDER BY id DESC").all() as Record<string, any>[];
    return c.json(rows.map((r): ManualLink => ({ id: r.id, url: r.url, note: r.note, createdAt: r.created_at })));
  });
  app.post("/api/manual-links", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { url?: string; note?: string };
    let u: URL;
    try { u = new URL(String(body.url ?? "")); } catch { return c.json({ error: "invalid url" }, 400); }
    if (!/^https?:$/.test(u.protocol)) return c.json({ error: "only http(s) urls" }, 400);
    const r = db.prepare("INSERT INTO manual_links(url, note, created_at) VALUES (?,?,?) ON CONFLICT(url) DO UPDATE SET note = excluded.note RETURNING *").get(u.toString(), String(body.note ?? "").slice(0, 500) || null, now()) as Record<string, any>;
    return c.json({ id: r.id, url: r.url, note: r.note, createdAt: r.created_at } satisfies ManualLink);
  });

  app.get("/api/screenshots/:name", (c) => {
    const name = basename(c.req.param("name"));
    if (!/^[\w.-]+\.png$/.test(name)) return c.text("bad name", 400);
    const p = join(paths.screenshots, name);
    if (!resolve(p).startsWith(resolve(paths.screenshots)) || !existsSync(p)) return c.text("not found", 404);
    return c.body(readFileSync(p), 200, { "Content-Type": "image/png", "Cache-Control": "private, max-age=3600" });
  });

  // static UI
  const webDir = deps.webDir ?? defaultWebDir();
  const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json", ".woff2": "font/woff2" };
  app.get("*", (c) => {
    const rel = decodeURIComponent(new URL(c.req.url).pathname).replace(/^\/+/, "") || "index.html";
    let p = resolve(webDir, rel);
    if (!p.startsWith(resolve(webDir)) || !existsSync(p) || extname(p) === "") p = join(webDir, "index.html");
    if (!existsSync(p)) return c.text("Dashboard not built. Run: npm run build", 503);
    return c.body(readFileSync(p), 200, { "Content-Type": TYPES[extname(p)] ?? "application/octet-stream" });
  });

  return app;
}

export function defaultWebDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  // src/server -> ../../web/dist (tsx) ; dist/src/server -> ../../../web/dist (built)
  for (const c of [join(here, "../../web/dist"), join(here, "../../../web/dist")]) if (existsSync(join(c, "index.html"))) return c;
  return join(here, "../../web/dist");
}
