import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * All runtime state lives OUTSIDE the repo so it can never be committed and so launchd
 * can read it without Full Disk Access (~/Desktop is TCC-protected; Application Support is not).
 * Override with JOB_HUNTER_DATA (tests use a temp dir).
 */
export function dataDir(): string {
  return process.env.JOB_HUNTER_DATA || join(homedir(), "Library", "Application Support", "JobHunter", "data");
}

export const paths = {
  get root() { return dataDir(); },
  get db() { return join(dataDir(), "job-hunter.db"); },
  get cvDir() { return join(dataDir(), "cv"); },
  get facts() { return join(dataDir(), "profile-facts.yaml"); },
  get settings() { return join(dataDir(), "settings.json"); },
  get screenshots() { return join(dataDir(), "screenshots"); },
  get logs() { return join(dataDir(), "logs"); },
  get letters() { return join(dataDir(), "letters"); },
  get summaries() { return join(dataDir(), "summaries"); },
  /** Kill switch: if this file exists nothing is submitted or sent and runs exit early. */
  get killSwitch() { return join(dataDir(), "KILL"); },
  get lock() { return join(dataDir(), "run.lock"); },
};

export function ensureDataDirs(): void {
  for (const d of [paths.root, paths.cvDir, paths.screenshots, paths.logs, paths.letters, paths.summaries]) {
    mkdirSync(d, { recursive: true, mode: 0o700 });
  }
}
