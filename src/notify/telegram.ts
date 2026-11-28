import { currentUser, readKeychain } from "../mail/secrets.js";
import { loadSettings } from "../config/settings.js";

export const TOKEN_SERVICE = "company.JOBHUNTER_TG_TOKEN";
export const CHAT_SERVICE = "company.JOBHUNTER_TG_CHAT_ID";
const MAX_CHUNK = 4000;

export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text?(): Promise<string> }>;

export interface TgSecrets { token: string; chatId: string }

export class TelegramError extends Error {}

/** Dedicated Job Hunter bot only. No fallback to any other bot. */
export function getTelegramSecrets(): TgSecrets | null {
  const user = currentUser();
  const token = readKeychain(TOKEN_SERVICE, user);
  const chatId = readKeychain(CHAT_SERVICE, user);
  return token && chatId ? { token, chatId } : null;
}

/** True when both Keychain items exist (values are never exposed). */
export function hasTelegramConfig(): boolean {
  return getTelegramSecrets() !== null;
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Removes the token (and anything shaped like a bot token / bot URL) from a string. */
export function redactToken(s: string, token?: string): string {
  let out = s;
  if (token) out = out.split(token).join("[REDACTED]");
  return out.replace(/bot\d{5,}:[A-Za-z0-9_-]{20,}/g, "bot[REDACTED]").replace(/\d{8,}:[A-Za-z0-9_-]{30,}/g, "[REDACTED]");
}

/** Splits on line boundaries into chunks of at most `max` chars (hard-splits over-long lines). */
export function splitMessage(text: string, max = MAX_CHUNK): string[] {
  const chunks: string[] = [];
  let cur = "";
  const flush = () => { if (cur) { chunks.push(cur); cur = ""; } };
  for (const line of text.split("\n")) {
    let rest = line;
    while (rest.length > max) {
      flush();
      chunks.push(rest.slice(0, max));
      rest = rest.slice(max);
    }
    if (cur.length + rest.length + (cur ? 1 : 0) > max) flush();
    cur = cur ? `${cur}\n${rest}` : rest;
  }
  flush();
  return chunks.length ? chunks : [""];
}

/** Low-level Bot API call. All failures are rethrown as TelegramError with the token scrubbed. */
export async function telegramApi<T = unknown>(
  method: string,
  body: Record<string, unknown>,
  opts: { token: string; fetch?: FetchLike; timeoutMs?: number },
): Promise<T> {
  const f: FetchLike = opts.fetch ?? ((url, init) => fetch(url, init as RequestInit) as ReturnType<FetchLike>);
  let status = 0;
  type Payload = { ok?: boolean; result?: unknown; description?: string };
  let payload: Payload | null = null as Payload | null;
  try {
    const res = await f(`https://api.telegram.org/bot${opts.token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
    });
    status = res.status;
    payload = (await res.json()) as Payload;
  } catch (e) {
    throw new TelegramError(redactToken(`telegram ${method} request failed: ${(e as Error).message ?? "error"}`, opts.token));
  }
  if (!payload?.ok) throw new TelegramError(redactToken(`telegram ${method} failed (${status}): ${payload?.description ?? "unknown"}`, opts.token));
  return payload.result as T;
}

export interface SendOpts {
  fetch?: FetchLike;
  secrets?: TgSecrets | null;
  /** Ignore settings.telegramEnabled (used by the setup test message). */
  force?: boolean;
}

/** Sends HTML text to the stored chat only. Returns the number of chunks sent (0 when disabled / not configured). */
export async function sendTelegram(textHtml: string, opts: SendOpts = {}): Promise<number> {
  if (!opts.force) {
    try { if (!loadSettings().telegramEnabled) return 0; } catch { return 0; }
  }
  const s = opts.secrets === undefined ? getTelegramSecrets() : opts.secrets;
  if (!s) return 0;
  let n = 0;
  for (const chunk of splitMessage(textHtml)) {
    await telegramApi("sendMessage", { chat_id: s.chatId, text: chunk, parse_mode: "HTML", disable_web_page_preview: true }, { token: s.token, fetch: opts.fetch });
    n++;
  }
  return n;
}
