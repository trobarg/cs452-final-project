import { mkdirSync } from "node:fs";
import { config } from "./config.ts";
import { openDatabase } from "./db.ts";
import { buildApp } from "./app.ts";

mkdirSync(config.imagesDir, { recursive: true });
const db = openDatabase(config.dbPath, config.migrationsDir);
const app = buildApp(db);

const shutdown = async () => {
  await app.close();
  db.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await app.listen({ host: config.host, port: config.port });
