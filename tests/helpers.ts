import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, setDb, type DB } from "../src/db/index.js";

/** Fresh isolated data dir + DB for a test. Never touches the real Application Support dir. */
export function freshEnv(): { dir: string; db: DB } {
  const dir = mkdtempSync(join(tmpdir(), "jh-test-"));
  process.env.JOB_HUNTER_DATA = dir;
  const db = openDb(join(dir, "test.db"));
  setDb(db);
  return { dir, db };
}
