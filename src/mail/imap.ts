import { createHash } from "node:crypto";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { getGmailAppPassword } from "./secrets.js";
import { stripHtml } from "../core/normalize.js";
import { loadSettings } from "../config/settings.js";

export interface IncomingEmail {
  messageId: string;
  inReplyTo: string | null;
  references: string[];
  from: string;        // bare lowercase address
  fromDomain: string;
  subject: string;
  date: Date;
  text: string;        // plain text, <= 8k chars
  isBounce: boolean;
}

const MAX_TEXT = 8000;
const MAX_SOURCE = 2_000_000;
const MAX_MESSAGES = 300;

export function detectBounce(from: string, subject: string, reportType?: string | null): boolean {
  if (/^(mailer-daemon|postmaster)@/i.test(from)) return true;
  if (reportType && /delivery-status/i.test(reportType)) return true;
  return /(delivery status notification|undeliverable|undelivered mail|mail delivery (failed|subsystem)|returned mail|delivery failure|failure notice)/i.test(subject) && /mailer-daemon|postmaster|mail delivery/i.test(from + " " + subject);
}

export async function parseIncoming(source: Buffer): Promise<IncomingEmail> {
  const p = await simpleParser(source);
  const from = (p.from?.value?.[0]?.address ?? "").toLowerCase();
  const fromDomain = from.split("@")[1] ?? "";
  const subject = (p.subject ?? "").slice(0, 300);
  const date = p.date ?? new Date();
  const ct = p.headers.get("content-type") as { value?: string; params?: Record<string, string> } | undefined;
  const reportType = ct?.value === "multipart/report" ? ct.params?.["report-type"] ?? "" : null;
  const text = ((p.text && p.text.trim()) || (typeof p.html === "string" ? stripHtml(p.html, MAX_TEXT) : "")).slice(0, MAX_TEXT);
  const refs = Array.isArray(p.references) ? p.references : p.references ? [p.references] : [];
  const messageId = p.messageId || `<synthetic-${createHash("sha256").update(`${from}|${subject}|${date.toISOString()}`).digest("hex").slice(0, 24)}@local>`;
  return {
    messageId,
    inReplyTo: p.inReplyTo ?? null,
    references: refs,
    from,
    fromDomain,
    subject,
    date,
    text,
    isBounce: detectBounce(from, subject, reportType),
  };
}

export interface FetchOpts {
  mailbox?: string;
  address?: string;
  /** For tests: supply a client-like object. */
  clientFactory?: (address: string, pass: string) => ImapFlow;
}

/** Read-only fetch (mailbox opened with EXAMINE semantics so flags are never modified). */
export async function fetchMessagesSince(since: Date, opts: FetchOpts = {}): Promise<IncomingEmail[]> {
  const address = opts.address ?? loadSettings().gmailAddress;
  if (!address) throw new Error("gmailAddress not configured");
  const pass = getGmailAppPassword(address);
  if (!pass) throw new Error("gmail app password not found in Keychain");
  const client = opts.clientFactory
    ? opts.clientFactory(address, pass)
    : new ImapFlow({ host: "imap.gmail.com", port: 993, secure: true, auth: { user: address, pass }, logger: false });
  const out: IncomingEmail[] = [];
  await client.connect();
  try {
    const lock = await client.getMailboxLock(opts.mailbox ?? "INBOX", { readOnly: true });
    try {
      const sources: Buffer[] = [];
      for await (const msg of client.fetch({ since }, { source: true })) {
        if (msg.source && msg.source.length <= MAX_SOURCE) sources.push(msg.source);
      }
      for (const s of sources.slice(-MAX_MESSAGES)) {
        try { out.push(await parseIncoming(s)); } catch { /* skip unparsable */ }
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => {});
  }
  return out;
}
