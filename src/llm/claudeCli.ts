import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { LlmClient, LlmRequest } from "./types.js";
import { LlmError, BudgetExceededError } from "./types.js";
import type { Usage } from "./usage.js";

export interface LlmHooks {
  /** Throw BudgetExceededError to stop LLM work for the day. */
  beforeCall?: (stage: string) => void;
  onUsage?: (stage: string, model: string, usage: Usage, ok: boolean) => void;
}

/** Opus is never used by this app (token cost); anything else passes through. */
export function safeModel(m: string | undefined, fallback: string): string {
  const v = (m ?? "").trim();
  return !v || /opus/i.test(v) ? fallback : v;
}
import { DATA_RULES } from "./untrusted.js";

/** Locate the claude binary even under launchd's minimal PATH. */
export function findClaude(): string {
  const candidates = [
    process.env.CLAUDE_BIN,
    join(homedir(), ".local/bin/claude"),
    join(homedir(), ".claude/local/claude"),
    "/opt/homebrew/bin/claude",
    "/usr/local/bin/claude",
  ].filter(Boolean) as string[];
  for (const c of candidates) if (existsSync(c)) return c;
  return "claude";
}

interface CliResult { is_error?: boolean; result?: string; structured_output?: unknown; subtype?: string }

/**
 * Claude Max via headless CLI. ANTHROPIC_API_KEY is removed from the child env so it can
 * never bill the API; no tools, no MCP, no settings, no session persistence.
 */
export class ClaudeCliClient implements LlmClient {
  readonly name = "claude-cli";
  constructor(private opts: { fastModel?: string; smartModel?: string; retries?: number; hooks?: LlmHooks } = {}) {}

  model(tier: LlmRequest["tier"]): string {
    return tier === "smart" ? safeModel(this.opts.smartModel, "sonnet") : safeModel(this.opts.fastModel, "haiku");
  }

  async json<T>(req: LlmRequest): Promise<T> {
    const retries = this.opts.retries ?? 1;
    let last: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      this.opts.hooks?.beforeCall?.(req.stage ?? "other");
      try {
        return await this.once<T>(req);
      } catch (e) {
        if (e instanceof BudgetExceededError) throw e;
        last = e;
        await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      }
    }
    throw new LlmError(`claude cli failed after ${retries + 1} attempts: ${(last as Error)?.message}`);
  }

  private once<T>(req: LlmRequest): Promise<T> {
    const model = this.model(req.tier);
    const stage = req.stage ?? "other";
    const report = (raw: { usage?: Record<string, number> } | null, outText: string, ok: boolean) => {
      const u = raw?.usage;
      const usage: Usage = u && typeof u.input_tokens === "number"
        ? { input: u.input_tokens ?? 0, output: u.output_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0, cacheCreation: u.cache_creation_input_tokens ?? 0, estimated: false }
        : { input: Math.ceil((req.system.length + req.prompt.length + JSON.stringify(req.schema).length) / 4), output: Math.ceil(outText.length / 4), cacheRead: 0, cacheCreation: 0, estimated: true };
      try { this.opts.hooks?.onUsage?.(stage, model, usage, ok); } catch { /* accounting must not break a run */ }
    };
    const args = [
      "-p",
      "--output-format", "json",
      "--model", model,
      "--tools", "",
      "--strict-mcp-config",
      "--setting-sources", "",
      "--no-session-persistence",
      "--system-prompt", `${req.system}\n\n${DATA_RULES}`,
      "--json-schema", JSON.stringify(req.schema),
    ];
    const env = { ...process.env };
    delete env.ANTHROPIC_API_KEY;
    delete env.ANTHROPIC_AUTH_TOKEN;
    // Token budget: no extended thinking for bulk/classification work; a small budget for writing.
    env.MAX_THINKING_TOKENS = req.tier === "smart" ? "2048" : "0";
    env.PATH = `${env.PATH ?? ""}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`;
    return new Promise<T>((resolve, reject) => {
      const child = spawn(findClaude(), args, { env, cwd: tmpdir(), stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      let err = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new LlmError("timeout")); }, req.timeoutMs ?? 180_000);
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (err += d));
      child.on("error", (e) => { clearTimeout(timer); reject(e); });
      child.on("close", (code) => {
        clearTimeout(timer);
        try {
          const parsed = JSON.parse(out) as CliResult;
          report(parsed as never, parsed.result ?? "", !(parsed.is_error || code !== 0));
          if (parsed.is_error || code !== 0) return reject(new LlmError(`cli error ${code}: ${(parsed.result ?? err).slice(0, 300)}`));
          const value = parsed.structured_output ?? JSON.parse(parsed.result ?? "null");
          if (value === null || value === undefined) return reject(new LlmError("empty structured output"));
          resolve(value as T);
        } catch (e) {
          report(null, out, false);
          reject(new LlmError(`bad cli output (code ${code}): ${String(e).slice(0, 200)} ${err.slice(0, 200)}`));
        }
      });
      child.stdin.end(req.prompt);
    });
  }
}

/** Deterministic fake for tests and offline dry runs. */
export class FakeLlm implements LlmClient {
  readonly name = "fake";
  calls: LlmRequest[] = [];
  constructor(private responder: (req: LlmRequest) => unknown) {}
  async json<T>(req: LlmRequest): Promise<T> {
    this.calls.push(req);
    return this.responder(req) as T;
  }
}

let client: LlmClient | null = null;
/** The app-wide client: models from settings (never Opus), usage recorded in the DB, daily budget enforced. */
export function getLlm(): LlmClient {
  if (client) return client;
  // lazy imports keep this module free of DB/config dependencies for tests
  const { getDb } = requireDb();
  const { loadSettings } = requireSettings();
  const s = loadSettings();
  client = new ClaudeCliClient({
    fastModel: s.models.fast,
    smartModel: s.models.smart,
    hooks: budgetHooks(() => getDb(), () => loadSettings().llmDailyTokenBudget),
  });
  return client;
}

import { getDb as _getDb } from "../db/index.js";
import { loadSettings as _loadSettings } from "../config/settings.js";
import { recordUsage, tokensToday } from "./usage.js";
const requireDb = () => ({ getDb: _getDb });
const requireSettings = () => ({ loadSettings: _loadSettings });

/** Stages that act on the founder's behalf (apply, outreach, replies) and the profile they depend on. */
export const ACTION_STAGES = new Set(["letter", "form_map", "form_answer", "email", "reply", "profile"]);
/** Share of the daily budget that discovery work (scoring, CV review) may use: the rest is apply's reserve. */
export const DISCOVERY_SHARE = 0.6;

/** Daily cap for a stage: action stages may use the whole budget, discovery stages only DISCOVERY_SHARE. */
export function stageCap(stage: string, budget: number): number {
  return ACTION_STAGES.has(stage) ? budget : Math.round(budget * DISCOVERY_SHARE);
}

export function budgetHooks(db: () => import("../db/index.js").DB, cap: () => number): LlmHooks {
  return {
    beforeCall: (stage) => {
      const c = cap();
      if (c > 0) {
        const used = tokensToday(db());
        const limit = stageCap(stage, c);
        if (used >= limit) throw new BudgetExceededError(used, limit);
      }
    },
    onUsage: (stage, model, usage, ok) => recordUsage(db(), stage, model, usage, ok),
  };
}
export function setLlm(c: LlmClient | null): void {
  client = c;
}
