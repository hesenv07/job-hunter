import { existsSync, writeFileSync, renameSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { paths } from "../config/paths.js";
import { loadSettings } from "../config/settings.js";

export class KilledError extends Error {
  constructor() { super("kill switch active"); }
}

/** True when the founder hit the kill switch (KILL file) or paused in settings. */
export function isHalted(): { halted: boolean; reason: string | null } {
  if (existsSync(paths.killSwitch)) return { halted: true, reason: "kill_switch" };
  try {
    if (loadSettings().paused) return { halted: true, reason: "paused" };
  } catch { /* corrupt settings => be safe */ return { halted: true, reason: "settings_error" }; }
  return { halted: false, reason: null };
}

/** Call immediately before every submit/send. Throws if halted. */
export function assertNotHalted(): void {
  if (isHalted().halted) throw new KilledError();
}

export function setKill(on: boolean): void {
  if (on) writeFileSync(paths.killSwitch, `killed ${new Date().toISOString()}\n`);
  else if (existsSync(paths.killSwitch)) {
    const trash = join(paths.root, ".trash");
    mkdirSync(trash, { recursive: true });
    renameSync(paths.killSwitch, join(trash, `KILL-${Date.now()}`));
  }
}
