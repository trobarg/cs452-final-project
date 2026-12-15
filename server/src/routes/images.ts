import { createReadStream } from "node:fs";
import type { FastifyInstance } from "fastify";
import type { ImageService } from "../images/images.ts";
import type { UndoService } from "../undo/undo.ts";

const idParam = (name: string) => ({
  type: "object",
  required: [name],
  properties: { [name]: { type: "integer", minimum: 1 } },
});

/** Image search, kept images and batch search. */
/** Rejecting a search result (and taking that back) is undoable; keeping and removing images aren't yet. */
export function registerImageRoutes(app: FastifyInstance, images: ImageService, undo: UndoService) {
  app.get<{ Params: { entityId: number } }>(
    "/api/entities/:entityId/images",
    { schema: { params: idParam("entityId") } },
    async (request) => images.forEntity(request.params.entityId),
  );

  // Without queries, Claude writes them from the entry's description: the
  // text in the description box (sent as `description`, saved or not), or the saved one.
  app.post<{ Params: { entityId: number }; Body: { queries?: string[]; description?: string } | undefined }>(
    "/api/entities/:entityId/image-search",
    {
      schema: {
        params: idParam("entityId"),
        body: {
          type: ["object", "null"],
          additionalProperties: false,
          properties: {
            queries: { type: "array", maxItems: 5, items: { type: "string", maxLength: 200 } },
            description: { type: "string", maxLength: 10_000 },
          },
        },
      },
    },
    async (request) => images.search(request.params.entityId, { queries: request.body?.queries, description: request.body?.description }),
  );

  app.post<{ Params: { candidateId: number } }>(
    "/api/candidates/:candidateId/keep",
    { schema: { params: idParam("candidateId") } },
    async (request) => images.keep(request.params.candidateId),
  );

  app.post<{ Params: { candidateId: number }; Body: { decision: "rejected" | "pending" } }>(
    "/api/candidates/:candidateId/decision",
    {
      schema: {
        params: idParam("candidateId"),
        body: {
          type: "object",
          required: ["decision"],
          additionalProperties: false,
          properties: { decision: { type: "string", enum: ["rejected", "pending"] } },
        },
      },
    },
    async (request) => {
      const e = undo.candidateEntity(request.params.candidateId);
      const label = request.body.decision === "rejected" ? `Reject an image for "${e?.name}"` : `Bring back a rejected image for "${e?.name}"`;
      const run = () => images.decide(request.params.candidateId, request.body.decision);
      return e ? undo.record(e.campaign_id, label, run) : run();
    },
  );

  app.get<{ Params: { imageId: number } }>(
    "/api/images/:imageId/file",
    { schema: { params: idParam("imageId") } },
    async (request, reply) => {
      const file = images.filePath(request.params.imageId);
      // Files are named by content, so a cached copy never goes stale.
      return reply
        .type(file.mimeType)
        .header("Cache-Control", "private, max-age=31536000, immutable")
        .header("X-Content-Type-Options", "nosniff")
        .send(createReadStream(file.absolute));
    },
  );

  app.delete<{ Params: { imageId: number } }>(
    "/api/images/:imageId",
    { schema: { params: idParam("imageId") } },
    async (request, reply) => {
      images.deleteImage(request.params.imageId);
      return reply.code(204).send();
    },
  );

  app.post<{ Params: { campaignId: number }; Body: { entityIds: number[]; useDrafts?: boolean; useDocNotes?: boolean } }>(
    "/api/campaigns/:campaignId/image-search-batch",
    {
      schema: {
        params: idParam("campaignId"),
        body: {
          type: "object",
          required: ["entityIds"],
          additionalProperties: false,
          properties: {
            entityIds: { type: "array", minItems: 1, maxItems: 300, items: { type: "integer", minimum: 1 } },
            useDrafts: { type: "boolean" },
            useDocNotes: { type: "boolean" },
          },
        },
      },
    },
    async (request, reply) =>
      reply.code(202).send(
        images.startBatch(request.params.campaignId, request.body.entityIds, {
          useDrafts: request.body.useDrafts,
          useDocNotes: request.body.useDocNotes,
        }),
      ),
  );

  app.get<{ Params: { batchId: number } }>(
    "/api/image-search-batch/:batchId",
    { schema: { params: idParam("batchId") } },
    async (request) => images.batchStatus(request.params.batchId),
  );
}
