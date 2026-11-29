import type { DB } from "../db/index.js";
import { kvGet, kvSet } from "../db/index.js";
import { normCompany } from "../core/normalize.js";
import { escapeHtml, getTelegramSecrets, sendTelegram, type FetchLike, type TgSecrets } from "./telegram.js";
import { pollOnce, type BotHandlers } from "./bot.js";

/**
 * Human-in-the-loop relay for e-mailed security codes (setting verificationRelay, default on).
 * The founder reads the code in Gmail himself and answers the bot with "<Company> <code>" (or just the code
 * when one request is pending). The app never reads the mailbox for it.
 * Pending requests live in kv "verify_pending" (JSON list), codes in kv "verify_code:<id>"; they are captured
 * by the dashboard's bot poller, or by this function's own short polls when no poller is running.
 */
export const VERIFY_PENDING = "verify_pending";
export const codeKey = (id: string) => `verify_code:${id}`;

export interface PendingCode { id: string; company: string; title: string; at: string }

export function listPending(db: DB): PendingCode[] {
  try { const v = JSON.parse(kvGet(db, VERIFY_PENDING) || "[]"); return Array.isArray(v) ? v : []; } catch { return []; }
}
function setPending(db: DB, list: PendingCode[]): void { kvSet(db, VERIFY_PENDING, JSON.stringify(list)); }

/** Loose company key: "Bitwarden, Inc." / "bitwarden.io" / "SimScale GmbH" -> "bitwarden" / "simscale". */
export function companyKey(s: string): string {
  return normCompany(s.toLowerCase().replace(/\.(io|com|ai|co|dev|app|net|org)\b/g, " ")).replace(/[^a-z0-9]/g, "");
}

/**
 * Parse a founder reply: "<Company> <code>" or a bare code. Returns the pending request it answers, or why not.
 * The code is the last token: 4-12 letters/digits (spaces or dashes inside a bare code are tolerated).
 */
export function matchCodeReply(text: string, pending: PendingCode[]): { item: PendingCode; code: string } | { error: string } {
  const t = (text ?? "").trim();
  if (!pending.length) return { error: "Gözləyən kod sorğusu yoxdur." };
  const bare = t.replace(/[\s-]/g, "");
  const m = t.match(/^(.*?)[\s:,]+([A-Za-z0-9]{4,12})$/s);
  const name = (m?.[1] ?? "").trim();
  if (!m || !name || /^[A-Za-z0-9]{4,12}$/.test(bare) && !/[A-Za-z]{2,}\s/.test(t)) {
    const code = /^[A-Za-z0-9]{4,12}$/.test(bare) ? bare : "";
    if (!code) return { error: "Kodu tanımadım. Format: <Şirkət> <kod>" };
    if (pending.length === 1) return { item: pending[0], code };
    return { error: `Bir neçə sorğu gözləyir (${pending.map((p) => p.company).join(", ")}). Format: <Şirkət> <kod>` };
  }
  const key = companyKey(name);
  const hits = pending.filter((p) => { const k = companyKey(p.company); return !!key && !!k && (k === key || k.startsWith(key) || key.startsWith(k)); });
  if (hits.length !== 1) return { error: hits.length ? `"${name}" bir neçə sorğuya uyğun gəlir.` : `"${name}" üçün gözləyən kod sorğusu yoxdur.` };
  return { item: hits[0], code: m[2] };
}

export interface RelayOpts {
  timeoutMs?: number;
  pollMs?: number;
  secrets?: TgSecrets | null;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const BUSY: BotHandlers = {
  status: () => "Müraciət gedir, kod gözlənilir.",
  pause: () => "Müraciət gedir, sonra yenidən yazın.",
  resume: () => "Müraciət gedir.",
  today: () => "Müraciət gedir, xülasə sonda gələcək.",
};

export async function requestVerificationCode(db: DB, job: { company: string; title: string }, opts: RelayOpts = {}): Promise<string | null> {
  const s = opts.secrets === undefined ? getTelegramSecrets() : opts.secrets;
  if (!s) return null;
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const id = `${now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  setPending(db, [...listPending(db), { id, company: job.company, title: job.title, at: new Date().toISOString() }]);
  let ownPoll: string | null = null;
  try {
    await sendTelegram(escapeHtml(`${job.company} - ${job.title}: Gmail-ə gələn 8 simvollu kodu bura yazın (cavab: "${job.company} KOD", 10 dəqiqə).`), { secrets: s, fetch: opts.fetch, force: true });
    const deadline = now() + (opts.timeoutMs ?? 600_000);
    while (now() < deadline) {
      const code = kvGet(db, codeKey(id));
      if (code) return code;
      const last = kvGet(db, "tg_poll_at");
      const lastMs = Date.parse(last ?? "");
      const othersPolling = last !== null && last !== ownPoll && Number.isFinite(lastMs) && Date.now() - lastMs < 60_000;
      if (!othersPolling) {
        // nobody else is polling the bot (or we are the poller): poll it ourselves (short long-poll)
        try { await pollOnce(db, BUSY, { secrets: s, fetch: opts.fetch, timeoutSec: 5 }); ownPoll = kvGet(db, "tg_poll_at"); }
        catch { await sleep(opts.pollMs ?? 3000); }
        await sleep(200);
      } else {
        await sleep(opts.pollMs ?? 3000);
      }
    }
    return kvGet(db, codeKey(id)) || null;
  } finally {
    setPending(db, listPending(db).filter((p) => p.id !== id));
  }
}

/** Tell the founder how the relayed application ended ("Bitwarden: göndərildi"). Never throws. */
export async function reportRelayOutcome(company: string, ok: boolean, reason?: string, opts: { secrets?: TgSecrets | null; fetch?: FetchLike } = {}): Promise<void> {
  const s = opts.secrets === undefined ? getTelegramSecrets() : opts.secrets;
  if (!s) return;
  const text = ok ? `${company}: göndərildi` : `${company}: göndərilmədi (${(reason ?? "xəta").slice(0, 160)})`;
  await sendTelegram(escapeHtml(text), { secrets: s, fetch: opts.fetch, force: true }).catch(() => 0);
}
