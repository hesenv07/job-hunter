import { describe, it, expect } from "vitest";
import { parseIncoming, detectBounce } from "../../src/mail/imap.js";
import { sendMail, type MailTransport } from "../../src/mail/smtp.js";

describe("parseIncoming", () => {
  it("parses a threaded reply", async () => {
    const raw = Buffer.from("From: Jane <Jane@Acme.example>\r\nTo: me@gmail.example\r\nSubject: Re: Backend\r\nMessage-ID: <r1@acme.example>\r\nIn-Reply-To: <o1@gmail.example>\r\nReferences: <o0@gmail.example> <o1@gmail.example>\r\nDate: Mon, 01 Jun 2026 10:00:00 +0000\r\nContent-Type: text/plain\r\n\r\nHello there\r\n");
    const m = await parseIncoming(raw);
    expect(m).toMatchObject({ messageId: "<r1@acme.example>", inReplyTo: "<o1@gmail.example>", from: "jane@acme.example", fromDomain: "acme.example", isBounce: false });
    expect(m.references).toEqual(["<o0@gmail.example>", "<o1@gmail.example>"]);
    expect(m.text.trim()).toBe("Hello there");
  });
  it("caps text at 8k and detects DSN bounce", async () => {
    const raw = Buffer.from(`From: Mail Delivery Subsystem <mailer-daemon@googlemail.example>\r\nSubject: Delivery Status Notification (Failure)\r\nMessage-ID: <b@g>\r\n\r\n${"a".repeat(20000)}`);
    const m = await parseIncoming(raw);
    expect(m.isBounce).toBe(true);
    expect(m.text.length).toBeLessThanOrEqual(8000);
  });
  it("detectBounce negatives", () => {
    expect(detectBounce("jane@acme.example", "Interview")).toBe(false);
  });
});

describe("sendMail", () => {
  const fake = () => {
    const sent: Record<string, any>[] = [];
    const t: MailTransport = { async sendMail(o) { sent.push(o); return {}; } };
    return { sent, t };
  };
  it("sends with List-Unsubscribe and returns a message id", async () => {
    const { sent, t } = fake();
    const id = await sendMail({ from: '"A B" <a@gmail.example>', to: "jobs@acme.example", subject: "Hi", text: "body", listUnsubscribe: "mailto:a@gmail.example?subject=unsubscribe" }, t);
    expect(id).toMatch(/^<.+@gmail\.example>$/);
    expect(sent[0].headers["List-Unsubscribe"]).toBe("<mailto:a@gmail.example?subject=unsubscribe>");
    expect(sent[0].messageId).toBe(id);
  });
  it("rejects header injection and bad recipients", async () => {
    const { t } = fake();
    await expect(sendMail({ from: "a@gmail.example", to: "jobs@acme.example", subject: "x\r\nBcc: evil@x.example", text: "b" }, t)).rejects.toThrow();
    await expect(sendMail({ from: "a@gmail.example", to: "jobs@acme.example, evil@x.example", subject: "x", text: "b" }, t)).rejects.toThrow();
  });
  it("redacts transport errors", async () => {
    const t: MailTransport = { async sendMail() { throw new Error("auth failed password=abcd1234xyz"); } };
    await expect(sendMail({ from: "a@gmail.example", to: "jobs@acme.example", subject: "x", text: "b" }, t)).rejects.not.toThrow(/abcd1234xyz/);
  });
});
