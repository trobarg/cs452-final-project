import Fastify from "fastify";
import type { DB } from "./db.ts";

export interface Campaign {
  id: number;
  name: string;
  export_folder: string | null;
  created_at: string;
}

/** Builds the HTTP API. Kept separate from index.ts so tests can use app.inject(). */
export function buildApp(db: DB, options: { logger?: boolean } = {}) {
  const app = Fastify({ logger: options.logger === false ? false : { level: "info" } });

  app.get("/api/health", async () => ({
    ok: true,
    schemaVersion: db.pragma("user_version", { simple: true }) as number,
  }));

  app.get("/api/campaigns", async () =>
    db.prepare("SELECT id, name, export_folder, created_at FROM campaign ORDER BY name").all() as Campaign[],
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
          .prepare("INSERT INTO campaign (name) VALUES (?) RETURNING id, name, export_folder, created_at")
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

  return app;
}
