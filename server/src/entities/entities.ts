import type { DB } from "../db.ts";
import { badRequest, conflict, notFound } from "../errors.ts";
import { normalizeName } from "../extract/names.ts";
import { CATEGORIES, type Category } from "../extract/schema.ts";

export type EntityStatus = "new" | "active" | "dismissed";
export type EntityView = "default" | "orphaned" | "dismissed" | "all";
export const ENTITY_VIEWS: readonly EntityView[] = ["default", "orphaned", "dismissed", "all"];

/** A row in a tab's list. */
export interface EntityListItem {
  id: number;
  category: Category;
  name: string;
  status: EntityStatus;
  origin: "extracted" | "manual";
  group_id: number | null;
  group_source: "none" | "suggested" | "manual";
  possible_duplicate_of: number | null;
  has_description: number;
  live_mention_count: number;
  is_orphaned: number;
  first_appearance: string | null;
  image_count: number;
  created_at: string;
  /** Every name the entity goes by, joined with " | ". */
  alias_text: string | null;
  /** Set when the list was produced by a search. */
  match?: SearchMatch;
}

/** Where a search found its text on an entity, with a short excerpt around it. */
export interface SearchMatch {
  field: "name" | "alias" | "description" | "notes" | "version" | "link" | "mention";
  snippet: string;
}

export interface GroupInfo {
  id: number;
  label: string;
  category: Category;
  origin: "suggested" | "manual";
}

export interface EntityList {
  entities: EntityListItem[];
  /** Groups that have at least one member in `entities`. */
  groups: GroupInfo[];
  /** How many entities each view holds for this category. */
  viewCounts: Record<EntityView, number>;
}

export interface MentionDetail {
  id: number;
  surface_text: string;
  appearance_notes: string;
  text: string;
  heading_path: string;
  document_title: string | null;
  /** True if the paragraph has since been removed from the doc. */
  removed: number;
}

export interface EntityDetail extends EntityListItem {
  campaign_id: number;
  description: string;
  updated_at: string;
  aliases: string[];
  mentions: MentionDetail[];
  group: (GroupInfo & { members: { id: number; name: string }[] }) | null;
  possibleDuplicate: { id: number; name: string; category: Category } | null;
  /** Scenes or battlemaps linked to this entity, directly or through a group. */
  linked: { id: number; name: string; category: Category; via_group: number; origin: string }[];
}

export interface EntityChanges {
  name?: string;
  description?: string;
  category?: Category;
  status?: "active" | "dismissed";
}

// Conditions for each view, written against entity_summary.
const VIEW_CONDITIONS: Record<EntityView, string> = {
  default: "status <> 'dismissed' AND is_orphaned = 0",
  orphaned: "status <> 'dismissed' AND is_orphaned = 1",
  dismissed: "status = 'dismissed'",
  all: "1 = 1",
};

const LIST_COLUMNS = `id, category, name, status, origin, group_id, group_source, possible_duplicate_of,
  (description <> '') AS has_description, live_mention_count, is_orphaned, first_appearance, image_count, created_at,
  (SELECT group_concat(a.alias, ' | ') FROM entity_alias a WHERE a.entity_id = entity_summary.id) AS alias_text`;

/** A short excerpt of `text` around the first place `needle` appears (case and apostrophe style ignored). */
export function snippetAround(text: string, needle: string, before = 40, after = 70): string {
  const flat = text.replace(/\s+/g, " ");
  const at = flat.replace(/’/g, "'").toLowerCase().indexOf(needle.toLowerCase());
  if (at < 0) return flat.slice(0, before + after);
  const start = Math.max(0, at - before);
  const end = Math.min(flat.length, at + needle.length + after);
  return (start > 0 ? "…" : "") + flat.slice(start, end).trim() + (end < flat.length ? "…" : "");
}

/** Reading and editing entities for the UI (SPEC.md sections 4 and 5). */
export class EntityService {
  private readonly db: DB;

