import type { FastifyInstance } from "fastify";
import { ENTITY_VIEWS, type EntityChanges, type EntityService, type EntityView } from "../entities/entities.ts";
import { CATEGORIES, type Category } from "../extract/schema.ts";

const idParam = (name: string) => ({
  type: "object",
  required: [name],
  properties: { [name]: { type: "integer", minimum: 1 } },
});

/** Browsing and editing entities. */
export function registerEntityRoutes(app: FastifyInstance, entities: EntityService) {
  // `q` is optional search text; with it, each category also reports how many entries match.
  app.get<{ Params: { campaignId: number }; Querystring: { q?: string } }>(
    "/api/campaigns/:campaignId/tab-counts",
    {
      schema: {
        params: idParam("campaignId"),
        querystring: { type: "object", properties: { q: { type: "string", maxLength: 200 } } },
      },
    },
    async (request) => entities.tabCounts(request.params.campaignId, request.query.q),
  );

  app.get<{ Params: { campaignId: number }; Querystring: { category: Category; view?: EntityView; q?: string } }>(
    "/api/campaigns/:campaignId/entities",
    {
      schema: {
        params: idParam("campaignId"),
        querystring: {
          type: "object",
          required: ["category"],
          properties: {
            category: { type: "string", enum: [...CATEGORIES] },
            view: { type: "string", enum: [...ENTITY_VIEWS] },
            q: { type: "string", maxLength: 200 },
          },
        },
      },
    },
    async (request) =>
      entities.list(request.params.campaignId, request.query.category, request.query.view ?? "default", request.query.q),
  );

  app.get<{ Params: { entityId: number } }>(
    "/api/entities/:entityId",
    { schema: { params: idParam("entityId") } },
    async (request) => entities.get(request.params.entityId),
  );

  app.patch<{ Params: { entityId: number }; Body: EntityChanges }>(
    "/api/entities/:entityId",
    {
      schema: {
        params: idParam("entityId"),
        body: {
          type: "object",
          additionalProperties: false,
          minProperties: 1,
          properties: {
            name: { type: "string", maxLength: 200 },
            description: { type: "string", maxLength: 10_000 },
            category: { type: "string", enum: [...CATEGORIES] },
            status: { type: "string", enum: ["active", "dismissed"] },
          },
        },
      },
    },
    async (request) => entities.update(request.params.entityId, request.body),
  );

  app.get<{ Params: { campaignId: number }; Querystring: { q: string } }>(
    "/api/campaigns/:campaignId/entity-search",
    {
      schema: {
        params: idParam("campaignId"),
        querystring: { type: "object", required: ["q"], properties: { q: { type: "string", maxLength: 200 } } },
      },
    },
    async (request) => entities.search(request.params.campaignId, request.query.q),
  );

  app.post<{ Params: { entityId: number } }>(
    "/api/entities/:entityId/not-duplicate",
    { schema: { params: idParam("entityId") } },
    async (request) => entities.clearDuplicateFlag(request.params.entityId),
  );

  // Merges this entity INTO the target, which survives.
  app.post<{ Params: { entityId: number }; Body: { targetId: number } }>(
    "/api/entities/:entityId/merge",
    {
      schema: {
        params: idParam("entityId"),
        body: {
          type: "object",
          required: ["targetId"],
          additionalProperties: false,
          properties: { targetId: { type: "integer", minimum: 1 } },
        },
      },
    },
    async (request) => entities.merge(request.params.entityId, request.body.targetId),
  );

  app.post<{
    Params: { entityId: number };
    Body: { mentionIds: number[]; newName?: string; category?: Category; targetId?: number };
  }>(
    "/api/entities/:entityId/move-mentions",
    {
      schema: {
        params: idParam("entityId"),
        body: {
          type: "object",
          required: ["mentionIds"],
          additionalProperties: false,
          properties: {
            mentionIds: { type: "array", minItems: 1, maxItems: 500, items: { type: "integer", minimum: 1 } },
            newName: { type: "string", maxLength: 200 },
            category: { type: "string", enum: [...CATEGORIES] },
            targetId: { type: "integer", minimum: 1 },
          },
          oneOf: [{ required: ["newName"] }, { required: ["targetId"] }],
        },
      },
    },
    async (request) => {
      const { mentionIds, newName, category, targetId } = request.body;
      const target = targetId !== undefined ? { entityId: targetId } : { newName: newName!, category };
      return entities.moveMentions(request.params.entityId, mentionIds, target);
    },
  );
}
