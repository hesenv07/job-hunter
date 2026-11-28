import type { DB } from "../db/index.js";
import { getDb, kvGet, kvSet } from "../db/index.js";
import { log } from "../core/log.js";
import { escapeHtml, getTelegramSecrets, sendTelegram, telegramApi, redactToken, type FetchLike, type TgSecrets } from "./telegram.js";

export const COMMANDS = ["status", "pause", "resume", "today"] as const;
export type BotCommand = (typeof COMMANDS)[number];
/** Handlers return Telegram-HTML text (already escaped) to reply with. */
export type BotHandlers = Record<BotCommand, () => Promise<string> | string>;

interface Update {
  update_id: number;
  message?: { text?: string; chat?: { id?: number; type?: string }; from?: { id?: number; is_bot?: boolean } };
}

export function parseCommand(text: string | undefined): BotCommand | null {
  const m = (text ?? "").trim().match(/^\/(status|pause|resume|today)(?:@\w+)?$/i);
  return m ? (m[1].toLowerCase() as BotCommand) : null;
}

export interface PollOpts {
  fetch?: FetchLike;
  secrets?: TgSecrets | null;
  /** Long-poll seconds (0 in tests). */
  timeoutSec?: number;
}

/** One getUpdates iteration. Returns the commands that were executed. Ignores everything else silently. */
export async function pollOnce(db: DB, handlers: BotHandlers, opts: PollOpts = {}): Promise<BotCommand[]> {
  const s = opts.secrets === undefined ? getTelegramSecrets() : opts.secrets;
  if (!s) return [];
  const offset = Number(kvGet(db, "tg_offset") ?? "0") || 0;
  const timeout = opts.timeoutSec ?? 25;
  const updates = await telegramApi<Update[]>("getUpdates", { offset, timeout, allowed_updates: ["message"] }, { token: s.token, fetch: opts.fetch, timeoutMs: (timeout + 10) * 1000 });
  const ran: BotCommand[] = [];
  for (const u of updates ?? []) {
    kvSet(db, "tg_offset", String(u.update_id + 1)); // advance first: a crashing handler must not loop forever
    const m = u.message;
    const chatId = m?.chat?.id;
    if (!m || m.chat?.type !== "private" || chatId === undefined || String(chatId) !== s.chatId || m.from?.is_bot) continue;
    const cmd = parseCommand(m.text);
    if (!cmd) continue;
    let reply: string;
    try {
      reply = await handlers[cmd]();
    } catch (e) {
      log.warn(`bot command ${cmd} failed: ${redactToken((e as Error).message, s.token)}`);
      reply = escapeHtml("Xəta baş verdi, əmr icra olunmadı.");
    }
    await sendTelegram(reply, { fetch: opts.fetch, secrets: s, force: true });
    ran.push(cmd);
  }
  return ran;
}

/** Long-running loop. Stops when the signal aborts. Errors back off and never log the token. */
export async function pollCommands(handlers: BotHandlers, opts: PollOpts & { db?: DB; signal?: AbortSignal } = {}): Promise<void> {
  const db = opts.db ?? getDb();
  while (!opts.signal?.aborted) {
    try {
      await pollOnce(db, handlers, opts);
    } catch (e) {
      log.warn(`telegram poll error: ${(e as Error).message}`);
      await new Promise((r) => setTimeout(r, 15_000));
    }
  }
}
