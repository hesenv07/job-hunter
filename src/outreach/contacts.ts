import type { DB } from "../db/index.js";
import { now } from "../db/index.js";
import { normCompany } from "../core/normalize.js";
import { extractEmails, isRoleAddress, registrable, siteMatchesCompany } from "./discover.js";

/**
 * Recruiter / HR / hiring contacts per company, collected only from public or own sources:
 * the job post, the ATS application page, the company's careers pages, and replies sent to us.
 * Nothing behind a login is ever read. Used for at most one polite application follow-up.
 */
export type ContactSource = "job_text" | "ats_page" | "careers_page" | "reply";

export interface ContactRow {
  id: number; company: string; companyNorm: string; email: string; kind: "role" | "person";
  source: ContactSource; sourceUrl: string | null; foundAt: string; lastFollowupAt: string | null;
}

const NOREPLY = /^(no-?reply|do-?not-?reply|donotreply|notifications?|mailer-daemon|postmaster|bounce|privacy|legal|security|abuse|support|billing|sales|press|media|info|hello|contact|team|admin|webmaster)\b/i;
const FREE_OR_SHARED = /(^|\.)(gmail\.com|googlemail\.com|outlook\.com|hotmail\.com|yahoo\.com|icloud\.com|proton\.me|protonmail\.com|live\.com|aol\.com|mail\.ru|yandex\.ru|gmx\.com|greenhouse\.io|greenhouse-mail\.io|lever\.co|hire\.lever\.co|ashbyhq\.com|workable\.com|smartrecruiters\.com|linkedin\.com|glassdoor\.com|indeed\.com|example\.com)$/i;

/** A hiring contact must sit on the company's OWN domain (brand label == company name), never a free-mail/ATS host. */
export function acceptContact(company: string, email: string): boolean {
  const [local, domain] = email.toLowerCase().split("@");
  if (!local || !domain || NOREPLY.test(local) || FREE_OR_SHARED.test(domain)) return false;
  return siteMatchesCompany(registrable(domain), company);
}

export function saveContact(db: DB, c: { company: string; email: string; source: ContactSource; sourceUrl?: string | null }): boolean {
  const email = c.email.toLowerCase().trim();
  const companyNorm = normCompany(c.company);
  if (!companyNorm || !acceptContact(c.company, email)) return false;
  const r = db.prepare("INSERT OR IGNORE INTO contacts(company, company_norm, email, kind, source, source_url, found_at) VALUES (?,?,?,?,?,?,?)")
    .run(c.company, companyNorm, email, isRoleAddress(email) ? "role" : "person", c.source, c.sourceUrl ?? null, now());
  return r.changes > 0;
}

/** Store every acceptable address found in a text (job description, ATS page text). Returns how many were new. */
export function harvestContacts(db: DB, company: string, text: string | null | undefined, source: ContactSource, sourceUrl?: string | null): number {
  let n = 0;
  for (const e of extractEmails(text ?? "")) if (saveContact(db, { company, email: e, source, sourceUrl })) n++;
  return n;
}

export function listContacts(db: DB, opts: { limit?: number; offset?: number } = {}): { items: ContactRow[]; total: number } {
  const total = (db.prepare("SELECT COUNT(*) n FROM contacts").get() as { n: number }).n;
  const rows = db.prepare("SELECT * FROM contacts ORDER BY found_at DESC LIMIT ? OFFSET ?").all(opts.limit ?? 200, opts.offset ?? 0) as Record<string, any>[];
  return {
    total,
    items: rows.map((r) => ({ id: r.id, company: r.company, companyNorm: r.company_norm, email: r.email, kind: r.kind, source: r.source, sourceUrl: r.source_url, foundAt: r.found_at, lastFollowupAt: r.last_followup_at })),
  };
}

/** Best contact for a company: a role mailbox first (jobs@, careers@), then a named recruiter, oldest first. */
export function bestContact(db: DB, companyNorm: string): { email: string; source_url: string | null; source: string } | null {
  return (db.prepare("SELECT email, source_url, source FROM contacts WHERE company_norm = ? ORDER BY (kind = 'role') DESC, found_at ASC LIMIT 1").get(companyNorm) as { email: string; source_url: string | null; source: string } | undefined) ?? null;
}