  constructor(db: DB) {
    this.db = db;
  }

  /**
   * Full-text search over everything attached to an entity. Returns the best
   * match per entity, preferring the most specific place it was found: its
   * name, then other names, description, the doc's appearance notes, version
   * and linked-entry names, and last the paragraphs that mention it.
   *
   * The data is small (hundreds of entities), so this uses LIKE scans rather
   * than a full-text index. Straight and curly apostrophes are treated alike.
   */
  private findMatches(campaignId: number, query: string): Map<number, SearchMatch> {
    const needle = query.trim().replace(/’/g, "'");
    const matches = new Map<number, SearchMatch>();
    if (needle.length < 2) return matches;
    const params = { campaign: campaignId, pattern: `%${needle.replace(/[\\%_]/g, "\\$&")}%` };
    const like = (column: string) => `replace(${column}, '’', '''') LIKE @pattern ESCAPE '\\'`;

    // In priority order. Each query returns (entity_id, the text that matched).
    const sources: [SearchMatch["field"], string][] = [
      ["name", `SELECT id AS entity_id, name AS text FROM entity WHERE campaign_id = @campaign AND ${like("name")}`],
      [
        "alias",
        `SELECT a.entity_id, a.alias AS text FROM entity_alias a JOIN entity e ON e.id = a.entity_id
          WHERE e.campaign_id = @campaign AND a.alias <> e.name AND ${like("a.alias")}`,
      ],
      [
        "description",
        `SELECT id AS entity_id, description AS text FROM entity WHERE campaign_id = @campaign AND ${like("description")}`,
      ],
      [
        "notes",
        `SELECT m.entity_id, m.appearance_notes AS text
           FROM mention m JOIN chunk c ON c.id = m.chunk_id JOIN entity e ON e.id = m.entity_id
          WHERE e.campaign_id = @campaign AND c.removed_sync_id IS NULL AND ${like("m.appearance_notes")}`,
      ],
      [
        "version",
        `SELECT e.id AS entity_id, o.name AS text
           FROM entity e JOIN entity o ON o.group_id = e.group_id AND o.id <> e.id
          WHERE e.campaign_id = @campaign AND ${like("o.name")}`,
      ],
      [
        "link",
        `SELECT p.scene_id AS entity_id, b.name AS text
           FROM linked_entity_pair p JOIN entity b ON b.id = p.battlemap_id
          WHERE p.campaign_id = @campaign AND ${like("b.name")}
         UNION ALL
         SELECT p.battlemap_id, s.name
           FROM linked_entity_pair p JOIN entity s ON s.id = p.scene_id
          WHERE p.campaign_id = @campaign AND ${like("s.name")}`,
      ],
      [
        "mention",
        `SELECT m.entity_id, c.text
           FROM mention m JOIN chunk c ON c.id = m.chunk_id JOIN entity e ON e.id = m.entity_id
          WHERE e.campaign_id = @campaign AND c.removed_sync_id IS NULL AND ${like("c.text")}
          ORDER BY c.document_id, c.position`,
      ],
    ];

    for (const [field, sql] of sources) {
      const rows = this.db.prepare(sql).all(params) as { entity_id: number; text: string }[];
      for (const row of rows) {
        if (!matches.has(row.entity_id)) matches.set(row.entity_id, { field, snippet: snippetAround(row.text, needle) });
      }
    }
    return matches;
  }

  /** Per-category totals for the tab bar: entities in the default view, how many are still new, and search hits. */
  tabCounts(campaignId: number, query = ""): Record<Category, { total: number; unreviewed: number; matches?: number }> {
    this.requireCampaign(campaignId);
    const counts = this.baseTabCounts(campaignId) as Record<Category, { total: number; unreviewed: number; matches?: number }>;
    if (query.trim().length >= 2) {
      const matches = this.findMatches(campaignId, query);
      const visible = this.db
        .prepare(`SELECT id, category FROM entity_summary WHERE campaign_id = ? AND ${VIEW_CONDITIONS.default}`)
        .all(campaignId) as { id: number; category: Category }[];
      for (const category of CATEGORIES) counts[category].matches = 0;
      for (const row of visible) if (matches.has(row.id)) counts[row.category].matches!++;
    }
    return counts;
  }

