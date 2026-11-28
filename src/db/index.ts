import Database from "better-sqlite3";
import { MIGRATIONS } from "./schema.js";
import { paths, ensureDataDirs } from "../config/paths.js";

export type DB = Database.Database;

let shared: DB | null = null;

export function openDb(file = paths.db): DB {
  if (file !== ":memory:") ensureDataDirs();
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  migrate(db);
  return db;
}

export function getDb(): DB {
  shared ??= openDb();
  return shared;
}

/** For tests. */
export function setDb(db: DB | null): void {
  shared = db;
}

export function migrate(db: DB): void {
  const v = db.pragma("user_version", { simple: true }) as number;
  for (let i = v; i < MIGRATIONS.length; i++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[i]);
      db.pragma(`user_version = ${i + 1}`);
    })();
  }
}

export const now = () => new Date().toISOString();

export function kvGet(db: DB, key: string): string | null {
  const r = db.prepare("SELECT value FROM kv WHERE key = ?").get(key) as { value: string } | undefined;
  return r?.value ?? null;
}
export function kvSet(db: DB, key: string, value: string): void {
  db.prepare("INSERT INTO kv(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
}
