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
  app.get<{ Params: { campaignId: number } }>(
    "/api/campaigns/:campaignId/overview",
    { schema: { params: idParam("campaignId") } },
    async (request) => entities.overview(request.params.campaignId),
  );

  // A tab's descriptions as a CSV download, for the same view and search as the list.
  app.get<{ Params: { campaignId: number }; Querystring: { category: Category; view?: EntityView; q?: string } }>(
    "/api/campaigns/:campaignId/descriptions.csv",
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
    async (request, reply) => {
      const { category, view, q } = request.query;
      const { filename, csv } = entities.exportDescriptions(request.params.campaignId, category, view ?? "default", q);
      return reply
        .type("text/csv; charset=utf-8")
        .header("Content-Disposition", `attachment; filename="${filename}"`)
        .send(csv);
    },
  );

  // Reads descriptions back. Without apply=true it only previews what would change.
  app.post<{ Params: { campaignId: number }; Querystring: { apply?: boolean }; Body: { csv: string } }>(
    "/api/campaigns/:campaignId/descriptions/import",
    {
      bodyLimit: 5 * 1024 * 1024,
      schema: {
        params: idParam("campaignId"),
        querystring: { type: "object", properties: { apply: { type: "boolean" } } },
        body: {
          type: "object",
          required: ["csv"],
          additionalProperties: false,
          properties: { csv: { type: "string", maxLength: 5 * 1024 * 1024 } },
        },
      },
    },
    async (request) =>
      entities.importDescriptions(request.params.campaignId, request.body.csv, { apply: request.query.apply === true }),
  );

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

  // --- adding and deleting ---------------------------------------------------

  app.post<{ Params: { campaignId: number }; Body: { name: string; category: Category } }>(
    "/api/campaigns/:campaignId/entities",
    {
      schema: {
        params: idParam("campaignId"),
        body: {
          type: "object",
          required: ["name", "category"],
          additionalProperties: false,
          properties: {
            name: { type: "string", minLength: 1, maxLength: 200 },
            category: { type: "string", enum: [...CATEGORIES] },
          },
        },
      },
    },
    async (request, reply) => reply.code(201).send(entities.create(request.params.campaignId, request.body)),
  );

  app.delete<{ Params: { entityId: number } }>(
    "/api/entities/:entityId",
    { schema: { params: idParam("entityId") } },
    async (request, reply) => {
      entities.delete(request.params.entityId);
      return reply.code(204).send();
    },
  );

  // --- groups (versions) -----------------------------------------------------

  app.post<{ Params: { entityId: number }; Body: { otherId: number } }>(
    "/api/entities/:entityId/group",
    {
      schema: {
        params: idParam("entityId"),
        body: {
          type: "object",
          required: ["otherId"],
          additionalProperties: false,
          properties: { otherId: { type: "integer", minimum: 1 } },
        },
      },
    },
    async (request) => entities.groupWith(request.params.entityId, request.body.otherId),
  );

  app.post<{ Params: { entityId: number } }>(
    "/api/entities/:entityId/ungroup",
    { schema: { params: idParam("entityId") } },
    async (request) => entities.ungroup(request.params.entityId),
  );

  // Accepting a suggestion from sync: the entry stays in its group, the group stays, the link stays.
  app.post<{ Params: { entityId: number } }>(
    "/api/entities/:entityId/keep-group",
    { schema: { params: idParam("entityId") } },
    async (request) => entities.keepGroupMembership(request.params.entityId),
  );

  app.post<{ Params: { groupId: number } }>(
    "/api/groups/:groupId/keep",
    { schema: { params: idParam("groupId") } },
    async (request) => entities.keepGroup(request.params.groupId),
  );

  app.post<{ Params: { linkId: number } }>(
    "/api/links/:linkId/keep",
    { schema: { params: idParam("linkId") } },
    async (request, reply) => {
      entities.keepLink(request.params.linkId);
      return reply.code(204).send();
    },
  );

  app.patch<{ Params: { groupId: number }; Body: { label?: string; category?: Category } }>(
    "/api/groups/:groupId",
    {
      schema: {
        params: idParam("groupId"),
        body: {
          type: "object",
          additionalProperties: false,
          minProperties: 1,
          properties: {
            label: { type: "string", maxLength: 200 },
            category: { type: "string", enum: [...CATEGORIES] },
          },
        },
      },
    },
    async (request) => entities.updateGroup(request.params.groupId, request.body),
  );

  // --- scene <-> battlemap links ---------------------------------------------

  app.post<{ Body: { sceneId: number; battlemapId: number; sceneWholeGroup?: boolean; battlemapWholeGroup?: boolean } }>(
    "/api/links",
    {
      schema: {
        body: {
          type: "object",
          required: ["sceneId", "battlemapId"],
          additionalProperties: false,
          properties: {
            sceneId: { type: "integer", minimum: 1 },
            battlemapId: { type: "integer", minimum: 1 },
            sceneWholeGroup: { type: "boolean" },
            battlemapWholeGroup: { type: "boolean" },
          },
        },
      },
    },
    async (request, reply) => reply.code(201).send({ id: entities.link(request.body) }),
  );

  app.delete<{ Params: { linkId: number } }>(
    "/api/links/:linkId",
    { schema: { params: idParam("linkId") } },
    async (request, reply) => {
      entities.unlink(request.params.linkId);
      return reply.code(204).send();
    },
  );

  // --- groups on their own ---------------------------------------------------

  app.get<{ Params: { groupId: number } }>(
    "/api/groups/:groupId",
    { schema: { params: idParam("groupId") } },
    async (request) => entities.getGroup(request.params.groupId),
  );

  app.post<{ Params: { campaignId: number }; Body: { label: string; category: Category } }>(
    "/api/campaigns/:campaignId/groups",
    {
      schema: {
        params: idParam("campaignId"),
        body: {
          type: "object",
          required: ["label", "category"],
          additionalProperties: false,
          properties: {
            label: { type: "string", minLength: 1, maxLength: 200 },
            category: { type: "string", enum: [...CATEGORIES] },
          },
        },
      },
    },
    async (request, reply) => reply.code(201).send(entities.createGroup(request.params.campaignId, request.body)),
  );

  app.delete<{ Params: { groupId: number } }>(
    "/api/groups/:groupId",
    { schema: { params: idParam("groupId") } },
    async (request, reply) => {
      entities.deleteGroup(request.params.groupId);
      return reply.code(204).send();
    },
  );

  app.post<{ Params: { groupId: number }; Body: { entityId: number } }>(
    "/api/groups/:groupId/members",
    {
      schema: {
        params: idParam("groupId"),
        body: {
          type: "object",
          required: ["entityId"],
          additionalProperties: false,
          properties: { entityId: { type: "integer", minimum: 1 } },
        },
      },
    },
    async (request) => entities.addToGroup(request.params.groupId, request.body.entityId),
  );

  // --- names and mentions ----------------------------------------------------

  const aliasBody = {
    type: "object",
    required: ["alias"],
    additionalProperties: false,
    properties: { alias: { type: "string", minLength: 1, maxLength: 200 } },
  };

  app.post<{ Params: { entityId: number }; Body: { alias: string } }>(
    "/api/entities/:entityId/aliases",
    { schema: { params: idParam("entityId"), body: aliasBody } },
    async (request) => entities.addAlias(request.params.entityId, request.body.alias),
  );

  // The name travels in the body, since names can contain characters that are awkward in a URL.
  app.post<{ Params: { entityId: number }; Body: { alias: string } }>(
    "/api/entities/:entityId/aliases/remove",
    { schema: { params: idParam("entityId"), body: aliasBody } },
    async (request) => entities.removeAlias(request.params.entityId, request.body.alias),
  );

  app.post<{ Params: { entityId: number }; Body: { mentionIds: number[] } }>(
    "/api/entities/:entityId/remove-mentions",
    {
      schema: {
        params: idParam("entityId"),
        body: {
          type: "object",
          required: ["mentionIds"],
          additionalProperties: false,
          properties: { mentionIds: { type: "array", minItems: 1, maxItems: 500, items: { type: "integer", minimum: 1 } } },
        },
      },
    },
    async (request) => entities.removeMentions(request.params.entityId, request.body.mentionIds),
  );
}
