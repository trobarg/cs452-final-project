import type { FastifyInstance } from "fastify";
import { ENTITY_VIEWS, type EntityChanges, type EntityService, type EntityView } from "../entities/entities.ts";
import { CATEGORIES, type Category } from "../extract/schema.ts";
import type { UndoService } from "../undo/undo.ts";

const idParam = (name: string) => ({
  type: "object",
  required: [name],
  properties: { [name]: { type: "integer", minimum: 1 } },
});

const plural = (n: number, word: string) => `${n} ${n === 1 ? word : word.endsWith("y") ? `${word.slice(0, -1)}ies` : `${word}s`}`;

/** Browsing and editing entities. Every edit is one undoable step (undo.ts). */
export function registerEntityRoutes(app: FastifyInstance, entities: EntityService, undo: UndoService) {
  /**
   * Runs an edit as an undoable step in the campaign. When the campaign can't
   * be found (the entry or group doesn't exist), the edit runs as is and
   * reports its own "not found" error.
   */
  const step = <T>(campaignId: number | undefined, label: string | ((result: T) => string), action: () => T): T =>
    campaignId === undefined ? action() : undo.record(campaignId, label, action);
  const entityStep = <T>(entityId: number, label: (name: string) => string | ((result: T) => string), action: () => T): T => {
    const e = undo.entity(entityId);
    return step(e?.campaign_id, e ? label(e.name) : "", action);
  };
  const groupStep = <T>(groupId: number, label: (name: string) => string, action: () => T): T => {
    const g = undo.group(groupId);
    return step(g?.campaign_id, g ? label(g.label) : "", action);
  };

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
  app.post<{ Params: { campaignId: number }; Querystring: { apply?: boolean; stage?: boolean }; Body: { csv: string } }>(
    "/api/campaigns/:campaignId/descriptions/import",
    {
      bodyLimit: 5 * 1024 * 1024,
      schema: {
        params: idParam("campaignId"),
        querystring: { type: "object", properties: { apply: { type: "boolean" }, stage: { type: "boolean" } } },
        body: {
          type: "object",
          required: ["csv"],
          additionalProperties: false,
          properties: { csv: { type: "string", maxLength: 5 * 1024 * 1024 } },
        },
      },
    },
    async (request) => {
      const apply = request.query.apply === true;
      const mode = request.query.stage === true ? "stage" : "save";
      const run = () => entities.importDescriptions(request.params.campaignId, request.body.csv, { apply, mode });
      // Saving is an undoable step. A preview changes nothing, and staged drafts aren't part of undo history.
      return apply && mode === "save"
        ? step(request.params.campaignId, (report) => `Import descriptions (${plural(report.updated.length, "entry")} updated)`, run)
        : run();
    },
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
    async (request) => {
      const status = undo.entity(request.params.entityId)?.status ?? "";
      return entityStep(request.params.entityId, (name) => editLabel(name, status, request.body), () =>
        entities.update(request.params.entityId, request.body),
      );
    },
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

  // Marks the given entries reviewed in one step; only new ones change.
  app.post<{ Params: { campaignId: number }; Body: { entityIds: number[] } }>(
    "/api/campaigns/:campaignId/mark-reviewed",
    {
      schema: {
        params: idParam("campaignId"),
        body: {
          type: "object",
          required: ["entityIds"],
          additionalProperties: false,
          properties: { entityIds: { type: "array", maxItems: 5000, items: { type: "integer", minimum: 1 } } },
        },
      },
    },
    async (request) =>
      step(
        request.params.campaignId,
        (result) => `Mark ${plural(result.updated, "entry")} reviewed`,
        () => entities.markReviewed(request.params.campaignId, request.body.entityIds),
      ),
  );

  const idsBody = {
    type: "object",
    required: ["entityIds"],
    additionalProperties: false,
    properties: { entityIds: { type: "array", maxItems: 5000, items: { type: "integer", minimum: 1 } } },
  };

  // Several entries at once, for a selection in the list.
  app.post<{ Params: { campaignId: number }; Body: { entityIds: number[] } }>(
    "/api/campaigns/:campaignId/entity-summaries",
    { schema: { params: idParam("campaignId"), body: idsBody } },
    async (request) => entities.summaries(request.params.campaignId, request.body.entityIds),
  );

  for (const action of ["dismiss", "restore"] as const) {
    app.post<{ Params: { campaignId: number }; Body: { entityIds: number[] } }>(
      `/api/campaigns/:campaignId/${action}`,
      { schema: { params: idParam("campaignId"), body: idsBody } },
      async (request) =>
        step(
          request.params.campaignId,
          (result) => `${action === "dismiss" ? "Dismiss" : "Restore"} ${plural(result.updated, "entry")}`,
          () => entities.setStatusMany(request.params.campaignId, request.body.entityIds, action),
        ),
    );
  }

  // An unsaved description, kept as it's typed. Not an edit, and not an undo step.
  app.put<{ Params: { entityId: number }; Body: { text: string } }>(
    "/api/entities/:entityId/draft",
    {
      schema: {
        params: idParam("entityId"),
        body: {
          type: "object",
          required: ["text"],
          additionalProperties: false,
          properties: { text: { type: "string", maxLength: 10_000 } },
        },
      },
    },
    async (request) => entities.setDraft(request.params.entityId, request.body.text),
  );

  app.delete<{ Params: { entityId: number } }>(
    "/api/entities/:entityId/draft",
    { schema: { params: idParam("entityId") } },
    async (request, reply) => {
      entities.discardDraft(request.params.entityId);
      return reply.code(204).send();
    },
  );

  app.post<{ Params: { entityId: number } }>(
    "/api/entities/:entityId/not-duplicate",
    { schema: { params: idParam("entityId") } },
    async (request) =>
      entityStep(request.params.entityId, (name) => `Mark "${name}" as not a duplicate`, () => entities.clearDuplicateFlag(request.params.entityId)),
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
    async (request) => {
      const target = undo.entity(request.body.targetId)?.name ?? "another entry";
      return entityStep(request.params.entityId, (name) => `Merge "${name}" into "${target}"`, () =>
        entities.merge(request.params.entityId, request.body.targetId),
      );
    },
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
      return entityStep(request.params.entityId, (name) => `Move ${plural(mentionIds.length, "mention")} out of "${name}"`, () =>
        entities.moveMentions(request.params.entityId, mentionIds, target),
      );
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
    async (request, reply) =>
      reply
        .code(201)
        .send(step(request.params.campaignId, `Add "${request.body.name.trim()}"`, () => entities.create(request.params.campaignId, request.body))),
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
    async (request) => {
      const other = undo.entity(request.body.otherId)?.name ?? "another entry";
      return entityStep(request.params.entityId, (name) => `Group "${name}" with "${other}"`, () =>
        entities.groupWith(request.params.entityId, request.body.otherId),
      );
    },
  );

  app.post<{ Params: { entityId: number } }>(
    "/api/entities/:entityId/ungroup",
    { schema: { params: idParam("entityId") } },
    async (request) =>
      entityStep(request.params.entityId, (name) => `Take "${name}" out of its group`, () => entities.ungroup(request.params.entityId)),
  );

  // Accepting a suggestion from sync: the entry stays in its group, the group stays, the link stays.
  app.post<{ Params: { entityId: number } }>(
    "/api/entities/:entityId/keep-group",
    { schema: { params: idParam("entityId") } },
    async (request) =>
      entityStep(request.params.entityId, (name) => `Keep "${name}" in its group`, () => entities.keepGroupMembership(request.params.entityId)),
  );

  app.post<{ Params: { groupId: number } }>(
    "/api/groups/:groupId/keep",
    { schema: { params: idParam("groupId") } },
    async (request) => groupStep(request.params.groupId, (label) => `Keep the group "${label}"`, () => entities.keepGroup(request.params.groupId)),
  );

  app.post<{ Params: { linkId: number } }>(
    "/api/links/:linkId/keep",
    { schema: { params: idParam("linkId") } },
    async (request, reply) => {
      step(undo.linkCampaign(request.params.linkId), "Keep a scene and battlemap link", () => entities.keepLink(request.params.linkId));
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
    async (request) =>
      groupStep(
        request.params.groupId,
        (label) => (request.body.label !== undefined ? `Rename the group "${label}"` : `Change the category of the group "${label}"`),
        () => entities.updateGroup(request.params.groupId, request.body),
      ),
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
    async (request, reply) => {
      const scene = undo.entity(request.body.sceneId);
      const battlemap = undo.entity(request.body.battlemapId)?.name ?? "a battlemap";
      const id = step(scene?.campaign_id, `Link "${scene?.name}" and "${battlemap}"`, () => entities.link(request.body));
      return reply.code(201).send({ id });
    },
  );

  app.delete<{ Params: { linkId: number } }>(
    "/api/links/:linkId",
    { schema: { params: idParam("linkId") } },
    async (request, reply) => {
      step(undo.linkCampaign(request.params.linkId), "Unlink a scene and battlemap", () => entities.unlink(request.params.linkId));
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
    async (request, reply) =>
      reply
        .code(201)
        .send(
          step(request.params.campaignId, `Create the group "${request.body.label.trim()}"`, () =>
            entities.createGroup(request.params.campaignId, request.body),
          ),
        ),
  );

  app.delete<{ Params: { groupId: number } }>(
    "/api/groups/:groupId",
    { schema: { params: idParam("groupId") } },
    async (request, reply) => {
      groupStep(request.params.groupId, (label) => `Delete the group "${label}"`, () => entities.deleteGroup(request.params.groupId));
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
    async (request) => {
      const name = undo.entity(request.body.entityId)?.name ?? "an entry";
      return groupStep(request.params.groupId, (label) => `Add "${name}" to the group "${label}"`, () =>
        entities.addToGroup(request.params.groupId, request.body.entityId),
      );
    },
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
    async (request) =>
      entityStep(request.params.entityId, (name) => `Add the name "${request.body.alias.trim()}" to "${name}"`, () =>
        entities.addAlias(request.params.entityId, request.body.alias),
      ),
  );

  // The name travels in the body, since names can contain characters that are awkward in a URL.
  app.post<{ Params: { entityId: number }; Body: { alias: string } }>(
    "/api/entities/:entityId/aliases/remove",
    { schema: { params: idParam("entityId"), body: aliasBody } },
    async (request) =>
      entityStep(request.params.entityId, (name) => `Remove the name "${request.body.alias}" from "${name}"`, () =>
        entities.removeAlias(request.params.entityId, request.body.alias),
      ),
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
    async (request) =>
      entityStep(request.params.entityId, (name) => `Remove ${plural(request.body.mentionIds.length, "mention")} from "${name}"`, () =>
        entities.removeMentions(request.params.entityId, request.body.mentionIds),
      ),
  );
}

/** A short description of an entry edit, for the undo list. */
function editLabel(name: string, status: string, changes: EntityChanges): string {
  const parts = Object.keys(changes);
  if (parts.length > 1) return `Edit "${name}"`;
  if (changes.name !== undefined) return `Rename "${name}" to "${changes.name.trim()}"`;
  if (changes.description !== undefined) return `Edit the description of "${name}"`;
  if (changes.category !== undefined) return `Make "${name}" a ${changes.category}`;
  if (changes.status === "dismissed") return `Dismiss "${name}"`;
  return status === "dismissed" ? `Restore "${name}"` : `Mark "${name}" reviewed`;
}
