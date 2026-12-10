import type { FastifyInstance } from "fastify";
import type { SyncService } from "../sync/sync.ts";

const idParam = (name: string) => ({
  type: "object",
  required: [name],
  properties: { [name]: { type: "integer", minimum: 1 } },
});

/** Docs in a campaign, their lifecycle (SPEC.md 6.1) and sync. */
export function registerDocumentRoutes(app: FastifyInstance, sync: SyncService) {
  app.get<{ Params: { campaignId: number } }>(
    "/api/campaigns/:campaignId/documents",
    { schema: { params: idParam("campaignId") } },
    async (request) => sync.listDocuments(request.params.campaignId),
  );

  app.post<{ Params: { campaignId: number }; Body: { url: string } }>(
    "/api/campaigns/:campaignId/documents",
    {
      schema: {
        params: idParam("campaignId"),
        body: {
          type: "object",
          required: ["url"],
          additionalProperties: false,
          properties: { url: { type: "string", minLength: 1, maxLength: 2000 } },
        },
      },
    },
    async (request, reply) => reply.code(201).send(await sync.addDocument(request.params.campaignId, request.body.url)),
  );

  // With includePaused, paused docs are synced once too, and stay paused.
  app.post<{ Params: { campaignId: number }; Body: { includePaused?: boolean } | undefined }>(
    "/api/campaigns/:campaignId/sync",
    {
      schema: {
        params: idParam("campaignId"),
        body: {
          type: ["object", "null"],
          additionalProperties: false,
          properties: { includePaused: { type: "boolean" } },
        },
      },
    },
    async (request) =>
      sync.syncCampaign(request.params.campaignId, { includePaused: request.body?.includePaused ?? false }),
  );

  app.post<{ Params: { documentId: number }; Body: { force?: boolean } | undefined }>(
    "/api/documents/:documentId/sync",
    {
      schema: {
        params: idParam("documentId"),
        body: {
          type: ["object", "null"],
          additionalProperties: false,
          properties: { force: { type: "boolean" } },
        },
      },
    },
    async (request) => sync.syncDocument(request.params.documentId, { force: request.body?.force ?? false }),
  );

  app.post<{ Params: { documentId: number } }>(
    "/api/documents/:documentId/pause",
    { schema: { params: idParam("documentId") } },
    async (request) => sync.pause(request.params.documentId),
  );

  app.post<{ Params: { documentId: number } }>(
    "/api/documents/:documentId/resume",
    { schema: { params: idParam("documentId") } },
    async (request) => sync.resume(request.params.documentId),
  );

  app.post<{ Params: { documentId: number }; Body: { deleteUntouched?: boolean } | undefined }>(
    "/api/documents/:documentId/remove",
    {
      schema: {
        params: idParam("documentId"),
        body: {
          type: ["object", "null"],
          additionalProperties: false,
          properties: { deleteUntouched: { type: "boolean" } },
        },
      },
    },
    async (request) => sync.remove(request.params.documentId, { deleteUntouched: request.body?.deleteUntouched ?? false }),
  );
}
