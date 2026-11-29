// Live-run "unconfirmed" regressions: Greenhouse e-mailed security code (human relay), confirmation by ack
// e-mail, and the repair of the unconfirmed rows (migration 6).
import { describe, it, expect, beforeEach } from "vitest";
import { freshEnv } from "./helpers.js";
import { kvGet, now, type DB } from "../src/db/index.js";
import { requestVerificationCode } from "../src/notify/verifyRelay.js";
import type { FetchLike } from "../src/notify/telegram.js";
import { processInbox } from "../src/mail/track.js";
import { FakeLlm, mail } from "./mail/fakeLlm.js";

const secrets = { token: "123456789:AAH-secretTokenValue_abcdefghijklmnopq", chatId: "42" }; // secret-scan:allow
let db: DB;
beforeEach(() => ({ db } = freshEnv()));

describe("verification relay (Telegram)", () => {
  it("asks the founder, takes the code he types to the bot, clears the pending request", async () => {
    const sent: string[] = [];
    let polls = 0;
    const f: FetchLike = async (url, init) => {
      const body = JSON.parse(init?.body ?? "{}");
      if (url.endsWith("/getUpdates")) {
        polls++;
        const result = polls === 1 ? [] : [{ update_id: 7, message: { text: "Nebius ab12cd34", chat: { id: 42, type: "private" }, from: { id: 42, is_bot: false } } }];
        return { ok: true, status: 200, json: async () => ({ ok: true, result }) };
      }
      sent.push(body.text);
      return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) };
    };
    const code = await requestVerificationCode(db, { company: "Nebius", title: "Senior Fullstack Engineer" }, { secrets, fetch: f, sleep: async () => undefined, timeoutMs: 60_000 });
    expect(code).toBe("ab12cd34");
    expect(sent[0]).toContain("Nebius - Senior Fullstack Engineer: Gmail-ə gələn 8 simvollu kodu bura yazın");
    expect(sent[1]).toBe("Nebius: kod qəbul edildi, göndərilir.");
    expect(sent[0]).not.toMatch(/[—–]/);
    expect(kvGet(db, "verify_pending")).toBe("[]");
  });

  it("no reply before the deadline -> null; no Telegram config -> null without waiting", async () => {
    let t = 0;
    const f: FetchLike = async (url) => ({ ok: true, status: 200, json: async () => ({ ok: true, result: url.endsWith("/getUpdates") ? [] : {} }) });
    const code = await requestVerificationCode(db, { company: "X", title: "Y" }, { secrets, fetch: f, now: () => (t += 30_000), sleep: async () => undefined, timeoutMs: 600_000 });
    expect(code).toBeNull();
    expect(await requestVerificationCode(db, { company: "X", title: "Y" }, { secrets: null })).toBeNull();
  });
});

describe("founder replies '<Company> <code>'", () => {
  it("matches the pending request by company (fuzzy), or a bare code when only one is pending", async () => {
    const { matchCodeReply } = await import("../src/notify/verifyRelay.js");
    const p = [{ id: "a", company: "Bitwarden, Inc.", title: "x", at: "" }, { id: "b", company: "SimScale GmbH", title: "y", at: "" }];
    expect(matchCodeReply("Bitwarden 55780124", p)).toEqual({ item: p[0], code: "55780124" });
    expect(matchCodeReply("simscale: AB12CD34", p)).toEqual({ item: p[1], code: "AB12CD34" });
    expect("error" in matchCodeReply("55780124", p)).toBe(true); // two pending: company needed
    expect(matchCodeReply("5578 0124", [p[0]])).toEqual({ item: p[0], code: "55780124" });
    expect("error" in matchCodeReply("Acme 55780124", p)).toBe(true);
    expect("error" in matchCodeReply("hello", [])).toBe(true);
  });
});

