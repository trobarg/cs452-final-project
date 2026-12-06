import { existsSync } from "node:fs";
import path from "node:path";

export const projectRoot = path.resolve(import.meta.dirname, "..", "..");

// Load secrets (API keys) from .env if it exists. Never logged.
const envFile = path.join(projectRoot, ".env");
if (existsSync(envFile)) {
  process.loadEnvFile(envFile);
}

const dataDir = path.resolve(process.env.DATA_DIR ?? path.join(projectRoot, "data"));

export const config = {
  // Bind to loopback only: this is a single-user local app.
  host: "127.0.0.1",
  port: Number(process.env.API_PORT ?? 3001),
  dataDir,
  dbPath: path.join(dataDir, "app.db"),
  imagesDir: path.join(dataDir, "images"),
  migrationsDir: path.join(projectRoot, "server", "migrations"),
};