  private baseTabCounts(campaignId: number): Record<Category, { total: number; unreviewed: number }> {
    const rows = this.db
      .prepare(
        `SELECT category, COUNT(*) AS total, SUM(status = 'new') AS unreviewed
           FROM entity_summary WHERE campaign_id = ? AND ${VIEW_CONDITIONS.default} GROUP BY category`,
      )
      .all(campaignId) as { category: Category; total: number; unreviewed: number }[];
    const counts = Object.fromEntries(CATEGORIES.map((c) => [c, { total: 0, unreviewed: 0 }])) as Record<
      Category,
      { total: number; unreviewed: number }
    >;
    for (const row of rows) counts[row.category] = { total: row.total, unreviewed: row.unreviewed };
    return counts;
  }

  /** A tab's entities for one view. With a search `query`, only matching entities, each with where it matched. */
  list(campaignId: number, category: Category, view: EntityView, query = ""): EntityList {
    this.requireCampaign(campaignId);
    let entities = this.db
      .prepare(
        `SELECT ${LIST_COLUMNS} FROM entity_summary
          WHERE campaign_id = ? AND category = ? AND ${VIEW_CONDITIONS[view]}
          ORDER BY name COLLATE NOCASE`,
      )
      .all(campaignId, category) as EntityListItem[];

    if (query.trim().length >= 2) {
      const matches = this.findMatches(campaignId, query);
      entities = entities.flatMap((e) => (matches.has(e.id) ? [{ ...e, match: matches.get(e.id) }] : []));
    }

    const groupIds = [...new Set(entities.flatMap((e) => (e.group_id === null ? [] : [e.group_id])))];
    const groups = groupIds.length
      ? (this.db
          .prepare(`SELECT id, label, category, origin FROM entity_group WHERE id IN (${groupIds.map(() => "?").join(",")})`)
          .all(...groupIds) as GroupInfo[])
      : [];

    const count = (v: EntityView) =>
      this.db
        .prepare(`SELECT COUNT(*) FROM entity_summary WHERE campaign_id = ? AND category = ? AND ${VIEW_CONDITIONS[v]}`)
        .pluck()
        .get(campaignId, category) as number;
    const viewCounts = Object.fromEntries(ENTITY_VIEWS.map((v) => [v, count(v)])) as Record<EntityView, number>;

    return { entities, groups, viewCounts };
  }

  get(entityId: number): EntityDetail {
    const base = this.db
      .prepare(`SELECT ${LIST_COLUMNS}, campaign_id, description, updated_at FROM entity_summary WHERE id = ?`)
      .get(entityId) as (EntityListItem & { campaign_id: number; description: string; updated_at: string }) | undefined;
    if (!base) throw notFound("That entry doesn't exist.");

    const aliases = this.db
      .prepare("SELECT alias FROM entity_alias WHERE entity_id = ? ORDER BY alias COLLATE NOCASE")
      .pluck()
      .all(entityId) as string[];

    const mentions = this.db
      .prepare(
        `SELECT m.id, m.surface_text, m.appearance_notes, c.text, c.heading_path,
                d.title AS document_title, (c.removed_sync_id IS NOT NULL) AS removed
           FROM mention m
           JOIN chunk c ON c.id = m.chunk_id
           JOIN document d ON d.id = c.document_id
          WHERE m.entity_id = ?
          ORDER BY removed, d.id, c.position`,
      )
      .all(entityId) as MentionDetail[];

    let group: EntityDetail["group"] = null;
    if (base.group_id !== null) {
      const info = this.db.prepare("SELECT id, label, category, origin FROM entity_group WHERE id = ?").get(base.group_id) as GroupInfo;
      const members = this.db
        .prepare("SELECT id, name FROM entity WHERE group_id = ? ORDER BY name COLLATE NOCASE")
        .all(base.group_id) as { id: number; name: string }[];
      group = { ...info, members };
    }

    const possibleDuplicate =
      base.possible_duplicate_of === null
        ? null
        : ((this.db.prepare("SELECT id, name, category FROM entity WHERE id = ?").get(base.possible_duplicate_of) as
            | EntityDetail["possibleDuplicate"]
            | undefined) ?? null);

    // linked_entity_pair expands group ends, so this finds direct and group links alike.
    const mine = base.category === "scene" ? "scene_id" : "battlemap_id";
    const theirs = base.category === "scene" ? "battlemap_id" : "scene_id";
    const linked =
      base.category === "scene" || base.category === "battlemap"
        ? (this.db
            .prepare(
              `SELECT e.id, e.name, e.category, MIN(p.via_group) AS via_group, MIN(p.origin) AS origin
                 FROM linked_entity_pair p JOIN entity e ON e.id = p.${theirs}
                WHERE p.${mine} = ?
                GROUP BY e.id ORDER BY e.name COLLATE NOCASE`,
            )
            .all(entityId) as EntityDetail["linked"])
        : [];

    return { ...base, aliases, mentions, group, possibleDuplicate, linked };
  }

