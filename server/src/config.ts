import { existsSync } from "node:fs";
import path from "node:path";

export const projectRoot = path.resolve(import.meta.dirname, "..", "..");

// Load secrets (API keys) from .env if it exists. Never logged.
const envFile = path.join(projectRoot, ".env");
if (existsSync(envFile)) {
  process.loadEnvFile(envFile);
}

const dataDir = path.resolve(process.env.DATA_DIR ?? path.join(projectRoot, "data"));
const host = "127.0.0.1";
const port = Number(process.env.API_PORT ?? 3001);

export const config = {
  // Bind to loopback only: this is a single-user local app.
  host,
  port,
  dataDir,
  dbPath: path.join(dataDir, "app.db"),
  imagesDir: path.join(dataDir, "images"),
  migrationsDir: path.join(projectRoot, "server", "migrations"),
  anthropic: {
    // The SDK reads ANTHROPIC_API_KEY itself; this only records whether it's set.
    configured: Boolean(process.env.ANTHROPIC_API_KEY?.trim()),
    extractionModel: process.env.EXTRACTION_MODEL ?? "claude-opus-5-5",
  },
  google: {
    clientFile: path.join(projectRoot, "credentials", "google-oauth-client.json"),
    tokenFile: path.join(dataDir, "google-token.json"),
    // Desktop OAuth clients accept any loopback address, so no console setup is needed for this.
    redirectUri: `http://${host}:${port}/api/google/callback`,
  },
};
