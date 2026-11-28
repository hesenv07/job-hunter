import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { LlmClient, LlmRequest } from "./types.js";
import { LlmError } from "./types.js";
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
  constructor(private opts: { fastModel?: string; smartModel?: string; retries?: number } = {}) {}

  async json<T>(req: LlmRequest): Promise<T> {
    const retries = this.opts.retries ?? 2;
    let last: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        return await this.once<T>(req);
      } catch (e) {
        last = e;
        await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      }
    }
    throw new LlmError(`claude cli failed after ${retries + 1} attempts: ${(last as Error)?.message}`);
  }

  private once<T>(req: LlmRequest): Promise<T> {
    const model = req.tier === "smart" ? this.opts.smartModel ?? "opus" : this.opts.fastModel ?? "sonnet";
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
          if (parsed.is_error || code !== 0) return reject(new LlmError(`cli error ${code}: ${(parsed.result ?? err).slice(0, 300)}`));
          const value = parsed.structured_output ?? JSON.parse(parsed.result ?? "null");
          if (value === null || value === undefined) return reject(new LlmError("empty structured output"));
          resolve(value as T);
        } catch (e) {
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
export function getLlm(): LlmClient {
  client ??= new ClaudeCliClient();
  return client;
}
export function setLlm(c: LlmClient | null): void {
  client = c;
}
