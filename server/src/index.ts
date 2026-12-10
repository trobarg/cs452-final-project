import { mkdirSync } from "node:fs";
import { config } from "./config.ts";
import { openDatabase } from "./db.ts";
import { buildApp } from "./app.ts";
import { GoogleAuth } from "./google/auth.ts";
import { SyncService } from "./sync/sync.ts";
import { ClaudeExtractor } from "./extract/claude.ts";
import { ExtractionService } from "./extract/extraction.ts";
import { ImageService } from "./images/images.ts";
import { ClaudeQueryWriter } from "./images/queries.ts";
import { BraveImageSource, OpenverseImageSource, openverseCategories, type ImageSource } from "./images/sources.ts";

mkdirSync(config.imagesDir, { recursive: true });
const db = openDatabase(config.dbPath, config.migrationsDir);
const google = new GoogleAuth(config.google);

// Without an Anthropic key, sync still runs; chunks just wait for extraction,
// and image searches need queries typed by hand.
const extraction = config.anthropic.configured
  ? new ExtractionService(db, new ClaudeExtractor({ model: config.anthropic.extractionModel }))
  : undefined;
const sync = new SyncService(db, google, extraction);

// Brave is added when its key is set. The key is only ever sent to Brave, in a
// request header, and never logged. Openverse needs no key but is off unless
// OPENVERSE turns it on (see openverseCategories).
const braveKey = process.env.BRAVE_API_KEY?.trim();
const openverse = openverseCategories(process.env.OPENVERSE);
const sources: ImageSource[] = [
  ...(braveKey ? [new BraveImageSource(braveKey)] : []),
  ...(openverse ? [new OpenverseImageSource(openverse)] : []),
];
const images = new ImageService(db, {
  dataDir: config.dataDir,
  sources,
  queries: config.anthropic.configured ? new ClaudeQueryWriter({ model: config.anthropic.extractionModel }) : undefined,
});

const app = buildApp(db, {
  google,
  sync,
  images,
  dataDir: config.dataDir,
  extractionEnabled: Boolean(extraction),
  imageSources: sources.map((s) => s.name),
});

const removed = images.removeOrphanFiles();
if (removed > 0) app.log.info(`Removed ${removed} image file(s) no longer used by any entry.`);

const shutdown = async () => {
  await app.close();
  db.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await app.listen({ host: config.host, port: config.port });
