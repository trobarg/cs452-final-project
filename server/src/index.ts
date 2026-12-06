import { mkdirSync } from "node:fs";
import { config } from "./config.ts";
import { openDatabase } from "./db.ts";
import { buildApp } from "./app.ts";
import { GoogleAuth } from "./google/auth.ts";
import { SyncService } from "./sync/sync.ts";
import { ClaudeExtractor } from "./extract/claude.ts";
import { ExtractionService } from "./extract/extraction.ts";

mkdirSync(config.imagesDir, { recursive: true });
const db = openDatabase(config.dbPath, config.migrationsDir);
const google = new GoogleAuth(config.google);
// Without an API key, sync still runs; chunks just wait for extraction.
const extraction = config.anthropic.configured
  ? new ExtractionService(db, new ClaudeExtractor({ model: config.anthropic.extractionModel }))
  : undefined;
const sync = new SyncService(db, google, extraction);
const app = buildApp(db, { google, sync, extractionEnabled: Boolean(extraction) });

const shutdown = async () => {
  await app.close();
  db.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await app.listen({ host: config.host, port: config.port });
