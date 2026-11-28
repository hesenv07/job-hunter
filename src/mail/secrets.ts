import { execFileSync } from "node:child_process";
import { userInfo } from "node:os";

/** Read a generic password from the macOS Keychain. execFile (no shell), never logs, null on any failure. */
export function readKeychain(service: string, account: string): string | null {
  if (!service || !account) return null;
  try {
    const out = execFileSync("/usr/bin/security", ["find-generic-password", "-s", service, "-a", account, "-w"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 10_000,
    });
    const v = out.replace(/\r?\n$/, "");
    return v.length ? v : null;
  } catch {
    return null;
  }
}

/** Gmail App Password (16 chars, Google shows it with spaces; we strip them). */
export function getGmailAppPassword(address: string): string | null {
  const v = readKeychain("job-hunter-gmail", address);
  return v ? v.replace(/\s+/g, "") : null;
}

export function currentUser(): string {
  return process.env.USER || userInfo().username;
}
