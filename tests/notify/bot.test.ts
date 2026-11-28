import { describe, it, expect, beforeEach } from "vitest";
import { freshEnv } from "../helpers.js";
import { kvGet, type DB } from "../../src/db/index.js";
import { pollOnce, parseCommand, type BotHandlers } from "../../src/notify/bot.js";
import type { FetchLike } from "../../src/notify/telegram.js";

const secrets = { token: "123456789:AAH-secretTokenValue_abcdefghijklmnopq", chatId: "42" }; // secret-scan:allow
let db: DB;
beforeEach(() => ({ db } = freshEnv()));

const msg = (id: number, text: string, chat = 42, type = "private") => ({ update_id: id, message: { text, chat: { id: chat, type }, from: { id: chat, is_bot: false } } });

function setup(updates: unknown[]) {
  const sent: { chat_id: string; text: string }[] = [];
  const getUpdatesBodies: any[] = [];
  const f: FetchLike = async (url, init) => {
    const body = JSON.parse(init?.body ?? "{}");
    if (url.endsWith("/getUpdates")) { getUpdatesBodies.push(body); return { ok: true, status: 200, json: async () => ({ ok: true, result: updates }) }; }
    sent.push(body);
    return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) };
  };
  const calls: string[] = [];
  const handlers: BotHandlers = {
    status: () => { calls.push("status"); return "OK status"; },
    pause: () => { calls.push("pause"); return "paused"; },
    resume: () => { calls.push("resume"); return "resumed"; },
    today: async () => { calls.push("today"); return "today <b>x</b>"; },
  };
  return { f, sent, calls, handlers, getUpdatesBodies };
}

describe("bot", () => {
  it("runs the four commands from the stored private chat and replies there", async () => {
    const s = setup([msg(10, "/status"), msg(11, "/pause"), msg(12, "/resume"), msg(13, "/today"), msg(14, "/status@JobHunterBot")]);
    const ran = await pollOnce(db, s.handlers, { fetch: s.f, secrets, timeoutSec: 0 });
    expect(ran).toEqual(["status", "pause", "resume", "today", "status"]);
    expect(s.sent.every((m) => m.chat_id === "42")).toBe(true);
    expect(s.sent[3].text).toBe("today <b>x</b>");
    expect(kvGet(db, "tg_offset")).toBe("15");
  });
  it("uses the stored offset on the next poll", async () => {
    const s = setup([msg(20, "/status")]);
    await pollOnce(db, s.handlers, { fetch: s.f, secrets, timeoutSec: 0 });
    await pollOnce(db, s.handlers, { fetch: s.f, secrets, timeoutSec: 0 });
    expect(s.getUpdatesBodies[1].offset).toBe(21);
  });
  it("ignores other chats, groups, bots and non-message updates (no reply at all)", async () => {
    const s = setup([
      msg(1, "/pause", 999),
      msg(2, "/pause", 42, "group"),
      msg(3, "/pause", -100123, "supergroup"),
      { update_id: 4, edited_message: { text: "/pause", chat: { id: 42, type: "private" } } },
      { update_id: 5, message: { text: "/pause", chat: { id: 42, type: "private" }, from: { id: 42, is_bot: true } } },
      { update_id: 6, channel_post: { text: "/pause" } },
    ]);
    const ran = await pollOnce(db, s.handlers, { fetch: s.f, secrets, timeoutSec: 0 });
    expect(ran).toEqual([]);
    expect(s.calls).toEqual([]);
    expect(s.sent).toEqual([]);
    expect(kvGet(db, "tg_offset")).toBe("7"); // still advanced
  });
  it("ignores unknown commands and free text without echoing", async () => {
    const s = setup([msg(1, "/start"), msg(2, "/delete_everything"), msg(3, "hello"), msg(4, "/status now please"), msg(5, "/pause extra")]);
    const ran = await pollOnce(db, s.handlers, { fetch: s.f, secrets, timeoutSec: 0 });
    expect(ran).toEqual([]);
    expect(s.sent).toEqual([]);
  });
  it("a failing handler replies with a generic error (no details) and the loop continues", async () => {
    const s = setup([msg(1, "/status"), msg(2, "/today")]);
    s.handlers.status = () => { throw new Error("secret detail " + secrets.token); };
    const ran = await pollOnce(db, s.handlers, { fetch: s.f, secrets, timeoutSec: 0 });
    expect(ran).toEqual(["status", "today"]);
    expect(s.sent[0].text).not.toContain("secret");
  });
  it("does nothing without Keychain secrets", async () => {
    const s = setup([msg(1, "/status")]);
    expect(await pollOnce(db, s.handlers, { fetch: s.f, secrets: null })).toEqual([]);
    expect(s.getUpdatesBodies).toHaveLength(0);
  });
  it("parseCommand is strict", () => {
    expect(parseCommand("/STATUS")).toBe("status");
    expect(parseCommand("/status; rm")).toBeNull();
    expect(parseCommand(undefined)).toBeNull();
  });
});
