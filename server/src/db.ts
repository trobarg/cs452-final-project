import Database from "better-sqlite3";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

export type DB = Database.Database;

interface Migration {
  version: number;
  name: string;
  sql: string;
}

/** Reads migrations named like `001_initial_schema.sql`, in version order. */
export function loadMigrations(dir: string): Migration[] {
  return readdirSync(dir)
    .filter((file) => /^\d+_.+\.sql$/.test(file))
    .map((file) => ({
      version: Number.parseInt(file, 10),
      name: file,
      sql: readFileSync(path.join(dir, file), "utf8"),
    }))
    .sort((a, b) => a.version - b.version);
}

/**
 * Applies every migration newer than the database's `user_version`, each in
 * its own transaction, and returns the resulting schema version.
 */
export function migrate(db: DB, migrations: Migration[]): number {
  let current = db.pragma("user_version", { simple: true }) as number;
  for (const migration of migrations) {
    if (migration.version <= current) continue;
    db.transaction(() => {
      db.exec(migration.sql);
      db.pragma(`user_version = ${migration.version}`);
    })();
    current = migration.version;
  }
  return current;
}

/**
 * Opens (creating if needed) the SQLite database, applies connection settings
 * and runs migrations. Pass ":memory:" for tests.
 */
export function openDatabase(filename: string, migrationsDir: string): DB {
  const db = new Database(filename);
  // Foreign keys are off by default in SQLite and must be enabled per connection.
  db.pragma("foreign_keys = ON");
  // Wait instead of failing immediately if another connection holds a lock.
  db.pragma("busy_timeout = 5000");
  if (filename !== ":memory:") {
    // WAL lets the UI read while a sync is writing.
    db.pragma("journal_mode = WAL");
  }
  migrate(db, loadMigrations(migrationsDir));
  return db;
}
