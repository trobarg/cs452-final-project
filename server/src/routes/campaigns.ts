import type { FastifyInstance } from "fastify";
import type { DB } from "../db.ts";
import { conflict, notFound } from "../errors.ts";
import type { FoundryExportService } from "../export/foundry.ts";
import type { ImageService } from "../images/images.ts";

const idParam = (name: string) => ({
  type: "object",
  required: [name],
  properties: { [name]: { type: "integer", minimum: 1 } },
});

/** Campaign settings (rename, auto-sync frequency, export folder, delete) and exporting images for Foundry. */
export function registerCampaignRoutes(
  app: FastifyInstance,
  db: DB,
  options: { exporter: FoundryExportService; images?: ImageService },
) {
  const { exporter, images } = options;
  const campaign = (id: number) => {
    const row = db.prepare("SELECT id, name, export_folder, auto_sync_minutes, created_at FROM campaign WHERE id = ?").get(id);
    if (!row) throw notFound("That campaign doesn't exist.");
    return row as { id: number; name: string; export_folder: string | null; auto_sync_minutes: number; created_at: string };
  };

  app.get<{ Params: { campaignId: number } }>(
    "/api/campaigns/:campaignId/settings",
    { schema: { params: idParam("campaignId") } },
    async (request) => ({ ...campaign(request.params.campaignId), suggestedFolder: exporter.suggestedFolder() }),
  );

  app.patch<{ Params: { campaignId: number }; Body: { name?: string; exportFolder?: string | null; autoSyncMinutes?: number } }>(
    "/api/campaigns/:campaignId",
    {
      schema: {
        params: idParam("campaignId"),
        body: {
          type: "object",
          additionalProperties: false,
          minProperties: 1,
          properties: {
            name: { type: "string", minLength: 1, maxLength: 200 },
            exportFolder: { type: ["string", "null"], maxLength: 1000 },
            // From once a minute to once a day.
            autoSyncMinutes: { type: "integer", minimum: 1, maximum: 1440 },
          },
        },
      },
    },
    async (request) => {
      const id = request.params.campaignId;
      campaign(id);
      if (request.body.name !== undefined) {
        const name = request.body.name.trim();
        if (!name) throw conflict("The campaign needs a name.");
        try {
          db.prepare("UPDATE campaign SET name = ? WHERE id = ?").run(name, id);
        } catch (err) {
          if (err instanceof Error && "code" in err && err.code === "SQLITE_CONSTRAINT_UNIQUE") {
            throw conflict(`A campaign named "${name}" already exists.`);
          }
          throw err;
        }
      }
      if (request.body.exportFolder !== undefined) exporter.setFolder(id, request.body.exportFolder);
      if (request.body.autoSyncMinutes !== undefined) {
        db.prepare("UPDATE campaign SET auto_sync_minutes = ? WHERE id = ?").run(request.body.autoSyncMinutes, id);
      }
      return { ...campaign(id), suggestedFolder: exporter.suggestedFolder() };
    },
  );

  // Deletes the campaign and everything in it (docs, entries, groups, links,
  // searches, kept images). Exported copies in the Foundry folder are left alone.
  app.delete<{ Params: { campaignId: number } }>(
    "/api/campaigns/:campaignId",
    { schema: { params: idParam("campaignId") } },
    async (request, reply) => {
      campaign(request.params.campaignId);
      db.prepare("DELETE FROM campaign WHERE id = ?").run(request.params.campaignId);
      images?.removeOrphanFiles();
      return reply.code(204).send();
    },
  );

  app.post<{ Params: { campaignId: number } }>(
    "/api/campaigns/:campaignId/export",
    { schema: { params: idParam("campaignId") } },
    async (request) => exporter.exportCampaign(request.params.campaignId),
  );

  app.post<{ Params: { entityId: number } }>(
    "/api/entities/:entityId/export",
    { schema: { params: idParam("entityId") } },
    async (request) => exporter.exportEntity(request.params.entityId),
  );
}
