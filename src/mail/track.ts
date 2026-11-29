import { createHash } from "node:crypto";
import type { DB } from "../db/index.js";
import { now, kvGet, kvSet } from "../db/index.js";
import type { LlmClient } from "../llm/types.js";
import { loadSettings } from "../config/settings.js";
import { audit } from "../core/audit.js";
import { log } from "../core/log.js";
import { normCompany } from "../core/normalize.js";
import { classifyReply, type Classification } from "./classify.js";
import { fetchMessagesSince, type IncomingEmail } from "./imap.js";
import { saveContact } from "../outreach/contacts.js";

export interface InboxAlert { company: string; cls: string; subject: string; summary: string }
/** processed = every new inbox message looked at; replies = human replies linked to OUR applications/outreach. */
export interface InboxResult { processed: number; replies: number; byClass: Record<string, number>; alerts: InboxAlert[] }

/** Job boards / aggregators: their mail mentions company names but is never a reply to us. */
const AGGREGATOR = /(^|\.)(glassdoor\.com|linkedin\.com|indeed\.com|ziprecruiter\.com|monster\.com|wellfound\.com|angel\.co|otta\.com|welcometothejungle\.com|himalayas\.app|remoteok\.com|weworkremotely\.com|remotive\.com|jobicy\.com|arbeitnow\.com|relocate\.me|stepstone\.[a-z.]+|xing\.com|hh\.ru|substack\.com|medium\.com|google\.com|github\.com)$/;
const SECURITY_CODE_MAIL = /security code|verification code|one[- ]time (pass)?code|confirm your email/i;
/** Application statuses that mean something was actually sent to the company. */
const SENT_APP = "('submitted','unconfirmed','replied','interview','rejected','offer')";

type OutreachRow = { id: number; company_norm: string; application_id: number | null; to_email: string; status: string; message_id: string | null };
type AppRow = { id: number; company_norm: string; status: string; outcome: string | null };