  /**
   * Applies edits from the UI. Any edit marks a 'new' entity as reviewed
   * ('active'), unless the edit itself sets the status.
   */
  update(entityId: number, changes: EntityChanges): EntityDetail {
    const current = this.db.prepare("SELECT * FROM entity WHERE id = ?").get(entityId) as
      | { id: number; name: string; category: Category; status: EntityStatus; group_id: number | null }
      | undefined;
    if (!current) throw notFound("That entry doesn't exist.");

    this.db.transaction(() => {
      if (changes.name !== undefined) {
        const name = changes.name.trim();
        if (!name) throw badRequest("The name can't be blank.");
        if (!normalizeName(name)) throw badRequest("The name needs at least one letter or number.");
        this.db.prepare("UPDATE entity SET name = ? WHERE id = ?").run(name, entityId);
        // The old name stays as an alias, so mentions under it still match.
        this.db
          .prepare("INSERT OR IGNORE INTO entity_alias (entity_id, alias, normalized) VALUES (?, ?, ?)")
          .run(entityId, name, normalizeName(name));
      }

      if (changes.description !== undefined) {
        this.db.prepare("UPDATE entity SET description = ? WHERE id = ?").run(changes.description.trim(), entityId);
      }

      if (changes.category !== undefined && changes.category !== current.category) {
        if (current.group_id !== null) {
          throw conflict("This entry is in a group. Remove it from the group first, or change the whole group's category.");
        }
        const linked = this.db
          .prepare("SELECT 1 FROM scene_battlemap_link WHERE scene_entity_id = ? OR battlemap_entity_id = ? LIMIT 1")
          .get(entityId, entityId);
        if (linked) throw conflict("This entry has scene or battlemap links. Remove them before changing its category.");
        this.db.prepare("UPDATE entity SET category = ? WHERE id = ?").run(changes.category, entityId);
      }

      if (changes.status !== undefined) {
        this.db.prepare("UPDATE entity SET status = ? WHERE id = ?").run(changes.status, entityId);
      } else if (current.status === "new") {
        this.db.prepare("UPDATE entity SET status = 'active' WHERE id = ?").run(entityId);
      }
    })();

    return this.get(entityId);
  }

  /** Finds entities by name or alias across all categories, for the merge and move pickers. */
  search(campaignId: number, query: string, limit = 12): { id: number; name: string; category: Category; status: EntityStatus }[] {
    this.requireCampaign(campaignId);
    const needle = normalizeName(query);
    if (!needle) return [];
    return this.db
      .prepare(
        `SELECT DISTINCT e.id, e.name, e.category, e.status
           FROM entity e JOIN entity_alias a ON a.entity_id = e.id
          WHERE e.campaign_id = ? AND a.normalized LIKE ? ESCAPE '\\'
          ORDER BY (a.normalized = ?) DESC, e.name COLLATE NOCASE
          LIMIT ?`,
      )
      .all(campaignId, `%${needle.replace(/[\\%_]/g, "\\$&")}%`, needle, limit) as ReturnType<EntityService["search"]>;
  }

