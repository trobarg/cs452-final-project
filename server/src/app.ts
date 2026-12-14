import Fastify from "fastify";
import type { DB } from "./db.ts";
import { HttpError } from "./errors.ts";
import type { GoogleAuth } from "./google/auth.ts";
import { EntityService } from "./entities/entities.ts";
import { registerDocumentRoutes } from "./routes/documents.ts";
import { registerEntityRoutes } from "./routes/entities.ts";
import { registerImageRoutes } from "./routes/images.ts";
import { registerCampaignRoutes } from "./routes/campaigns.ts";
import { registerUndoRoutes } from "./routes/undo.ts";
import { UndoService } from "./undo/undo.ts";
import { FoundryExportService } from "./export/foundry.ts";
import type { ImageService } from "./images/images.ts";
import type { SyncService } from "./sync/sync.ts";

export interface Campaign {
  id: number;
  name: string;
  export_folder: string | null;
  /** How often an open app auto-syncs the campaign's active docs. */
  auto_sync_minutes: number;
  created_at: string;
}

/** Builds the HTTP API. Kept separate from index.ts so tests can use app.inject(). */
export function buildApp(
  db: DB,
  options: {
    logger?: boolean;
    google?: GoogleAuth;
    sync?: SyncService;
    images?: ImageService;
    /** Where kept image files live; needed for exporting them. */
    dataDir?: string;
    extractionEnabled?: boolean;
    imageSources?: string[];
  } = {},
) {
  const app = Fastify({ logger: options.logger === false ? false : { level: "info" } });
  const google = options.google;

  // Expected errors carry their own status and a message meant for the UI.
  // Anything else is logged and reported generically.
  app.setErrorHandler((err, request, reply) => {
    if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.message });
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) return reply.code(status).send({ error: (err as Error).message });
    request.log.error(err);
    return reply.code(500).send({ error: "Something went wrong. Check the server log for details." });
  });

  if (options.sync) registerDocumentRoutes(app, options.sync);
  const undo = new UndoService(db);
  registerEntityRoutes(app, new EntityService(db), undo);
  if (options.images) registerImageRoutes(app, options.images, undo);
  registerUndoRoutes(app, undo);
  registerCampaignRoutes(app, db, { exporter: new FoundryExportService(db, options.dataDir ?? ""), images: options.images });

  app.get("/api/health", async () => ({
    ok: true,
    schemaVersion: db.pragma("user_version", { simple: true }) as number,
    // Whether keys are configured (never the keys themselves).
    extractionEnabled: options.extractionEnabled ?? false,
    imageSources: options.imageSources ?? [],
  }));

  app.get("/api/campaigns", async () =>
    db.prepare("SELECT id, name, export_folder, auto_sync_minutes, created_at FROM campaign ORDER BY name").all() as Campaign[],
  );

  app.post<{ Body: { name: string } }>(
    "/api/campaigns",
    {
      schema: {
        body: {
          type: "object",
          required: ["name"],
          additionalProperties: false,
          properties: { name: { type: "string", minLength: 1, maxLength: 200 } },
        },
      },
    },
    async (request, reply) => {
      const name = request.body.name.trim();
      if (!name) return reply.code(400).send({ error: "Campaign name can't be blank." });
      try {
        const campaign = db
          .prepare("INSERT INTO campaign (name) VALUES (?) RETURNING id, name, export_folder, auto_sync_minutes, created_at")
          .get(name) as Campaign;
        return reply.code(201).send(campaign);
      } catch (err) {
        if (err instanceof Error && "code" in err && err.code === "SQLITE_CONSTRAINT_UNIQUE") {
          return reply.code(409).send({ error: `A campaign named "${name}" already exists.` });
        }
        throw err;
      }
    },
  );

  // --- Google sign-in -------------------------------------------------------

  if (google) {
    app.get("/api/google/status", async () => google.status());

    app.post("/api/google/connect", async (_request, reply) => {
      try {
        return { url: await google.startSignIn() };
      } catch (err) {
        return reply.code(400).send({ error: (err as Error).message });
      }
    });

    app.post("/api/google/disconnect", async () => {
      google.signOut();
      return google.status();
    });

    // Google redirects the browser here after sign-in. This page is opened in
    // its own tab, so it answers with a small HTML page rather than JSON.
    app.get<{ Querystring: { code?: string; state?: string; error?: string } }>(
      "/api/google/callback",
      async (request, reply) => {
        const { code, state, error } = request.query;
        reply.type("text/html; charset=utf-8");
        if (error) {
          return callbackPage("Google sign-in was cancelled", `Google reported: ${error}. You can close this tab and try again.`);
        }
        if (!code || !state) {
          return reply.code(400).send(callbackPage("Sign-in failed", "The response from Google was missing information."));
        }
        try {
          const status = await google.finishSignIn(code, state);
          const who = status.account ? ` as ${status.account}` : "";
          return callbackPage("Google connected", `Signed in${who}. You can close this tab and return to the app.`);
        } catch (err) {
          request.log.warn({ err: (err as Error).message }, "Google sign-in failed");
          return reply.code(400).send(callbackPage("Sign-in failed", (err as Error).message));
        }
      },
    );
  }

  return app;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function callbackPage(title: string, message: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  body { font-family: system-ui, sans-serif; max-width: 32rem; margin: 4rem auto; padding: 0 1rem; color-scheme: light dark; }
</style></head>
<body><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></body></html>`;
}
