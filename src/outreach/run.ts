import { basename } from "node:path";
import { existsSync } from "node:fs";
import type { DB } from "../db/index.js";
import { kvGet, kvSet, now } from "../db/index.js";
import type { LlmClient } from "../llm/types.js";
import type { CandidateProfile, ProfileFacts, Settings } from "../types.js";
import { audit } from "../core/audit.js";
import { canEmailMore, companyContactBlocked, isSuppressed } from "../core/guards.js";
import { KilledError, assertNotHalted, isHalted } from "../core/killswitch.js";
import { log, redact } from "../core/log.js";
import { normCompany } from "../core/normalize.js";
import { getGmailAppPassword } from "../mail/secrets.js";
import { sendMail, type OutgoingMail } from "../mail/smtp.js";
import { composeApplicationFollowUp, composeFollowUp, composeOutreach } from "./compose.js";
import { bestContact, saveContact } from "./contacts.js";
import { findPublicHiringEmail, isRoleAddress, type HttpGet } from "./discover.js";

export interface OutreachCandidate {
  jobId: number | null;
  company: string;
  companyUrl?: string | null;
  title: string;
  description: string;
  url: string;
  score: number;
}

export type Sender = (msg: OutgoingMail) => Promise<string>;

export interface OutreachContext {
  runId: number | null;
  dryRun: boolean;
  cvPath: string;
  cvVersionId: number | null;
  profile: CandidateProfile;
  facts: ProfileFacts;
  candidates: OutreachCandidate[];
  sleep?: (ms: number) => Promise<void>;
  /** Injected in tests; default sends through Gmail SMTP. Must return the Message-ID. */
  sender?: Sender;
  http?: HttpGet;
}

export interface OutreachResult {
  sent: number;
  /** Number of messages recorded as dry_run (would have been sent). */
  dryRun: number;
  skipped: Record<string, number>;
  followUps: number;
  /** Follow-ups to hiring contacts about submitted ATS applications. */
  appFollowUps: number;
}

/** Never more than one application follow-up per company within this many days. */
export const APP_FOLLOWUP_COMPANY_DAYS = 14;

const DAY = 86_400_000;
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function cvFilename(facts: ProfileFacts): string {
  const part = (s: string) => s.replace(/ə/g, "e").replace(/Ə/g, "E").replace(/ı/g, "i").replace(/ß/g, "ss").normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9]+/g, "") || "X";
  const parts = facts.full_name.trim().split(/\s+/);
  return `${part(facts.first_name ?? parts[0])}_${part(facts.last_name ?? (parts.slice(1).join(" ") || parts[0]))}_CV.pdf`;
}

