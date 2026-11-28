import type { DB } from "../db/index.js";
import { now } from "../db/index.js";

export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
  estimated: boolean;
}

export function localDay(d = new Date()): string {
  const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return z.toISOString().slice(0, 10);
}

/** Tokens counted against the daily budget (cache reads are cheap: counted at 10%). */
export function billable(u: Pick<Usage, "input" | "output" | "cacheRead" | "cacheCreation">): number {
  return u.input + u.output + u.cacheCreation + Math.round(u.cacheRead * 0.1);
}

export function recordUsage(db: DB, stage: string, model: string, u: Usage, ok = true): void {
  db.prepare(
    "INSERT INTO llm_usage(ts, day, stage, model, input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens, estimated, ok) VALUES (?,?,?,?,?,?,?,?,?,?)",
  ).run(now(), localDay(), stage, model, u.input, u.output, u.cacheRead, u.cacheCreation, u.estimated ? 1 : 0, ok ? 1 : 0);
}

export function tokensToday(db: DB, day = localDay()): number {
  const r = db
    .prepare("SELECT COALESCE(SUM(input_tokens + output_tokens + cache_creation_tokens + cache_read_tokens / 10), 0) n FROM llm_usage WHERE day = ?")
    .get(day) as { n: number };
  return Math.round(r.n);
}

export interface UsageView {
  today: { day: string; total: number; budget: number; calls: number; byStage: Record<string, { calls: number; tokens: number }> };
  days: { day: string; total: number; calls: number }[];
}

export function usageView(db: DB, budget: number, days = 14): UsageView {
  const day = localDay();
  const rows = db
    .prepare("SELECT stage, COUNT(*) calls, SUM(input_tokens + output_tokens + cache_creation_tokens + cache_read_tokens / 10) tokens FROM llm_usage WHERE day = ? GROUP BY stage")
    .all(day) as { stage: string; calls: number; tokens: number }[];
  const byStage: UsageView["today"]["byStage"] = {};
  for (const r of rows) byStage[r.stage] = { calls: r.calls, tokens: Math.round(r.tokens) };
  const hist = db
    .prepare("SELECT day, COUNT(*) calls, SUM(input_tokens + output_tokens + cache_creation_tokens + cache_read_tokens / 10) total FROM llm_usage GROUP BY day ORDER BY day DESC LIMIT ?")
    .all(days) as { day: string; calls: number; total: number }[];
  return {
    today: { day, total: tokensToday(db, day), budget, calls: rows.reduce((s, r) => s + r.calls, 0), byStage },
    days: hist.map((h) => ({ day: h.day, calls: h.calls, total: Math.round(h.total) })),
  };
}

/** One Azerbaijani line for the Telegram/daily summary. */
export function usageLineAz(db: DB, budget: number): string {
  const v = usageView(db, budget, 1);
  const parts = Object.entries(v.today.byStage)
    .sort((a, b) => b[1].tokens - a[1].tokens)
    .map(([s, x]) => `${s} ${Math.round(x.tokens / 1000)}k`)
    .join(", ");
  return `AI token: ${Math.round(v.today.total / 1000)}k / ${Math.round(budget / 1000)}k (${v.today.calls} çağırış${parts ? `: ${parts}` : ""})`;
}

/** Simple, deterministic cache for LLM results keyed by content hash. */
export function cacheGet<T>(db: DB, key: string): T | null {
  const r = db.prepare("SELECT value FROM llm_cache WHERE key = ?").get(key) as { value: string } | undefined;
  return r ? (JSON.parse(r.value) as T) : null;
}
export function cachePut(db: DB, key: string, value: unknown): void {
  db.prepare("INSERT INTO llm_cache(key, value, created_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, created_at = excluded.created_at").run(key, JSON.stringify(value), now());
}