  /** "These aren't the same thing": clears the possible-duplicate hint. */
  clearDuplicateFlag(entityId: number): EntityDetail {
    this.requireEntity(entityId);
    this.db.prepare("UPDATE entity SET possible_duplicate_of = NULL WHERE id = ?").run(entityId);
    return this.get(entityId);
  }

  /**
   * "These are the same thing": folds `sourceId` into `targetId` in one
   * transaction. The target keeps its name, category and description. The
   * source's names become aliases of the target, so future mentions under any
   * of them attach to the target, and the merge survives re-syncs.
   */
  merge(sourceId: number, targetId: number): EntityDetail {
    if (sourceId === targetId) throw badRequest("An entry can't be merged into itself.");
    const source = this.requireEntity(sourceId);
    const target = this.requireEntity(targetId);
    if (source.campaign_id !== target.campaign_id) throw badRequest("Entries in different campaigns can't be merged.");

    this.db.transaction(() => {
      // Mentions, with duplicates (same paragraph and wording) dropped.
      this.db.prepare("UPDATE OR IGNORE mention SET entity_id = ? WHERE entity_id = ?").run(targetId, sourceId);
      this.db
        .prepare("INSERT OR IGNORE INTO entity_alias (entity_id, alias, normalized) SELECT ?, alias, normalized FROM entity_alias WHERE entity_id = ?")
        .run(targetId, sourceId);

      // Images and image searches. An image the target already has is dropped with the source.
      this.db.prepare("UPDATE OR IGNORE image SET entity_id = ? WHERE entity_id = ?").run(targetId, sourceId);
      this.db.prepare("UPDATE image_request SET entity_id = ? WHERE entity_id = ?").run(targetId, sourceId);

      // Links only carry over when the categories match (a scene's links make no sense on a portrait).
      if (source.category === target.category) {
        this.db.prepare("UPDATE OR IGNORE scene_battlemap_link SET scene_entity_id = ? WHERE scene_entity_id = ?").run(targetId, sourceId);
        this.db.prepare("UPDATE OR IGNORE scene_battlemap_link SET battlemap_entity_id = ? WHERE battlemap_entity_id = ?").run(targetId, sourceId);
      }

      if (!target.description && source.description) {
        this.db.prepare("UPDATE entity SET description = ? WHERE id = ?").run(source.description, targetId);
      }

      // Duplicate hints that pointed at the source now point at the target.
      this.db.prepare("UPDATE entity SET possible_duplicate_of = ? WHERE possible_duplicate_of = ? AND id <> ?").run(targetId, sourceId, targetId);
      this.db.prepare("UPDATE entity SET possible_duplicate_of = NULL WHERE id = ? AND possible_duplicate_of = ?").run(targetId, sourceId);
      if (target.status === "new") this.db.prepare("UPDATE entity SET status = 'active' WHERE id = ?").run(targetId);

      // Deleting the source removes whatever is left on it (cascades).
      this.db.prepare("DELETE FROM entity WHERE id = ?").run(sourceId);
      if (source.group_id !== null) this.dissolveIfTooSmall(source.group_id);
    })();

    return this.get(targetId);
  }

