import { randomUUID } from "node:crypto";
import nodemailer from "nodemailer";
import { getGmailAppPassword } from "./secrets.js";
import { redact } from "../core/log.js";

export interface OutgoingMail {
  from: string;
  to: string;
  subject: string;
  text: string;
  attachments?: { filename: string; path?: string; content?: Buffer; contentType?: string }[];
  inReplyTo?: string;
  references?: string[];
  /** Either a full header value ("<mailto:a@b?subject=unsubscribe>") or a bare mailto:/https: URL. */
  listUnsubscribe?: string;
}

/** Minimal shape of a nodemailer transport; tests inject a fake. */
export interface MailTransport {
  sendMail(opts: Record<string, unknown>): Promise<{ messageId?: string }>;
}

const ADDR = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;

export function addressOf(from: string): string {
  const m = from.match(/<([^>]+)>/);
  return (m ? m[1] : from).trim();
}

export function createGmailTransport(address: string): MailTransport {
  const pass = getGmailAppPassword(address);
  if (!pass) throw new Error("gmail app password not found in Keychain (run npm run setup:gmail)");
  return nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    auth: { user: address, pass },
    connectionTimeout: 20_000,
    socketTimeout: 30_000,
  }) as unknown as MailTransport;
}

/** Sends one mail. Rejects header injection. Returns the Message-ID. */
export async function sendMail(msg: OutgoingMail, transport?: MailTransport): Promise<string> {
  for (const [k, v] of Object.entries({ from: msg.from, to: msg.to, subject: msg.subject })) {
    if (/[\r\n]/.test(v)) throw new Error(`invalid header value: ${k}`);
  }
  if (!ADDR.test(msg.to.trim())) throw new Error("invalid recipient");
  const fromAddr = addressOf(msg.from);
  if (!ADDR.test(fromAddr)) throw new Error("invalid sender");
  const t = transport ?? createGmailTransport(fromAddr);
  const domain = fromAddr.split("@")[1];
  const messageId = `<${randomUUID()}@${domain}>`;
  const headers: Record<string, string> = {};
  if (msg.listUnsubscribe) {
    const v = msg.listUnsubscribe.trim();
    if (/[\r\n]/.test(v)) throw new Error("invalid List-Unsubscribe");
    headers["List-Unsubscribe"] = v.startsWith("<") ? v : `<${v}>`;
  }
  try {
    const info = await t.sendMail({
      from: msg.from,
      to: msg.to.trim(),
      subject: msg.subject,
      text: msg.text,
      attachments: msg.attachments,
      messageId,
      inReplyTo: msg.inReplyTo,
      references: msg.references,
      headers,
    });
    return info.messageId || messageId;
  } catch (e) {
    throw new Error(redact(`smtp send failed: ${(e as Error).message}`).slice(0, 300));
  }
}