const FREE_MAIL = new Set(["gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "yahoo.com", "icloud.com", "proton.me", "protonmail.com", "live.com", "aol.com", "mail.ru", "yandex.ru", "gmx.com"]);

export const domainMatches = (a: string, b: string) => !!a && !!b && (a === b || a.endsWith("." + b) || b.endsWith("." + a));
const domainOf = (addr: string) => addr.toLowerCase().split("@")[1] ?? "";

interface Link { outreach: OutreachRow | null; app: AppRow | null; companyNorm: string | null }

const OUT = "SELECT id, company_norm, application_id, to_email, status, message_id FROM outreach";
const APP = "SELECT id, company_norm, status, outcome FROM applications";

function linkEmail(db: DB, e: IncomingEmail): Link {
  const none: Link = { outreach: null, app: null, companyNorm: null };
  const appFor = (o: OutreachRow | null, c: string | null): AppRow | null => {
    if (o?.application_id) {
      const a = db.prepare(`${APP} WHERE id = ?`).get(o.application_id) as AppRow | undefined;
      if (a) return a;
    }
    if (!c) return null;
    return (db.prepare(`${APP} WHERE company_norm = ? AND dry_run = 0 AND status IN ${SENT_APP} ORDER BY created_at DESC LIMIT 1`).get(c) as AppRow | undefined) ?? null;
  };

  // 1. Threading headers
  const ids = [e.inReplyTo, ...e.references].filter((x): x is string => !!x);
  for (const id of ids) {
    const o = db.prepare(`${OUT} WHERE message_id = ? AND dry_run = 0 ORDER BY id DESC LIMIT 1`).get(id) as OutreachRow | undefined;
    if (o) return { outreach: o, app: appFor(o, o.company_norm), companyNorm: o.company_norm };
  }
  // Bounces: the DSN usually quotes the failed recipient.
  if (e.isBounce) {
    const hay = e.text.toLowerCase();
    const rows = db.prepare(`${OUT} WHERE status IN ('sent','replied') AND dry_run = 0 ORDER BY id DESC LIMIT 500`).all() as OutreachRow[];
    const o = rows.find((r) => hay.includes(r.to_email.toLowerCase()));
    return o ? { outreach: o, app: appFor(o, o.company_norm), companyNorm: o.company_norm } : none;
  }
  // Job-board / aggregator mail (alerts, newsletters) is never a reply, whatever company it names.
  if (AGGREGATOR.test(e.fromDomain)) return none;
  // ATS one-time security codes are a human check for the founder: never acted on (and never read for the code).
  if (SECURITY_CODE_MAIL.test(e.subject)) return none;
  // 2. Sender domain == company domain / outreach recipient domain
  if (e.fromDomain && !FREE_MAIL.has(e.fromDomain)) {
    const rows = db.prepare(`${OUT} WHERE status IN ('sent','replied') AND dry_run = 0 ORDER BY id DESC LIMIT 500`).all() as OutreachRow[];
    const o = rows.find((r) => domainMatches(e.fromDomain, domainOf(r.to_email)));
    if (o) return { outreach: o, app: appFor(o, o.company_norm), companyNorm: o.company_norm };
    const comps = db.prepare("SELECT name_norm, domain FROM companies WHERE domain IS NOT NULL AND domain <> ''").all() as { name_norm: string; domain: string }[];
    const c = comps.find((x) => domainMatches(e.fromDomain, x.domain.toLowerCase()));
    if (c) {
      const o2 = db.prepare(`${OUT} WHERE company_norm = ? AND dry_run = 0 ORDER BY id DESC LIMIT 1`).get(c.name_norm) as OutreachRow | undefined;
      return { outreach: o2 ?? null, app: appFor(o2 ?? null, c.name_norm), companyNorm: c.name_norm };
    }
  }
  // 3. Company name in sender domain label or subject
  // Only companies we actually applied to (a parked needs_founder/dry-run application was never sent).
  const apps = db.prepare(`SELECT DISTINCT company_norm FROM applications WHERE dry_run = 0 AND status IN ${SENT_APP} LIMIT 500`).all() as { company_norm: string }[];
  const subj = ` ${normCompany(e.subject)} `;
  const label = e.fromDomain.split(".").slice(0, -1).join("").replace(/[^a-z0-9]/g, "");
  const names = apps.map((a) => a.company_norm).filter((n) => n.length >= 3).sort((a, b) => b.length - a.length);
  for (const n of names) {
    const compact = n.replace(/ /g, "");
    if (subj.includes(` ${n} `) || (!FREE_MAIL.has(e.fromDomain) && label && (label === compact || (compact.length >= 5 && label.includes(compact))))) {
      return { outreach: null, app: appFor(null, n), companyNorm: n };
    }
  }
  return none;
}

function suppress(db: DB, value: string, reason: "replied" | "bounced" | "opt_out"): void {
  const v = value.toLowerCase().trim();
  if (!v || v === "@") return;
  if (reason === "opt_out") {
    db.prepare("INSERT INTO suppression(value, reason, created_at) VALUES (?,?,?) ON CONFLICT(value) DO UPDATE SET reason = 'opt_out'").run(v, reason, now());
  } else {
    db.prepare("INSERT OR IGNORE INTO suppression(value, reason, created_at) VALUES (?,?,?)").run(v, reason, now());
  }
}

function companyName(db: DB, norm: string | null, fallback: string): string {
  if (!norm) return fallback;
  const r = db.prepare("SELECT name FROM companies WHERE name_norm = ?").get(norm) as { name: string } | undefined;
  return r?.name ?? norm;
}

function applyOutcome(db: DB, e: IncomingEmail, c: Classification, link: Link, res: InboxResult): void {
  const { outreach: o, app } = link;
  const ts = now();
  if (c.cls === "bounce") {
    if (o) {
      db.prepare("UPDATE outreach SET status = 'bounced', error = 'bounce' WHERE id = ?").run(o.id);
      suppress(db, o.to_email, "bounced");
      audit(db, "mail.bounce", { target: o.company_norm, detail: { outreachId: o.id } });
    }
    return;
  }
  if (c.optOut) {
    const addrs = new Set<string>([e.from]);
    const domains = new Set<string>([e.fromDomain]);
    if (o) { addrs.add(o.to_email.toLowerCase()); domains.add(domainOf(o.to_email)); }
    for (const a of addrs) suppress(db, a, "opt_out");
    for (const d of domains) if (d && !FREE_MAIL.has(d)) suppress(db, "@" + d, "opt_out");
    audit(db, "mail.opt_out", { target: o?.company_norm ?? e.fromDomain });
  }
  // Any message from the company about an application whose submit could not be confirmed on screen
  // ("Thanks for applying", a rejection, an invite) proves it was received.
  if (app && app.status === "unconfirmed") {
    db.prepare("UPDATE applications SET status = 'submitted', updated_at = ? WHERE id = ?").run(ts, app.id);
    audit(db, "apply.confirmed_by_email", { target: link.companyNorm ?? e.fromDomain, detail: { applicationId: app.id, cls: c.cls } });
    app.status = "submitted";
  }
  if (c.cls === "auto_ack") {
    if (app && !app.outcome) db.prepare("UPDATE applications SET outcome = 'auto_ack', outcome_at = ?, updated_at = ? WHERE id = ?").run(ts, ts, app.id);
    return; // an automatic acknowledgement is not a human reply: no suppression, follow-up continues
  }
  // Human reply of any kind: stop follow-ups, suppress for future cold outreach.
  if (o) {
    db.prepare("UPDATE outreach SET status = 'replied' WHERE id = ? AND status IN ('sent','queued','replied')").run(o.id);
    db.prepare("UPDATE outreach SET status = 'stopped' WHERE parent_id = ? AND status = 'queued'").run(o.id);
    suppress(db, o.to_email, "replied");
  }
  if (o || app) suppress(db, e.from, "replied");
  if ((o || app) && link.companyNorm) {
    const name = companyName(db, link.companyNorm, link.companyNorm);
    saveContact(db, { company: name, email: e.from, source: "reply", sourceUrl: null });
  }
  if (app) {
    if (c.cls === "interview") {
      db.prepare("UPDATE applications SET status = 'interview', outcome = 'interview', outcome_at = ?, updated_at = ? WHERE id = ?").run(ts, ts, app.id);
    } else if (c.cls === "rejection") {
      db.prepare("UPDATE applications SET status = 'rejected', outcome = 'rejection', outcome_at = ?, updated_at = ? WHERE id = ?").run(ts, ts, app.id);
    } else if (c.cls === "question") {
      const upgrade = app.status === "submitted";
      db.prepare(`UPDATE applications SET ${upgrade ? "status = 'replied', " : ""}outcome = COALESCE(outcome, 'question'), outcome_at = COALESCE(outcome_at, ?), updated_at = ? WHERE id = ?`).run(ts, ts, app.id);
    } else if (app.status === "submitted") {
      db.prepare("UPDATE applications SET status = 'replied', updated_at = ? WHERE id = ?").run(ts, app.id);
    }
  }
  audit(db, "mail.reply", { target: link.companyNorm ?? e.fromDomain, detail: { cls: c.cls, outreachId: o?.id ?? null, applicationId: app?.id ?? null } });
  if (c.cls === "interview" || c.cls === "question") {
    res.alerts.push({ company: companyName(db, link.companyNorm, e.fromDomain || "?"), cls: c.cls, subject: e.subject.slice(0, 200), summary: c.summary });
  }
}

export async function processInbox(
  db: DB,
  llm: LlmClient,
  opts: { since?: Date; fetcher?: (since: Date) => Promise<IncomingEmail[]> } = {},
): Promise<InboxResult> {
  const res: InboxResult = { processed: 0, replies: 0, byClass: {}, alerts: [] };
  const lastKv = kvGet(db, "mail_last_checked");
  const since = opts.since ?? (lastKv ? new Date(Date.parse(lastKv) - 86_400_000) : new Date(Date.now() - 14 * 86_400_000));
  const startedAt = now();
  const emails = await (opts.fetcher ?? ((s) => fetchMessagesSince(s)))(since);
  const own = loadSettings().gmailAddress.toLowerCase();
  const insert = db.prepare(
    "INSERT OR IGNORE INTO emails(message_id, in_reply_to, from_addr, from_domain, subject, received_at, snippet, classification, confidence, summary, application_id, outreach_id, company_norm, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
  );
  for (const e of [...emails].sort((a, b) => a.date.getTime() - b.date.getTime())) {
    const hashed = "sha256:" + createHash("sha256").update(e.messageId).digest("hex");
    if (db.prepare("SELECT 1 FROM emails WHERE message_id IN (?, ?)").get(e.messageId, hashed)) continue;
    if (own && e.from === own) continue;
    try {
      const link = linkEmail(db, e);
      const linked = !!(link.outreach || link.app || link.companyNorm);
      const act = linked || e.isBounce;
      // Unlinked, non-bounce mail is not ours to act on (newsletters etc.): record only, no LLM spend.
      const c: Classification = act
        ? await classifyReply(llm, e)
        : { cls: "other", confidence: 0, summary: "", optOut: false, needsFounder: false };
      db.transaction(() => {
        // Privacy: mail we do not act on keeps only a hash of its id (dedupe), nothing personal.
        const r = act
          ? insert.run(e.messageId, e.inReplyTo, e.from, e.fromDomain, e.subject.slice(0, 300), e.date.toISOString(), e.text.replace(/\s+/g, " ").slice(0, 280), c.cls, c.confidence, c.summary || null, link.app?.id ?? null, link.outreach?.id ?? null, link.companyNorm, now())
          : insert.run(hashed, null, "", "", "", e.date.toISOString(), "", null, null, null, null, null, null, now());
        if (r.changes && act) applyOutcome(db, e, c, link, res);
      })();
      res.processed++;
      if (act && (link.outreach || link.app) && c.cls !== "auto_ack" && c.cls !== "bounce") res.replies++;
      const key = act ? c.cls : "unlinked";
      res.byClass[key] = (res.byClass[key] ?? 0) + 1;
    } catch (err) {
      log.warn(`inbox: failed to process a message: ${(err as Error).message}`);
    }
  }
  kvSet(db, "mail_last_checked", startedAt);
  return res;
}