  /**
   * Moves some of an entity's mentions to another entity: a new one (splitting
   * the entity in two) or an existing one (fixing a wrong match). Names that
   * only the moved mentions used move too, so later mentions follow them.
   */
  moveMentions(
    entityId: number,
    mentionIds: number[],
    target: { newName: string; category?: Category } | { entityId: number },
  ): { source: EntityDetail; target: EntityDetail } {
    const source = this.requireEntity(entityId);
    if (mentionIds.length === 0) throw badRequest("Choose at least one mention to move.");

    const targetId = this.db.transaction(() => {
      const owned = this.db
        .prepare(`SELECT id, surface_text FROM mention WHERE entity_id = ? AND id IN (${mentionIds.map(() => "?").join(",")})`)
        .all(entityId, ...mentionIds) as { id: number; surface_text: string }[];
      if (owned.length !== new Set(mentionIds).size) throw badRequest("Some of those mentions don't belong to this entry.");

      let destination: number;
      if ("entityId" in target) {
        const existing = this.requireEntity(target.entityId);
        if (existing.id === entityId) throw badRequest("Choose a different entry to move the mentions to.");
        if (existing.campaign_id !== source.campaign_id) throw badRequest("That entry is in a different campaign.");
        destination = existing.id;
      } else {
        const name = target.newName.trim();
        if (!name || !normalizeName(name)) throw badRequest("The new entry needs a name.");
        // It's backed by doc text, so it's 'extracted' (it can become orphaned), but already reviewed.
        destination = Number(
          this.db
            .prepare("INSERT INTO entity (campaign_id, category, name, origin, status) VALUES (?, ?, ?, 'extracted', 'active')")
            .run(source.campaign_id, target.category ?? source.category, name).lastInsertRowid,
        );
        this.db
          .prepare("INSERT OR IGNORE INTO entity_alias (entity_id, alias, normalized) VALUES (?, ?, ?)")
          .run(destination, name, normalizeName(name));
      }

      const move = this.db.prepare("UPDATE OR IGNORE mention SET entity_id = ? WHERE id = ?");
      const drop = this.db.prepare("DELETE FROM mention WHERE id = ? AND entity_id = ?");
      for (const mention of owned) {
        move.run(destination, mention.id);
        drop.run(mention.id, entityId); // only still there if the destination already had the same mention
      }

      // Names used only by the moved mentions go with them.
      const sourceName = normalizeName(source.name);
      const stillUsed = new Set(
        (this.db.prepare("SELECT surface_text FROM mention WHERE entity_id = ?").pluck().all(entityId) as string[]).map(normalizeName),
      );
      for (const mention of owned) {
        const normalized = normalizeName(mention.surface_text);
        if (!normalized) continue;
        this.db
          .prepare("INSERT OR IGNORE INTO entity_alias (entity_id, alias, normalized) VALUES (?, ?, ?)")
          .run(destination, mention.surface_text.trim(), normalized);
        if (normalized !== sourceName && !stillUsed.has(normalized)) {
          this.db.prepare("DELETE FROM entity_alias WHERE entity_id = ? AND normalized = ?").run(entityId, normalized);
        }
      }

      if (source.status === "new") this.db.prepare("UPDATE entity SET status = 'active' WHERE id = ?").run(entityId);
      return destination;
    })();

    return { source: this.get(entityId), target: this.get(targetId) };
  }

  /** A group needs at least two versions; with fewer it's removed and its last member ungrouped. */
  private dissolveIfTooSmall(groupId: number): void {
    const members = this.db.prepare("SELECT COUNT(*) FROM entity WHERE group_id = ?").pluck().get(groupId) as number;
    if (members < 2) this.db.prepare("DELETE FROM entity_group WHERE id = ?").run(groupId);
  }

  private requireEntity(entityId: number) {
    const row = this.db.prepare("SELECT id, campaign_id, category, name, description, status, group_id FROM entity WHERE id = ?").get(entityId) as
      | { id: number; campaign_id: number; category: Category; name: string; description: string; status: EntityStatus; group_id: number | null }
      | undefined;
    if (!row) throw notFound("That entry doesn't exist.");
    return row;
  }

  private requireCampaign(campaignId: number): void {
    if (!this.db.prepare("SELECT 1 FROM campaign WHERE id = ?").get(campaignId)) {
      throw notFound("That campaign doesn't exist.");
    }
  }
}
