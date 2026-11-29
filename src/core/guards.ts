import type { DB } from "../db/index.js";
import type { Settings } from "../types.js";
import { normCompany, normRole } from "./normalize.js";
import { emailCapForDay } from "../config/settings.js";
import { kvGet } from "../db/index.js";

const DAY = 86_400_000;

function startOfToday(): string {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

/** Real (non-dry) ATS applications submitted today. */
export function applicationsToday(db: DB): number {
  return (db.prepare("SELECT COUNT(*) n FROM applications WHERE status IN ('submitted','unconfirmed') AND dry_run = 0 AND submitted_at >= ?").get(startOfToday()) as { n: number }).n;
}

export function emailsToday(db: DB): number {
  return (db.prepare("SELECT COUNT(*) n FROM outreach WHERE status IN ('sent','replied','bounced') AND dry_run = 0 AND sent_at >= ?").get(startOfToday()) as { n: number }).n;
}

export function canApplyMore(db: DB, s: Settings, extraPlanned = 0): boolean {
  return applicationsToday(db) + extraPlanned < s.caps.applicationsPerDay;
}

/** Warm-up aware cap for today. */
export function emailCapToday(db: DB, s: Settings): number {
  const first = kvGet(db, "first_email_sent_at");
  const days = first ? Math.floor((Date.now() - Date.parse(first)) / DAY) : null;
  return emailCapForDay(s, days);
}

export function canEmailMore(db: DB, s: Settings, extraPlanned = 0): boolean {
  return emailsToday(db) + extraPlanned < emailCapToday(db, s);
}

/**
 * Dedupe + cooldown: never apply to the same company+role twice, and never contact
 * the same company (by any channel) within `cooldownDays`.
 */
export function companyContactBlocked(db: DB, company: string, title: string, cooldownDays: number): string | null {
  const c = normCompany(company);
  const r = normRole(title);
  // 'superseded' = a parked attempt released for exactly one retry with the answer-everything flow.
  const same = db.prepare("SELECT id FROM applications WHERE company_norm = ? AND role_norm = ? AND status NOT IN ('failed','skipped','dry_run','superseded') LIMIT 1").get(c, r);
  if (same) return "already_applied_same_role";
  const since = new Date(Date.now() - cooldownDays * DAY).toISOString();
  const recentApp = db.prepare("SELECT id FROM applications WHERE company_norm = ? AND status IN ('submitted','unconfirmed','replied','interview','rejected','offer') AND dry_run = 0 AND created_at >= ? LIMIT 1").get(c, since);
  // A parked (needs_founder) application was never sent: it blocks the same role (above), not other roles.
  if (recentApp) return "company_cooldown";
  const recentMail = db.prepare("SELECT id FROM outreach WHERE company_norm = ? AND kind = 'initial' AND status IN ('sent','replied','bounced') AND created_at >= ? LIMIT 1").get(c, since);
  if (recentMail) return "company_cooldown_email";
  return null;
}

export function isBlacklisted(s: Settings, job: { company: string; title: string; description: string; location: string }): string | null {
  const c = normCompany(job.company);
  for (const b of s.blacklist.companies) if (b.trim() && c === normCompany(b)) return `company:${b}`;
  const hay = `${job.title}\n${job.description}`.toLowerCase();
  for (const k of s.blacklist.keywords) if (k.trim() && hay.includes(k.toLowerCase())) return `keyword:${k}`;
  const loc = job.location.toLowerCase();
  for (const k of s.blacklist.countries) if (k.trim() && loc.includes(k.toLowerCase())) return `country:${k}`;
  return null;
}

export function isSuppressed(db: DB, email: string): boolean {
  const e = email.toLowerCase().trim();
  const domain = "@" + e.split("@")[1];
  return !!db.prepare("SELECT 1 FROM suppression WHERE value = ? OR value = ?").get(e, domain);
}
