import { mkdirSync } from "node:fs";
import { config } from "./config.ts";
import { openDatabase } from "./db.ts";
import { buildApp } from "./app.ts";
import { GoogleAuth } from "./google/auth.ts";
import { SyncService } from "./sync/sync.ts";

mkdirSync(config.imagesDir, { recursive: true });
const db = openDatabase(config.dbPath, config.migrationsDir);
const google = new GoogleAuth(config.google);
const sync = new SyncService(db, google);
const app = buildApp(db, { google, sync });

const shutdown = async () => {
  await app.close();
  db.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await app.listen({ host: config.host, port: config.port });
