import type { FastifyInstance } from "fastify";
import type { UndoService } from "../undo/undo.ts";

const campaignParam = {
  type: "object",
  required: ["campaignId"],
  properties: { campaignId: { type: "integer", minimum: 1 } },
};

/** Undo and redo for a campaign (Cmd+Z and Cmd+Shift+Z in the UI). */
export function registerUndoRoutes(app: FastifyInstance, undo: UndoService) {
  app.get<{ Params: { campaignId: number } }>(
    "/api/campaigns/:campaignId/undo",
    { schema: { params: campaignParam } },
    async (request) => undo.status(request.params.campaignId),
  );

  app.post<{ Params: { campaignId: number } }>(
    "/api/campaigns/:campaignId/undo",
    { schema: { params: campaignParam } },
    async (request) => undo.undo(request.params.campaignId),
  );

  app.post<{ Params: { campaignId: number } }>(
    "/api/campaigns/:campaignId/redo",
    { schema: { params: campaignParam } },
    async (request) => undo.redo(request.params.campaignId),
  );
}
