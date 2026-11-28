import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { paths } from "../config/paths.js";

/** Redacts anything that looks like a secret before it reaches a log line. */
export function redact(s: string): string {
  return s
    .replace(/(pass(word)?|token|secret|authorization|api[_-]?key)(["'\s:=]+)[^\s"',}]+/gi, "$1$3[REDACTED]")
    .replace(/\b[a-z]{4} [a-z]{4} [a-z]{4} [a-z]{4}\b/g, "[REDACTED]");
}

function write(level: string, msg: string, extra?: unknown) {
  const line = `${new Date().toISOString()} ${level} ${redact(msg)}${extra === undefined ? "" : " " + redact(JSON.stringify(extra))}`;
  if (process.env.JOB_HUNTER_QUIET !== "1") (level === "ERROR" ? console.error : console.log)(line);
  try {
    mkdirSync(paths.logs, { recursive: true, mode: 0o700 });
    appendFileSync(join(paths.logs, `${new Date().toISOString().slice(0, 10)}.log`), line + "\n", { mode: 0o600 });
  } catch {
    /* logging must never crash a run */
  }
}

export const log = {
  info: (m: string, e?: unknown) => write("INFO", m, e),
  warn: (m: string, e?: unknown) => write("WARN", m, e),
  error: (m: string, e?: unknown) => write("ERROR", m, e),
};
