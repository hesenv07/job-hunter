import { existsSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { paths } from "../config/paths.js";

/** Deletes local files older than `days` in a data sub-directory (logs, screenshots, summaries). */
export function pruneFiles(dir: string, days: number): number {
  if (!existsSync(dir)) return 0;
  const cutoff = Date.now() - days * 86_400_000;
  let n = 0;
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    try {
      const st = statSync(p);
      if (st.isFile() && st.mtimeMs < cutoff) { unlinkSync(p); n++; }
    } catch { /* ignore */ }
  }
  return n;
}

export function applyRetention(): { logs: number; screenshots: number; summaries: number } {
  return {
    logs: pruneFiles(paths.logs, 60),
    screenshots: pruneFiles(paths.screenshots, 180),
    summaries: pruneFiles(paths.summaries, 180),
  };
}