describe("inbox: ack e-mail confirms an unconfirmed application; security-code mail is ignored", () => {
  it("'Thank you for applying' marks the unconfirmed application submitted", async () => {
    const id = Number(db.prepare("INSERT INTO applications(company_norm, role_norm, method, status, created_at, updated_at) VALUES ('globex','engineer','ats','unconfirmed',?,?)").run(now(), now()).lastInsertRowid);
    const llm = new FakeLlm(() => ({ cls: "auto_ack", confidence: 0.9, summary: "ack", optOut: false }));
    await processInbox(db, llm, { fetcher: async () => [mail({ messageId: "<a1>", from: "no-reply@ashbyhq.com", fromDomain: "ashbyhq.com", subject: "Thanks for applying to Globex", text: "We have received your application." })] });
    expect((db.prepare("SELECT status FROM applications WHERE id = ?").get(id) as { status: string }).status).toBe("submitted");
  });
  it("'Security code for your application to Globex' never touches the application", async () => {
    const id = Number(db.prepare("INSERT INTO applications(company_norm, role_norm, method, status, created_at, updated_at) VALUES ('globex','engineer','ats','unconfirmed',?,?)").run(now(), now()).lastInsertRowid);
    const llm = new FakeLlm(() => { throw new Error("must not classify"); });
    const r = await processInbox(db, llm, { fetcher: async () => [mail({ messageId: "<c1>", from: "no-reply@us.greenhouse-mail.io", fromDomain: "us.greenhouse-mail.io", subject: "Security code for your application to Globex", text: "Your code is ABCD1234" })] });
    expect(r.replies).toBe(0);
    expect(llm.calls).toHaveLength(0);
    expect((db.prepare("SELECT status FROM applications WHERE id = ?").get(id) as { status: string }).status).toBe("unconfirmed");
  });
});

describe("migration 6: unconfirmed rows", () => {
  it("acked -> submitted; the rest requeued once (superseded + job scored)", async () => {
    const { MIGRATIONS } = await import("../src/db/schema.js");
    const Database = (await import("better-sqlite3")).default;
    const raw = new Database(":memory:");
    for (let i = 0; i < 5; i++) raw.exec(MIGRATIONS[i]);
    const t = new Date().toISOString();
    for (const id of [1, 2]) {
      raw.prepare("INSERT INTO jobs(id, key, dedupe_key, source, source_id, title, company, company_norm, role_norm, url, first_seen_at, last_seen_at, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?, 'applied')")
        .run(id, `k${id}`, `d${id}`, "ashby", String(id), "Engineer", `Co${id}`, `co${id}`, "engineer", `https://x/${id}`, t, t);
      raw.prepare("INSERT INTO applications(id, job_id, company_norm, role_norm, method, status, created_at, updated_at) VALUES (?,?,?,?,'ats','unconfirmed',?,?)").run(id, id, `co${id}`, "engineer", t, t);
    }
    raw.prepare("INSERT INTO emails(message_id, from_addr, from_domain, subject, snippet, received_at, classification, application_id, created_at) VALUES ('<m1>','x@co1.com','co1.com','Thanks for applying','',?,'auto_ack',1,?)").run(t, t); // secret-scan:allow (fake test addresses)
    // old code linked the Greenhouse security-code mail as an "ack": it must not count as proof
    raw.prepare("INSERT INTO emails(message_id, from_addr, from_domain, subject, snippet, received_at, classification, application_id, created_at) VALUES ('<m2>','n@us.greenhouse-mail.io','us.greenhouse-mail.io','Security code for your application to Co2','',?,'auto_ack',2,?)").run(t, t); // secret-scan:allow (fake test addresses)
    raw.exec(MIGRATIONS[5]); // migration 6
    const st = (sql: string, id: number) => (raw.prepare(sql).get(id) as { status: string }).status;
    expect(st("SELECT status FROM applications WHERE id = ?", 1)).toBe("submitted");
    expect(st("SELECT status FROM jobs WHERE id = ?", 1)).toBe("applied");
    expect(st("SELECT status FROM applications WHERE id = ?", 2)).toBe("superseded");
    expect(st("SELECT status FROM jobs WHERE id = ?", 2)).toBe("scored");
  });
});
