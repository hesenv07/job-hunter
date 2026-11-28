import type { DB } from "../db/index.js";
import { now } from "../db/index.js";

/** Append-only audit trail of every side-effecting (or would-be) action. */
export function audit(
  db: DB,
  action: string,
  opts: { runId?: number | null; target?: string | null; dryRun?: boolean; detail?: Record<string, unknown> } = {},
): void {
  db.prepare("INSERT INTO audit(ts, run_id, action, target, dry_run, detail_json) VALUES (?,?,?,?,?,?)").run(
    now(),
    opts.runId ?? null,
    action,
    opts.target ?? null,
    opts.dryRun ? 1 : 0,
    JSON.stringify(opts.detail ?? {}),
  );
}
