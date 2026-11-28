import { describe, it, expect, beforeEach } from "vitest";
import { freshEnv } from "../helpers.js";
import { now, type DB } from "../../src/db/index.js";
import { saveSettings } from "../../src/config/settings.js";
import { processInbox } from "../../src/mail/track.js";
import { isSuppressed } from "../../src/core/guards.js";
import { FakeLlm, mail } from "./fakeLlm.js";

let db: DB;
beforeEach(() => ({ db } = freshEnv()));

const llm = (cls: string, optOut = false) => new FakeLlm(() => ({ cls, confidence: 0.9, summary: "Xülasə", optOut }));

function seed() {
  db.prepare("INSERT INTO companies(name, name_norm, domain, created_at) VALUES ('Acme Inc','acme','acme.example',?)").run(now());
  db.prepare("INSERT INTO companies(name, name_norm, domain, created_at) VALUES ('Globex','globex',NULL,?)").run(now());
  const app = Number(db.prepare("INSERT INTO applications(company_norm, role_norm, method, status, created_at, updated_at) VALUES ('acme','backend engineer','ats','submitted',?,?)").run(now(), now()).lastInsertRowid);
  const app2 = Number(db.prepare("INSERT INTO applications(company_norm, role_norm, method, status, created_at, updated_at) VALUES ('globex','data engineer','ats','submitted',?,?)").run(now(), now()).lastInsertRowid);
  const out = Number(db.prepare("INSERT INTO outreach(company_norm, application_id, to_email, email_source_url, subject, body, kind, status, message_id, sent_at, created_at) VALUES ('acme',?,'jobs@acme.example','https://acme.example/careers','s','b','initial','sent','<o1@gmail.example>',?,?)").run(app, now(), now()).lastInsertRowid);
  return { app, app2, out };
}
const row = (sql: string, ...a: unknown[]) => db.prepare(sql).get(...a) as any;

