import type { DB } from "../db/index.js";
import { audit } from "../core/audit.js";
import { log } from "../core/log.js";
import type { CvReport } from "../types.js";
import { loadSettings } from "../config/settings.js";
import { usageLineAz } from "../llm/usage.js";
import { notify } from "./macos.js";
import { escapeHtml, sendTelegram } from "./telegram.js";

export interface DailySummary { html: string; text: string }

const SEV: Record<string, number> = { high: 0, medium: 1, low: 2 };
const SEV_AZ: Record<string, string> = { high: "yüksək", medium: "orta", low: "aşağı" };
const CLS_AZ: Record<string, string> = { interview: "müsahibə", rejection: "rədd", question: "sual", auto_ack: "avto-təsdiq", other: "digər", bounce: "geri qayıdan" };

function dayRange(date?: string): { date: string; from: string; to: string } {
  const d = date ? new Date(`${date}T00:00:00`) : new Date();
  if (Number.isNaN(d.getTime())) throw new Error("invalid date");
  d.setHours(0, 0, 0, 0);
  const next = new Date(d);
  next.setDate(next.getDate() + 1);
  const ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return { date: ymd, from: d.toISOString(), to: next.toISOString() };
}

const safeUrl = (u: string | null | undefined) => (u && /^https?:\/\//i.test(u) ? u : null);
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

type Line = { text: string; html: string };
const plain = (s: string): Line => ({ text: s, html: escapeHtml(s) });

export function buildDailySummary(db: DB, opts: { date?: string; kind: "run" | "evening" }): DailySummary {
  const { date, from, to } = dayRange(opts.date);
  const lines: Line[] = [];
  const add = (text: string, html?: string) => lines.push({ text, html: html ?? escapeHtml(text) });
  const head = (title: string) => { add(""); lines.push({ text: title, html: `<b>${escapeHtml(title)}</b>` }); };

  const dryRuns = (db.prepare("SELECT COUNT(*) n FROM runs WHERE started_at >= ? AND started_at < ? AND dry_run = 1").get(from, to) as { n: number }).n;
  const realRuns = (db.prepare("SELECT COUNT(*) n FROM runs WHERE started_at >= ? AND started_at < ? AND dry_run = 0").get(from, to) as { n: number }).n;
  const dry = dryRuns > 0 && realRuns === 0;

  lines.push({
    text: `Job Hunter, ${opts.kind === "evening" ? "axşam icmalı" : "gündəlik icmal"}, ${date}${dry ? " (SINAQ REJİMİ, heç nə göndərilməyib)" : ""}`,
    html: `<b>Job Hunter, ${opts.kind === "evening" ? "axşam icmalı" : "gündəlik icmal"}, ${escapeHtml(date)}</b>${dry ? "\n<i>SINAQ REJİMİ: heç nə göndərilməyib</i>" : ""}`,
  });

  // Jobs found
  const bySource = db.prepare("SELECT source, COUNT(*) n FROM jobs WHERE first_seen_at >= ? AND first_seen_at < ? GROUP BY source ORDER BY n DESC").all(from, to) as { source: string; n: number }[];
  const jobsTotal = bySource.reduce((a, b) => a + b.n, 0);
  head(`Tapılan vakansiyalar: ${jobsTotal}`);
  if (bySource.length) add(bySource.map((r) => `${r.source} ${r.n}`).join(", "));

  // Applications
  const apps = db.prepare(
    `SELECT a.dry_run, a.status, j.title, j.company, j.location, j.score, j.url
     FROM applications a LEFT JOIN jobs j ON j.id = a.job_id
     WHERE a.method = 'ats' AND ((a.dry_run = 0 AND a.submitted_at >= ? AND a.submitted_at < ?) OR (a.dry_run = 1 AND a.created_at >= ? AND a.created_at < ?))
     ORDER BY j.score DESC LIMIT 30`,
  ).all(from, to, from, to) as { dry_run: number; status: string; title: string | null; company: string | null; location: string | null; score: number | null; url: string | null }[];
  const real = apps.filter((a) => !a.dry_run);
  const sim = apps.filter((a) => a.dry_run);
  head(`Göndərilən müraciətlər: ${real.length}`);
  for (const a of real) {
    const url = safeUrl(a.url);
    const t = `${a.company ?? "?"} — ${a.title ?? "?"} — ${a.location || "?"} — ${a.score ?? "?"}${url ? ` — ${url}` : ""}`;
    lines.push({
      text: "• " + t,
      html: `• ${escapeHtml(a.company ?? "?")} — ${escapeHtml(a.title ?? "?")} — ${escapeHtml(a.location || "?")} — ${escapeHtml(String(a.score ?? "?"))}${url ? ` — <a href="${escapeHtml(url)}">link</a>` : ""}`,
    });
  }
  if (sim.length) add(`Sınaq (dry-run) müraciətlər: ${sim.length} (real göndərilməyib)`);

  // Cold emails (domain only)
  const mails = db.prepare(
    `SELECT o.company_norm, o.to_email, o.kind, o.dry_run, COALESCE(c.name, o.company_norm) name
     FROM outreach o LEFT JOIN companies c ON c.name_norm = o.company_norm
     WHERE o.created_at >= ? AND o.created_at < ? AND o.status IN ('sent','replied','bounced','dry_run') ORDER BY o.id LIMIT 30`,
  ).all(from, to) as { name: string; to_email: string; kind: string; dry_run: number }[];
  const sentMails = mails.filter((m) => !m.dry_run);
  head(`Soyuq e-poçtlar: ${sentMails.length}`);
  for (const m of sentMails) add(`• ${m.name} (@${m.to_email.split("@")[1] ?? "?"})${m.kind === "followup" ? " — təkrar xatırlatma" : ""}`);
  const simMails = mails.length - sentMails.length;
  if (simMails) add(`Sınaq e-poçtlar (göndərilməyib): ${simMails}`);

  // Replies
  const replies = db.prepare(
    `SELECT e.classification cls, e.summary, COALESCE(c.name, e.company_norm, e.from_domain) name
     FROM emails e LEFT JOIN companies c ON c.name_norm = e.company_norm
     WHERE e.received_at >= ? AND e.received_at < ? AND e.classification IN ('interview','rejection','question') ORDER BY e.received_at LIMIT 30`,
  ).all(from, to) as { cls: string; summary: string | null; name: string }[];
  head(`Alınan cavablar: ${replies.length}`);
  for (const r of replies) add(`• ${r.name}: ${CLS_AZ[r.cls] ?? r.cls}${r.summary ? ` — ${clip(r.summary, 160)}` : ""}`);

  // Needs founder
  const needs = db.prepare(
    `SELECT a.needs_reason, j.company, j.title, COALESCE(j.apply_url, j.url) url
     FROM applications a LEFT JOIN jobs j ON j.id = a.job_id WHERE a.status = 'needs_founder' ORDER BY a.updated_at DESC LIMIT 10`,
  ).all() as { needs_reason: string | null; company: string | null; title: string | null; url: string | null }[];
  head(`Sənin diqqətini gözləyənlər: ${needs.length}`);
  for (const n of needs) {
    const url = safeUrl(n.url);
    lines.push({
      text: `• ${n.company ?? "?"} — ${n.title ?? "?"}: ${n.needs_reason ?? "?"}${url ? ` — ${url}` : ""}`,
      html: `• ${escapeHtml(n.company ?? "?")} — ${escapeHtml(n.title ?? "?")}: ${escapeHtml(n.needs_reason ?? "?")}${url ? ` — <a href="${escapeHtml(url)}">link</a>` : ""}`,
    });
  }

  // CV issues
  const rep = db.prepare("SELECT report_json FROM cv_reports ORDER BY id DESC LIMIT 1").get() as { report_json: string } | undefined;
  if (rep) {
    try {
      const r = JSON.parse(rep.report_json) as CvReport;
      const issues = [...(r.issues ?? [])].sort((a, b) => (SEV[a.severity] ?? 3) - (SEV[b.severity] ?? 3)).slice(0, 3);
      head("CV problemləri (ən vacib 3)");
      for (const i of issues) add(`• [${SEV_AZ[i.severity] ?? i.severity}] ${clip(i.message, 160)} → ${clip(i.suggestion, 160)}`);
      if (!issues.length) add("Ciddi problem tapılmadı.");
      if (r.feedbackInsights?.[0]) add(`Təkmilləşdirmə təklifi: ${clip(r.feedbackInsights[0], 240)}`);
    } catch { /* corrupt report: skip */ }
  }

  // Totals
  const appsAll = (db.prepare("SELECT COUNT(*) n FROM applications WHERE dry_run = 0 AND status IN ('submitted','replied','interview','rejected','offer')").get() as { n: number }).n;
  const mailsAll = (db.prepare("SELECT COUNT(*) n FROM outreach WHERE dry_run = 0 AND kind = 'initial' AND status IN ('sent','replied','bounced')").get() as { n: number }).n;
  const appReplied = (db.prepare("SELECT COUNT(*) n FROM applications WHERE dry_run = 0 AND outcome IN ('interview','rejection','question','offer')").get() as { n: number }).n;
  const mailReplied = (db.prepare("SELECT COUNT(*) n FROM outreach WHERE dry_run = 0 AND kind = 'initial' AND status = 'replied'").get() as { n: number }).n;
  const interviews = (db.prepare("SELECT COUNT(*) n FROM applications WHERE status IN ('interview','offer') OR outcome = 'interview'").get() as { n: number }).n;
  const contacts = appsAll + mailsAll;
  const rate = contacts ? Math.round(((appReplied + mailReplied) / contacts) * 100) : 0;
  head("Ümumi say");
  add(`Müraciətlər: ${appsAll} • E-poçtlar: ${mailsAll} • Cavab nisbəti: ${rate}% • Müsahibələr: ${interviews}`);

  try { add(usageLineAz(db, loadSettings().llmDailyTokenBudget)); } catch { /* usage table missing: skip */ }

  return { html: lines.map((l) => l.html).join("\n").replace(/\n{3,}/g, "\n\n"), text: lines.map((l) => l.text).join("\n").replace(/\n{3,}/g, "\n\n") };
}

export interface InstantAlert { company: string; cls: string; subject: string; summary: string }
export interface AlertDeps {
  sendTelegram?: (html: string) => Promise<number>;
  notify?: (title: string, text: string) => void;
}

/** Immediate push for interview invitations / recruiter questions. Never throws. */
export async function instantAlert(db: DB, alert: InstantAlert, deps: AlertDeps = {}): Promise<{ telegram: boolean }> {
  const label = CLS_AZ[alert.cls] ?? alert.cls;
  const icon = alert.cls === "interview" ? "Müsahibə dəvəti" : "Recruiter sualı";
  const html = `<b>${escapeHtml(icon)}</b>: ${escapeHtml(alert.company)}\n${escapeHtml(clip(alert.subject, 200))}\n${escapeHtml(clip(alert.summary, 300))}`;
  let telegram = false;
  try {
    telegram = ((await (deps.sendTelegram ?? ((h) => sendTelegram(h)))(html)) ?? 0) > 0;
  } catch (e) {
    log.warn(`instant alert telegram failed: ${(e as Error).message}`);
  }
  (deps.notify ?? notify)(`Job Hunter: ${label}`, `${alert.company}: ${clip(alert.summary, 150)}`);
  try { audit(db, "notify.instant_alert", { target: alert.company, detail: { cls: alert.cls, telegram } }); } catch { /* best effort */ }
  return { telegram };
}
