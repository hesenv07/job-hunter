import { execFile } from "node:child_process";

/** Escape a string for use inside an AppleScript double-quoted literal. */
export function escapeAppleScript(s: string): string {
  return s
    .replace(/[\u0000-\u001F\u007F]+/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .trim();
}

export function buildNotifyScript(title: string, text: string): string {
  return `display notification "${escapeAppleScript(text).slice(0, 240)}" with title "${escapeAppleScript(title).slice(0, 80)}"`;
}

/** Fire-and-forget macOS notification. Never throws. Disabled under tests (VITEST) and JOB_HUNTER_NO_NOTIFY=1. */
export function notify(title: string, text: string, run: (script: string) => void = defaultRun): void {
  try {
    if (process.env.VITEST || process.env.JOB_HUNTER_NO_NOTIFY === "1") return;
    run(buildNotifyScript(title, text));
  } catch {
    /* notifications are best-effort */
  }
}

function defaultRun(script: string): void {
  execFile("/usr/bin/osascript", ["-e", script], { timeout: 5000 }, () => {});
}