describe("processInbox", () => {
  it("links by In-Reply-To, marks interview, replied suppression, stops follow-up, alerts", async () => {
    const { app, out } = seed();
    const r = await processInbox(db, llm("interview"), { fetcher: async () => [mail({ inReplyTo: "<o1@gmail.example>", from: "jane@acme.example" })] });
    expect(r.processed).toBe(1);
    expect(r.byClass.interview).toBe(1);
    expect(r.alerts).toEqual([{ company: "Acme Inc", cls: "interview", subject: "Re: Backend Engineer", summary: "Xülasə" }]);
    expect(row("SELECT status, outcome FROM applications WHERE id=?", app)).toMatchObject({ status: "interview", outcome: "interview" });
    expect(row("SELECT status FROM outreach WHERE id=?", out).status).toBe("replied");
    expect(isSuppressed(db, "jobs@acme.example")).toBe(true);
    expect(row("SELECT reason FROM suppression WHERE value='jane@acme.example'").reason).toBe("replied");
    expect(row("SELECT outreach_id, application_id FROM emails")).toMatchObject({ outreach_id: out, application_id: app });
  });
  it("dedupes by message id and is idempotent", async () => {
    seed();
    const f = async () => [mail({ inReplyTo: "<o1@gmail.example>" })];
    await processInbox(db, llm("question"), { fetcher: f });
    const r2 = await processInbox(db, llm("question"), { fetcher: f });
    expect(r2.processed).toBe(0);
    expect(row("SELECT COUNT(*) n FROM emails").n).toBe(1);
  });
  it("links by sender domain to the company", async () => {
    const { app } = seed();
    const r = await processInbox(db, llm("rejection"), { fetcher: async () => [mail({ messageId: "<d1>", from: "recruiter@mail.acme.example", fromDomain: "mail.acme.example" })] });
    expect(r.byClass.rejection).toBe(1);
    expect(row("SELECT status, outcome FROM applications WHERE id=?", app)).toMatchObject({ status: "rejected", outcome: "rejection" });
  });
  it("links to an application by company name in the subject (ATS notification domain)", async () => {
    const { app2 } = seed();
    await processInbox(db, llm("question"), { fetcher: async () => [mail({ messageId: "<g1>", from: "no-reply@greenhouse-mail.example", fromDomain: "greenhouse-mail.example", subject: "Globex: a question about your application", text: "Could you share your notice period?" })] });
    expect(row("SELECT status FROM applications WHERE id=?", app2).status).toBe("replied");
  });
  it("unlinked newsletters are recorded without LLM spend or actions", async () => {
    seed();
    const l = new FakeLlm(() => { throw new Error("no"); });
    const r = await processInbox(db, l, { fetcher: async () => [mail({ messageId: "<n1>", from: "news@random.example", fromDomain: "random.example", subject: "Weekly digest", text: "hello" })] });
    expect(l.calls).toHaveLength(0);
    expect(r.byClass.unlinked).toBe(1);
    expect(row("SELECT COUNT(*) n FROM suppression").n).toBe(0);
    // privacy: only a hash of the id is kept, nothing personal
    const stored = row("SELECT message_id, from_addr, from_domain, subject, snippet, classification FROM emails");
    expect(stored.message_id).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(stored).toMatchObject({ from_addr: "", from_domain: "", subject: "", snippet: "", classification: null });
    // and it is still deduped
    expect((await processInbox(db, l, { fetcher: async () => [mail({ messageId: "<n1>", from: "news@random.example", fromDomain: "random.example" })] })).processed).toBe(0);
  });
  it("bounce marks outreach bounced and suppresses the address", async () => {
    const { out } = seed();
    const r = await processInbox(db, llm("other"), { fetcher: async () => [mail({ messageId: "<b1>", isBounce: true, from: "mailer-daemon@googlemail.example", fromDomain: "googlemail.example", subject: "Delivery Status Notification (Failure)", text: "Your message to jobs@acme.example could not be delivered" })] });
    expect(r.byClass.bounce).toBe(1);
    expect(row("SELECT status FROM outreach WHERE id=?", out).status).toBe("bounced");
    expect(row("SELECT reason FROM suppression WHERE value='jobs@acme.example'").reason).toBe("bounced");
  });
  it("opt-out suppresses address and company domain", async () => {
    seed();
    await processInbox(db, llm("other"), { fetcher: async () => [mail({ messageId: "<o2>", inReplyTo: "<o1@gmail.example>", text: "no" })] });
    expect(row("SELECT reason FROM suppression WHERE value='jobs@acme.example'").reason).toBe("opt_out");
    expect(row("SELECT reason FROM suppression WHERE value='@acme.example'").reason).toBe("opt_out");
    expect(isSuppressed(db, "anyone@acme.example")).toBe(true);
  });
  it("auto-ack does not suppress or stop follow-ups", async () => {
    const { out } = seed();
    await processInbox(db, llm("other"), { fetcher: async () => [mail({ messageId: "<a1>", inReplyTo: "<o1@gmail.example>", from: "noreply@acme.example", subject: "Thank you for applying", text: "We have received your application." })] });
    expect(row("SELECT status FROM outreach WHERE id=?", out).status).toBe("sent");
    expect(row("SELECT COUNT(*) n FROM suppression").n).toBe(0);
  });
  it("skips our own sent copies", async () => {
    seed();
    saveSettings({ gmailAddress: "me@gmail.example" });
    const r = await processInbox(db, llm("other"), { fetcher: async () => [mail({ messageId: "<s1>", from: "me@gmail.example", fromDomain: "gmail.example" })] });
    expect(r.processed).toBe(0);
  });
  it("question does not downgrade an interview", async () => {
    const { app } = seed();
    db.prepare("UPDATE applications SET status='interview' WHERE id=?").run(app);
    await processInbox(db, llm("question"), { fetcher: async () => [mail({ inReplyTo: "<o1@gmail.example>" })] });
    expect(row("SELECT status FROM applications WHERE id=?", app).status).toBe("interview");
  });
  it("records last-checked time", async () => {
    await processInbox(db, llm("other"), { fetcher: async () => [] });
    expect(row("SELECT value FROM kv WHERE key='mail_last_checked'")).toBeTruthy();
  });
});