export async function runOutreach(db: DB, llm: LlmClient, settings: Settings, ctx: OutreachContext): Promise<OutreachResult> {
  const dry = ctx.dryRun || settings.dryRun;
  const sleep = ctx.sleep ?? defaultSleep;
  const res: OutreachResult = { sent: 0, dryRun: 0, skipped: {}, followUps: 0, appFollowUps: 0 };
  const skip = (reason: string, n = 1) => { res.skipped[reason] = (res.skipped[reason] ?? 0) + n; };

  if (!settings.outreachEnabled) { skip("outreach_disabled", Math.max(1, ctx.candidates.length)); return res; }
  if (isHalted().halted) { skip("halted", Math.max(1, ctx.candidates.length)); return res; }
  if (!dry) {
    if (!settings.gmailAddress) { skip("gmail_not_configured", Math.max(1, ctx.candidates.length)); return res; }
    if (!ctx.sender && !getGmailAppPassword(settings.gmailAddress)) { skip("gmail_password_missing", Math.max(1, ctx.candidates.length)); return res; }
    if (!existsSync(ctx.cvPath)) { skip("cv_missing", Math.max(1, ctx.candidates.length)); return res; }
  }
  const send: Sender = ctx.sender ?? ((m) => sendMail(m));
  const fromName = ctx.facts.full_name.replace(/["<>\r\n]/g, "");
  const from = `"${fromName}" <${settings.gmailAddress || ctx.facts.email}>`;
  // Founder rule: the CV goes out byte-identical with its ORIGINAL filename (never renamed or regenerated).
  const attachments = [{ filename: basename(ctx.cvPath), path: ctx.cvPath, contentType: ctx.cvPath.toLowerCase().endsWith(".pdf") ? "application/pdf" : undefined }];

  let planned = 0;       // dry-run rows planned in this run (count against the cap too)
  let sentThisRun = 0;
  let stop = false;
  const seenCompanies = new Set<string>();

  /** Shared cap + spacing + kill gate. Returns false if sending must stop or this item must be skipped. */
  const gate = async (): Promise<"ok" | "cap" | "halt"> => {
    if (isHalted().halted) return "halt";
    if (!canEmailMore(db, settings, dry ? planned : 0)) return "cap";
    if (!dry && sentThisRun > 0) {
      await sleep(settings.caps.emailSpacingSeconds * 1000);
    }
    if (!dry) {
      try { assertNotHalted(); } catch (e) { if (e instanceof KilledError) return "halt"; throw e; }
    }
    return "ok";
  };

  const record = async (
    row: { companyNorm: string; jobId: number | null; to: string; sourceUrl: string; subject: string; body: string; kind: "initial" | "followup" | "app_followup"; parentId: number | null; inReplyTo?: string | null; references?: string[]; applicationId?: number | null },
  ): Promise<boolean> => {
    const ts = now();
    if (dry) {
      db.prepare("INSERT INTO outreach(company_norm, job_id, application_id, to_email, email_source_url, subject, body, cv_version_id, run_id, kind, parent_id, status, dry_run, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(row.companyNorm, row.jobId, row.applicationId ?? null, row.to, row.sourceUrl, row.subject, row.body, ctx.cvVersionId, ctx.runId, row.kind, row.parentId, "dry_run", 1, ts);
      audit(db, `outreach.${row.kind}.dry_run`, { runId: ctx.runId, dryRun: true, target: row.companyNorm, detail: { domain: row.to.split("@")[1], subject: row.subject } });
      planned++;
      res.dryRun++;
      return true;
    }
    const id = Number(db.prepare("INSERT INTO outreach(company_norm, job_id, application_id, to_email, email_source_url, subject, body, cv_version_id, run_id, kind, parent_id, status, dry_run, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(row.companyNorm, row.jobId, row.applicationId ?? null, row.to, row.sourceUrl, row.subject, row.body, ctx.cvVersionId, ctx.runId, row.kind, row.parentId, "queued", 0, ts).lastInsertRowid);
    try {
      assertNotHalted(); // immediately before the send
      const messageId = await send({
        from, to: row.to, subject: row.subject, text: row.body, attachments,
        inReplyTo: row.inReplyTo ?? undefined, references: row.references,
      });
      const sentAt = now();
      db.transaction(() => {
        db.prepare("UPDATE outreach SET status = 'sent', message_id = ?, sent_at = ? WHERE id = ?").run(messageId, sentAt, id);
        db.prepare("UPDATE companies SET last_emailed_at = ? WHERE name_norm = ?").run(sentAt, row.companyNorm);
        if (row.kind === "app_followup") db.prepare("UPDATE contacts SET last_followup_at = ? WHERE company_norm = ? AND email = ?").run(sentAt, row.companyNorm, row.to);
        if (!kvGet(db, "first_email_sent_at")) kvSet(db, "first_email_sent_at", sentAt);
      })();
      audit(db, `outreach.${row.kind}.sent`, { runId: ctx.runId, target: row.companyNorm, detail: { domain: row.to.split("@")[1], outreachId: id } });
      sentThisRun++;
      res.sent++;
      return true;
    } catch (e) {
      if (e instanceof KilledError) {
        db.prepare("UPDATE outreach SET status = 'stopped', error = 'kill_switch' WHERE id = ?").run(id);
        stop = true;
        skip("halted");
        return false;
      }
      const msg = redact((e as Error).message ?? "send failed").slice(0, 300);
      db.prepare("UPDATE outreach SET status = 'failed', error = ? WHERE id = ?").run(msg, id);
      audit(db, `outreach.${row.kind}.failed`, { runId: ctx.runId, target: row.companyNorm, detail: { outreachId: id } });
      log.warn(`outreach send failed for ${row.companyNorm}: ${msg}`);
      skip("send_failed");
      return false;
    }
  };

  // ---- initial outreach -------------------------------------------------------
  for (const c of [...ctx.candidates].sort((a, b) => b.score - a.score)) {
    if (stop) { skip("halted"); continue; }
    const companyNorm = normCompany(c.company);
    if (!companyNorm) { skip("no_company"); continue; }
    if (seenCompanies.has(companyNorm)) { skip("same_company_in_run"); continue; }
    const blocked = companyContactBlocked(db, c.company, c.title, settings.caps.sameCompanyCooldownDays);
    if (blocked) { skip(blocked); continue; }
    if (isHalted().halted) { stop = true; skip("halted"); continue; }
    if (!canEmailMore(db, settings, dry ? planned : 0)) { skip("daily_cap"); continue; }

    // ONLY the address returned by discovery (validated, cached per company+domain) is ever used.
    let found: Awaited<ReturnType<typeof findPublicHiringEmail>> = null;
    try {
      found = await findPublicHiringEmail({ company: c.company, companyUrl: c.companyUrl, jobDescription: c.description, jobUrl: c.url }, ctx.http, db);
    } catch (e) {
      skip("discover_failed");
      log.warn(`discover failed: ${(e as Error).message}`);
      continue;
    }
    let to = found?.email.toLowerCase();
    let comp = found ? { email_source_url: found.sourceUrl } : null;
    if (to && comp && isRoleAddress(to)) saveContact(db, { company: c.company, email: to, source: "careers_page", sourceUrl: comp.email_source_url });
    else {
      // No role mailbox on the site: a hiring contact already collected from the job post / ATS page / replies.
      const known = bestContact(db, companyNorm);
      to = known?.email; comp = known ? { email_source_url: known.source_url ?? `contact:${known.source}` } : null;
    }
    if (!to || !comp) { skip("no_public_email"); continue; }
    if (isSuppressed(db, to)) { skip("suppressed"); continue; }

    const letter = await composeOutreach(llm, { profile: ctx.profile, facts: ctx.facts, company: c.company, job: { title: c.title, description: c.description, url: c.url } }).catch(() => null);
    if (!letter) { skip("compose_failed"); continue; }

    const g = await gate();
    if (g === "halt") { stop = true; skip("halted"); continue; }
    if (g === "cap") { skip("daily_cap"); continue; }
    seenCompanies.add(companyNorm);
    await record({ companyNorm, jobId: c.jobId, to, sourceUrl: comp.email_source_url, subject: letter.subject, body: letter.body, kind: "initial", parentId: null });
  }

  // ---- one follow-up per submitted ATS application, to a stored hiring contact --------
  // At most one per application ever, and at most one per company per APP_FOLLOWUP_COMPANY_DAYS.
  // Same caps, spacing, suppression and kill switch as every other mail.
  if (!stop) {
    const cutoff = new Date(Date.now() - settings.caps.followUpAfterDays * DAY).toISOString();
    const companySince = new Date(Date.now() - APP_FOLLOWUP_COMPANY_DAYS * DAY).toISOString();
    const apps = db.prepare(
      `SELECT a.id, a.company_norm, a.job_id, a.submitted_at FROM applications a
       WHERE a.dry_run = 0 AND a.method = 'ats' AND a.status IN ('submitted','unconfirmed') AND a.outcome IS NULL AND a.submitted_at <= ?
         AND EXISTS (SELECT 1 FROM contacts c WHERE c.company_norm = a.company_norm)
         AND NOT EXISTS (SELECT 1 FROM outreach o WHERE o.application_id = a.id AND o.kind = 'app_followup' AND (o.dry_run = 0 OR o.run_id IS ?))
         AND NOT EXISTS (SELECT 1 FROM outreach o WHERE o.company_norm = a.company_norm AND o.created_at >= ? AND o.status IN ('sent','replied','bounced','queued'))
         AND NOT EXISTS (SELECT 1 FROM emails e WHERE e.application_id = a.id AND e.classification IS NOT NULL AND e.classification NOT IN ('auto_ack'))
       ORDER BY a.submitted_at ASC LIMIT 30`,
    ).all(cutoff, ctx.runId, companySince) as { id: number; company_norm: string; job_id: number | null; submitted_at: string }[];
    const doneCompanies = new Set<string>();
    for (const a of apps) {
      if (stop) { skip("halted"); break; }
      if (doneCompanies.has(a.company_norm) || seenCompanies.has(a.company_norm)) { skip("same_company_in_run"); continue; }
      const contact = bestContact(db, a.company_norm);
      if (!contact || isSuppressed(db, contact.email)) { skip("app_followup_no_contact"); continue; }
      if (!canEmailMore(db, settings, dry ? planned : 0)) { skip("daily_cap"); break; }
      const job = a.job_id ? (db.prepare("SELECT title, company, url FROM jobs WHERE id = ?").get(a.job_id) as { title: string; company: string; url: string } | undefined) : undefined;
      const letter = await composeApplicationFollowUp(llm, {
        profile: ctx.profile, facts: ctx.facts, company: job?.company ?? a.company_norm, job: job ? { title: job.title, url: job.url } : null,
        appliedAt: a.submitted_at,
      }).catch(() => null);
      if (!letter) { skip("compose_failed"); continue; }
      const g = await gate();
      if (g === "halt") { stop = true; skip("halted"); continue; }
      if (g === "cap") { skip("daily_cap"); break; }
      doneCompanies.add(a.company_norm);
      const ok = await record({ companyNorm: a.company_norm, jobId: a.job_id, to: contact.email, sourceUrl: contact.source_url ?? `contact:${contact.source}`, subject: letter.subject, body: letter.body, kind: "app_followup", parentId: null, applicationId: a.id });
      if (ok) res.appFollowUps++;
    }
  }

  // ---- one follow-up per initial mail ----------------------------------------
  if (!stop) {
    const cutoff = new Date(Date.now() - settings.caps.followUpAfterDays * DAY).toISOString();
    const parents = db.prepare(
      `SELECT o.id, o.company_norm, o.job_id, o.to_email, o.email_source_url, o.subject, o.body, o.message_id
       FROM outreach o
       WHERE o.kind = 'initial' AND o.status = 'sent' AND o.dry_run = 0 AND o.sent_at <= ?
         AND NOT EXISTS (SELECT 1 FROM outreach f WHERE f.parent_id = o.id AND f.dry_run = 0)
         AND NOT EXISTS (SELECT 1 FROM emails e WHERE e.outreach_id = o.id AND e.classification IS NOT NULL AND e.classification NOT IN ('auto_ack','bounce'))
         AND NOT EXISTS (SELECT 1 FROM outreach r WHERE r.company_norm = o.company_norm AND r.status IN ('replied','bounced'))
       ORDER BY o.sent_at ASC LIMIT 50`,
    ).all(cutoff) as { id: number; company_norm: string; job_id: number | null; to_email: string; email_source_url: string; subject: string; body: string; message_id: string | null }[];
    for (const p of parents) {
      if (stop) { skip("halted"); break; }
      if (!isRoleAddress(p.to_email) || isSuppressed(db, p.to_email)) { skip("followup_suppressed"); continue; }
      if (!canEmailMore(db, settings, dry ? planned : 0)) { skip("daily_cap"); break; }
      const job = p.job_id ? (db.prepare("SELECT title, description, url FROM jobs WHERE id = ?").get(p.job_id) as { title: string; description: string; url: string } | undefined) : undefined;
      const comp = db.prepare("SELECT name FROM companies WHERE name_norm = ?").get(p.company_norm) as { name: string } | undefined;
      const letter = await composeFollowUp(llm, {
        profile: ctx.profile, facts: ctx.facts, company: comp?.name ?? p.company_norm, job: job ?? null,
        original: { subject: p.subject, body: p.body },
      }).catch(() => null);
      if (!letter) { skip("compose_failed"); continue; }
      const g = await gate();
      if (g === "halt") { stop = true; skip("halted"); continue; }
      if (g === "cap") { skip("daily_cap"); break; }
      const ok = await record({
        companyNorm: p.company_norm, jobId: p.job_id, to: p.to_email, sourceUrl: p.email_source_url, subject: letter.subject, body: letter.body,
        kind: "followup", parentId: p.id, inReplyTo: p.message_id, references: p.message_id ? [p.message_id] : undefined,
      });
      if (ok) res.followUps++;
    }
  }
  return res;
}
