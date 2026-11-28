import { describe, it, expect, beforeEach } from "vitest";
import { freshEnv } from "../helpers.js";
import { saveSettings } from "../../src/config/settings.js";
import { sendTelegram, splitMessage, escapeHtml, redactToken, telegramApi, type FetchLike } from "../../src/notify/telegram.js";
import { buildNotifyScript, escapeAppleScript, notify } from "../../src/notify/macos.js";

const TOKEN = "123456789:AAH-secretTokenValue_abcdefghijklmnopq"; // secret-scan:allow
const secrets = { token: TOKEN, chatId: "42" }; // secret-scan:allow

beforeEach(() => { freshEnv(); });

function okFetch() {
  const calls: { url: string; body: any }[] = [];
  const f: FetchLike = async (url, init) => {
    calls.push({ url, body: JSON.parse(init?.body ?? "{}") });
    return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) };
  };
  return { f, calls };
}

describe("splitMessage", () => {
  it("keeps short text whole", () => expect(splitMessage("a\nb")).toEqual(["a\nb"]));
  it("splits on line boundaries at <= 4000 chars (under Telegram's 4096)", () => {
    const text = Array.from({ length: 100 }, (_, i) => `${String(i).padStart(3, "0")} ${"x".repeat(96)}`).join("\n"); // ~9.9k
    const chunks = splitMessage(text);
    expect(chunks.length).toBe(3);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(4000);
    expect(chunks.join("\n")).toBe(text);
    for (const c of chunks) expect(c.split("\n").every((l) => l.length === 100)).toBe(true); // no line cut
  });
  it("hard-splits an over-long single line", () => {
    const chunks = splitMessage("y".repeat(9000));
    expect(chunks.map((c) => c.length)).toEqual([4000, 4000, 1000]);
  });
});

describe("escapeHtml", () => {
  it("escapes markup", () => expect(escapeHtml(`<b>&"x"</b>`)).toBe("&lt;b&gt;&amp;&quot;x&quot;&lt;/b&gt;"));
});

describe("sendTelegram", () => {
  it("sends HTML chunks only to the stored chat with previews disabled", async () => {
    const { f, calls } = okFetch();
    const n = await sendTelegram(Array.from({ length: 120 }, () => "z".repeat(99)).join("\n"), { fetch: f, secrets, force: true });
    expect(n).toBe(calls.length);
    expect(n).toBeGreaterThan(1);
    for (const c of calls) {
      expect(c.url).toBe(`https://api.telegram.org/bot${TOKEN}/sendMessage`);
      expect(c.body).toMatchObject({ chat_id: "42", parse_mode: "HTML", disable_web_page_preview: true });
      expect(c.body.text.length).toBeLessThanOrEqual(4000);
    }
  });
  it("does nothing when not configured or disabled in settings", async () => {
    const { f, calls } = okFetch();
    expect(await sendTelegram("x", { fetch: f, secrets: null, force: true })).toBe(0);
    saveSettings({ telegramEnabled: false });
    expect(await sendTelegram("x", { fetch: f, secrets })).toBe(0);
    expect(calls).toHaveLength(0);
  });
  it("token never appears in thrown errors (HTTP error, network error)", async () => {
    const httpErr: FetchLike = async () => ({ ok: false, status: 401, json: async () => ({ ok: false, description: `Unauthorized for bot${TOKEN}` }) });
    const netErr: FetchLike = async (url) => { throw new Error(`fetch failed: GET ${url} ECONNRESET`); };
    for (const f of [httpErr, netErr]) {
      let msg = "";
      try { await sendTelegram("hi", { fetch: f, secrets, force: true }); } catch (e) { msg = `${(e as Error).message}\n${(e as Error).stack}\n${JSON.stringify(e)}`; }
      expect(msg).not.toBe("");
      expect(msg).not.toContain(TOKEN);
      expect(msg).not.toContain("AAH-secret");
    }
  });
  it("redactToken scrubs token-shaped strings even when the token is unknown", () => {
    expect(redactToken(`GET https://api.telegram.org/bot${TOKEN}/getUpdates`)).not.toContain("AAH-secret");
  });
  it("telegramApi rejects ok:false", async () => {
    const f: FetchLike = async () => ({ ok: true, status: 200, json: async () => ({ ok: false, description: "bad" }) });
    await expect(telegramApi("x", {}, { token: TOKEN, fetch: f })).rejects.toThrow(/bad/);
  });
});

describe("macOS notify", () => {
  it("escapes AppleScript quotes, backslashes and control chars", () => {
    expect(escapeAppleScript('a"b\\c\nd')).toBe('a\\"b\\\\c d');
    const s = buildNotifyScript('Tit"le', 'x" & do shell script "rm -rf /" & "');
    expect(s).toBe('display notification "x\\" & do shell script \\"rm -rf /\\" & \\"" with title "Tit\\"le"');
  });
  it("never throws, even if the runner does", () => {
    const prev = process.env.VITEST;
    delete process.env.VITEST;
    try { expect(() => notify("t", "x", () => { throw new Error("boom"); })).not.toThrow(); } finally { process.env.VITEST = prev; }
  });
});
