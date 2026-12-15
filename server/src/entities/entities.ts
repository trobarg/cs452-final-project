import type { DB } from "../db.ts";
import { badRequest, conflict, notFound } from "../errors.ts";
import { normalizeName } from "../extract/names.ts";
import { CATEGORIES, type Category } from "../extract/schema.ts";
import { asPlainText, parseCsv, toCsv } from "./csv.ts";

/** What a description import did (or, as a preview, would do). */
export interface ImportReport {
  updated: { id: number; name: string; before: string; after: string }[];
  unchanged: number;
  skipped: { id: number; name: string; reason: string }[];
  problems: { line: number; reason: string }[];
  /** False when the file had no last_edited column, so edits made since the export couldn't be detected. */
  checkedForEdits: boolean;
}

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
  /** 1 when the entry has an unsaved description (description_draft). */
  has_draft: number;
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

/** A group viewed on its own: its versions and the links made for the whole group. */
export interface GroupDetail extends GroupInfo {
  campaign_id: number;
  members: {
    id: number;
    name: string;
    status: EntityStatus;
    description: string;
    group_source: "none" | "suggested" | "manual";
    live_mention_count: number;
    is_orphaned: number;
    image_count: number;
    /** An unsaved description, or null. */
    draft: string | null;
    /** Distinct appearance notes from paragraphs still in the docs. */
    notes: string[];
  }[];
  links: {
    link_id: number;
    origin: "suggested" | "manual";
    other_kind: "entity" | "group";
    other_id: number;
    other_name: string;
    other_category: Category;
  }[];
}

/** A short reference to an entry, for lists on the overview. */
export interface EntityRef {
  id: number;
  name: string;
  category: Category;
}

/** The campaign at a glance: progress, things that need a decision, docs and recent finds. */
export interface CampaignOverview {
  progress: {
    category: Category;
    total: number;
    reviewed: number;
    described: number;
    withImages: number;
    exported: number;
  }[];
  attention: {
    unreviewed: number;
    duplicates: (EntityRef & { other: EntityRef })[];
    orphaned: EntityRef[];
    /** Entries with a saved description or a draft, and no images: ready for a batch search. */
    readyForImages: EntityRef[];
  };
  docs: OverviewDoc[];
  recent: (EntityRef & { created_at: string })[];
}

/** Everything the overview shows about one doc in the campaign. */
export interface OverviewDoc {
  id: number;
  google_file_id: string;
  title: string | null;
  state: "active" | "paused" | "unavailable";
  /** When the doc was added to the campaign. */
  created_at: string;
  /** The last time the app was in sync with the doc. */
  last_synced_at: string | null;
  /** The last time a sync brought in updates. */
  last_updated_at: string | null;
  /** Google's last-modified time for the doc, as of the last time its content was read. */
  last_modified_time: string | null;
  last_error: string | null;
  /** Paragraphs currently in the doc. */
  paragraphs: number;
  /** Paragraphs not yet read by extraction. */
  pending: number;
  /** Entries (not dismissed) the doc currently mentions, and how many of those no other doc mentions. */
  entries: number;
  entries_only_here: number;
  /** How the doc's latest finished sync went. */
  last_sync: {
    status: "succeeded" | "skipped" | "failed";
    finished_at: string;
    chunks_added: number;
    chunks_removed: number;
    entities_created: number;
  } | null;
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

/** One entry in the multi-selection view. */
export interface EntitySummary extends EntityListItem {
  description: string;
  draft: string | null;
  notes: string[];
  /** Up to four kept images, oldest first. */
  image_ids: number[];
}

export interface EntityDetail extends EntityListItem {
  campaign_id: number;
  description: string;
  /** An unsaved description (description_draft), or null. */
  draft: string | null;
  updated_at: string;
  aliases: string[];
  mentions: MentionDetail[];
  group: (GroupInfo & { members: { id: number; name: string }[] }) | null;
  possibleDuplicate: { id: number; name: string; category: Category } | null;
  /** Scenes or battlemaps linked to this entity, directly or through a group. */
  linked: { link_id: number; id: number; name: string; category: Category; via_group: number; origin: string }[];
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
  (SELECT group_concat(a.alias, ' | ') FROM entity_alias a WHERE a.entity_id = entity_summary.id) AS alias_text,
  EXISTS (SELECT 1 FROM description_draft dd WHERE dd.entity_id = entity_summary.id) AS has_draft`;

/**
 * Reads the last_edited column back: "as of <ISO time>" as exported, a bare
 * ISO time, or whatever date format a spreadsheet converted it to. Returns
 * milliseconds, or null when it can't be read (then the row isn't checked).
 */
export function parseEditedAt(value: string): number | null {
  const text = value.trim().replace(/^as of\s+/i, "");
  if (!text) return null;
  const ms = Date.parse(text);
  return Number.isNaN(ms) ? null : ms;
}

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

    // Every group in this category, including empty ones I've made; the UI decides which to show.
    const groups = this.db
      .prepare("SELECT id, label, category, origin FROM entity_group WHERE campaign_id = ? AND category = ? ORDER BY label COLLATE NOCASE")
      .all(campaignId, category) as GroupInfo[];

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
              `SELECT p.link_id, e.id, e.name, e.category, p.via_group, p.origin
                 FROM linked_entity_pair p JOIN entity e ON e.id = p.${theirs}
                WHERE p.${mine} = ?
                ORDER BY e.name COLLATE NOCASE, p.via_group`,
            )
            .all(entityId) as EntityDetail["linked"])
        : [];

    const draft = (this.db.prepare("SELECT text FROM description_draft WHERE entity_id = ?").pluck().get(entityId) as string | undefined) ?? null;

    return { ...base, draft, aliases, mentions, group, possibleDuplicate, linked };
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
        // Saved, so it's no longer a draft.
        this.db.prepare("DELETE FROM description_draft WHERE entity_id = ?").run(entityId);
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
  search(
    campaignId: number,
    query: string,
    limit = 12,
  ): { id: number; name: string; category: Category; status: EntityStatus; group_id: number | null }[] {
    this.requireCampaign(campaignId);
    const needle = normalizeName(query);
    if (!needle) return [];
    return this.db
      .prepare(
        `SELECT DISTINCT e.id, e.name, e.category, e.status, e.group_id
           FROM entity e JOIN entity_alias a ON a.entity_id = e.id
          WHERE e.campaign_id = ? AND a.normalized LIKE ? ESCAPE '\\'
          ORDER BY (a.normalized = ?) DESC, e.name COLLATE NOCASE
          LIMIT ?`,
      )
      .all(campaignId, `%${needle.replace(/[\\%_]/g, "\\$&")}%`, needle, limit) as ReturnType<EntityService["search"]>;
  }

  /** "These aren't the same thing": clears the possible-duplicate hint. */
  /**
   * Marks many new entries reviewed at once (the list's quick acknowledgement).
   * Only entries in this campaign that are still new change; dismissed and
   * already reviewed ones are left alone. Returns how many changed.
   */
  markReviewed(campaignId: number, entityIds: number[]): { updated: number } {
    this.requireCampaign(campaignId);
    const updated = this.db
      .prepare(
        `UPDATE entity SET status = 'active'
          WHERE campaign_id = ? AND status = 'new' AND id IN (SELECT value FROM json_each(?))`,
      )
      .run(campaignId, JSON.stringify(entityIds)).changes;
    return { updated };
  }

  /**
   * Dismisses (or restores) many entries at once, for a selection in the list.
   * Only entries in this campaign that aren't already in that state change.
   * Restoring only touches dismissed entries. Returns how many changed.
   */
  setStatusMany(campaignId: number, entityIds: number[], action: "dismiss" | "restore"): { updated: number } {
    this.requireCampaign(campaignId);
    const updated = this.db
      .prepare(
        `UPDATE entity SET status = ?
          WHERE campaign_id = ? AND id IN (SELECT value FROM json_each(?)) AND ${action === "dismiss" ? "status <> 'dismissed'" : "status = 'dismissed'"}`,
      )
      .run(action === "dismiss" ? "dismissed" : "active", campaignId, JSON.stringify(entityIds)).changes;
    return { updated };
  }

  /**
   * A short summary of each of several entries, for the multi-selection view:
   * what the list shows, plus description, draft, notes from the doc and a few
   * kept images. In the order asked for; ids not in the campaign are left out.
   */
  summaries(campaignId: number, entityIds: number[]): EntitySummary[] {
    this.requireCampaign(campaignId);
    const rows = this.db
      .prepare(
        `SELECT ${LIST_COLUMNS}, description,
                (SELECT text FROM description_draft WHERE entity_id = entity_summary.id) AS draft
           FROM entity_summary WHERE campaign_id = ? AND id IN (SELECT value FROM json_each(?))`,
      )
      .all(campaignId, JSON.stringify(entityIds)) as (EntityListItem & { description: string; draft: string | null })[];
    const notes = this.db
      .prepare(
        `SELECT DISTINCT m.appearance_notes FROM mention m JOIN chunk c ON c.id = m.chunk_id
          WHERE m.entity_id = ? AND c.removed_sync_id IS NULL AND m.appearance_notes <> ''`,
      )
      .pluck();
    const images = this.db.prepare("SELECT id FROM image WHERE entity_id = ? ORDER BY created_at, id LIMIT 4").pluck();
    const byId = new Map(rows.map((r) => [r.id, r]));
    return entityIds
      .map((id) => byId.get(id))
      .filter((r): r is EntityListItem & { description: string; draft: string | null } => r !== undefined)
      .map((r) => ({ ...r, notes: notes.all(r.id) as string[], image_ids: images.all(r.id) as number[] }));
  }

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

  /** Adds an entry by hand. It has no doc mentions, so it's never orphaned. */
  create(campaignId: number, input: { name: string; category: Category }): EntityDetail {
    this.requireCampaign(campaignId);
    const name = input.name.trim();
    if (!name || !normalizeName(name)) throw badRequest("The entry needs a name.");
    const id = this.db.transaction(() => {
      const entityId = Number(
        this.db
          .prepare("INSERT INTO entity (campaign_id, category, name, origin, status) VALUES (?, ?, ?, 'manual', 'active')")
          .run(campaignId, input.category, name).lastInsertRowid,
      );
      this.db.prepare("INSERT INTO entity_alias (entity_id, alias, normalized) VALUES (?, ?, ?)").run(entityId, name, normalizeName(name));
      return entityId;
    })();
    return this.get(id);
  }

  /**
   * Permanently removes an entry with its names, mentions, links and images.
   * Unlike dismissing, nothing remembers it: if the docs still mention it, the
   * next sync of those paragraphs can create it again. So it's only allowed
   * for entries that are dismissed, orphaned or added by hand.
   */
  delete(entityId: number): void {
    const entity = this.get(entityId);
    if (entity.status !== "dismissed" && !entity.is_orphaned && entity.origin !== "manual") {
      throw conflict("The docs still mention this entry, so deleting it wouldn't last. Dismiss it instead.");
    }
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM entity WHERE id = ?").run(entityId);
      if (entity.group_id !== null) this.dissolveIfTooSmall(entity.group_id);
    })();
  }

  /**
   * "These are versions of the same thing": puts two entries in one group,
   * creating it if neither has one. Both are marked as grouped by hand, which
   * sync never undoes, and any earlier rejection of the pair is forgotten.
   */
  groupWith(entityId: number, otherId: number): EntityDetail {
    if (entityId === otherId) throw badRequest("Choose a different entry to group with.");
    const a = this.requireEntity(entityId);
    const b = this.requireEntity(otherId);
    if (a.campaign_id !== b.campaign_id) throw badRequest("Entries in different campaigns can't be grouped.");
    if (a.category !== b.category) {
      throw conflict(`Versions must be in the same category. "${b.name}" is a ${b.category}; change one of them first.`);
    }
    if (a.group_id !== null && b.group_id !== null) {
      if (a.group_id === b.group_id) return this.get(entityId);
      throw conflict("Both entries are already in different groups. Remove one from its group first.");
    }

    this.db.transaction(() => {
      const groupId =
        a.group_id ??
        b.group_id ??
        Number(
          this.db
            .prepare("INSERT INTO entity_group (campaign_id, label, category, origin) VALUES (?, ?, ?, 'manual')")
            .run(a.campaign_id, `${b.name} / ${a.name}`, a.category).lastInsertRowid,
        );
      const join = this.db.prepare(
        "UPDATE entity SET group_id = ?, group_source = 'manual', status = CASE status WHEN 'new' THEN 'active' ELSE status END WHERE id = ?",
      );
      // Adding to a group sync suggested makes it mine, so it no longer dissolves on its own.
      this.db.prepare("UPDATE entity_group SET origin = 'manual' WHERE id = ?").run(groupId);
      join.run(groupId, entityId);
      join.run(groupId, otherId);
      const [low, high] = entityId < otherId ? [entityId, otherId] : [otherId, entityId];
      this.db
        .prepare("DELETE FROM suggestion_rejection WHERE kind = 'group' AND first_entity_id = ? AND second_entity_id = ?")
        .run(low, high);
    })();
    return this.get(entityId);
  }

  /**
   * Takes an entry out of its group. The decision is remembered two ways: the
   * entry is marked as ungrouped by hand, and each pairing with a remaining
   * member is recorded as rejected, so sync won't suggest it again.
   */
  ungroup(entityId: number): EntityDetail {
    const entity = this.requireEntity(entityId);
    if (entity.group_id === null) throw conflict("This entry isn't in a group.");
    const groupId = entity.group_id;

    this.db.transaction(() => {
      const others = this.db.prepare("SELECT id FROM entity WHERE group_id = ? AND id <> ?").pluck().all(groupId, entityId) as number[];
      const reject = this.db.prepare(
        `INSERT OR IGNORE INTO suggestion_rejection (campaign_id, kind, first_entity_id, second_entity_id) VALUES (?, 'group', ?, ?)`,
      );
      for (const other of others) reject.run(entity.campaign_id, Math.min(entityId, other), Math.max(entityId, other));
      this.db.prepare("UPDATE entity SET group_id = NULL, group_source = 'manual' WHERE id = ?").run(entityId);
      this.dissolveIfTooSmall(groupId);
    })();
    return this.get(entityId);
  }

  /** Renames a group, or moves the whole group (every version) to another category. */
  updateGroup(groupId: number, changes: { label?: string; category?: Category }): GroupInfo {
    const group = this.db.prepare("SELECT id, label, category, origin FROM entity_group WHERE id = ?").get(groupId) as GroupInfo | undefined;
    if (!group) throw notFound("That group doesn't exist.");
    this.db.transaction(() => {
      if (changes.label !== undefined) {
        const label = changes.label.trim();
        if (!label) throw badRequest("The group needs a name.");
        this.db.prepare("UPDATE entity_group SET label = ?, origin = 'manual' WHERE id = ?").run(label, groupId);
      }
      if (changes.category !== undefined && changes.category !== group.category) {
        const linked = this.db
          .prepare(
            `SELECT 1 FROM scene_battlemap_link l
              WHERE l.scene_group_id = @group OR l.battlemap_group_id = @group
                 OR l.scene_entity_id IN (SELECT id FROM entity WHERE group_id = @group)
                 OR l.battlemap_entity_id IN (SELECT id FROM entity WHERE group_id = @group) LIMIT 1`,
          )
          .get({ group: groupId });
        if (linked) throw conflict("This group or one of its versions has scene or battlemap links. Remove them before changing its category.");
        // The composite foreign key cascades the new category to every member.
        this.db.prepare("UPDATE entity_group SET category = ?, origin = 'manual' WHERE id = ?").run(changes.category, groupId);
      }
    })();
    return this.db.prepare("SELECT id, label, category, origin FROM entity_group WHERE id = ?").get(groupId) as GroupInfo;
  }

  /**
   * Links a scene to a battlemap. With `wholeGroup`, that end is the entry's
   * whole group (every version, including ones added later) instead of the
   * single entry. An earlier rejection of the pair is forgotten.
   */
  link(input: { sceneId: number; battlemapId: number; sceneWholeGroup?: boolean; battlemapWholeGroup?: boolean }): number {
    const scene = this.requireEntity(input.sceneId);
    const battlemap = this.requireEntity(input.battlemapId);
    if (scene.category !== "scene") throw badRequest(`"${scene.name}" isn't a scene.`);
    if (battlemap.category !== "battlemap") throw badRequest(`"${battlemap.name}" isn't a battlemap.`);
    if (scene.campaign_id !== battlemap.campaign_id) throw badRequest("Entries in different campaigns can't be linked.");

    const sceneGroup = input.sceneWholeGroup ? scene.group_id : null;
    const battlemapGroup = input.battlemapWholeGroup ? battlemap.group_id : null;
    if (input.sceneWholeGroup && sceneGroup === null) throw badRequest(`"${scene.name}" isn't in a group.`);
    if (input.battlemapWholeGroup && battlemapGroup === null) throw badRequest(`"${battlemap.name}" isn't in a group.`);

    return this.db.transaction(() => {
      try {
        const linkId = Number(
          this.db
            .prepare(
              `INSERT INTO scene_battlemap_link
                 (campaign_id, scene_entity_id, scene_group_id, battlemap_entity_id, battlemap_group_id, origin)
               VALUES (?, ?, ?, ?, ?, 'manual')`,
            )
            .run(
              scene.campaign_id,
              sceneGroup === null ? scene.id : null,
              sceneGroup,
              battlemapGroup === null ? battlemap.id : null,
              battlemapGroup,
            ).lastInsertRowid,
        );
        this.db
          .prepare("DELETE FROM suggestion_rejection WHERE kind = 'link' AND first_entity_id = ? AND second_entity_id = ?")
          .run(scene.id, battlemap.id);
        return linkId;
      } catch (err) {
        if (err instanceof Error && "code" in err && err.code === "SQLITE_CONSTRAINT_UNIQUE") {
          throw conflict("Those two are already linked.");
        }
        throw err;
      }
    })();
  }

  /**
   * Removes a link. For a link between two single entries, the pair is
   * recorded as rejected so sync doesn't suggest it again.
   */
  unlink(linkId: number): void {
    const link = this.db
      .prepare("SELECT campaign_id, scene_entity_id, battlemap_entity_id FROM scene_battlemap_link WHERE id = ?")
      .get(linkId) as { campaign_id: number; scene_entity_id: number | null; battlemap_entity_id: number | null } | undefined;
    if (!link) throw notFound("That link doesn't exist.");
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM scene_battlemap_link WHERE id = ?").run(linkId);
      if (link.scene_entity_id !== null && link.battlemap_entity_id !== null) {
        this.db
          .prepare(
            `INSERT OR IGNORE INTO suggestion_rejection (campaign_id, kind, first_entity_id, second_entity_id)
             VALUES (?, 'link', ?, ?)`,
          )
          .run(link.campaign_id, link.scene_entity_id, link.battlemap_entity_id);
      }
    })();
  }

  // --- accepting what sync suggested ------------------------------------------------
  // Keeping a suggestion turns it into my own decision ('manual'): the badge goes away,
  // sync never changes it, and a kept group no longer dissolves on its own.

  /** Keeps a group sync made, along with every version sync put in it. */
  keepGroup(groupId: number): GroupDetail {
    this.getGroup(groupId);
    this.db.transaction(() => {
      this.db.prepare("UPDATE entity_group SET origin = 'manual' WHERE id = ?").run(groupId);
      this.db.prepare("UPDATE entity SET group_source = 'manual' WHERE group_id = ? AND group_source = 'suggested'").run(groupId);
    })();
    return this.getGroup(groupId);
  }

  /** Keeps one entry in the group sync put it in. The group itself is kept too. */
  keepGroupMembership(entityId: number): EntityDetail {
    const entity = this.requireEntity(entityId);
    if (entity.group_id === null) throw conflict("This entry isn't in a group.");
    this.db.transaction(() => {
      this.db.prepare("UPDATE entity SET group_source = 'manual' WHERE id = ?").run(entityId);
      this.db.prepare("UPDATE entity_group SET origin = 'manual' WHERE id = ?").run(entity.group_id);
    })();
    return this.get(entityId);
  }

  /** Keeps a scene-battlemap link sync made. */
  keepLink(linkId: number): void {
    const result = this.db.prepare("UPDATE scene_battlemap_link SET origin = 'manual' WHERE id = ?").run(linkId);
    if (result.changes === 0) throw notFound("That link doesn't exist.");
  }

  /** A group needs at least two versions; with fewer it's removed and its last member ungrouped. */
  private dissolveIfTooSmall(groupId: number): void {
    const members = this.db.prepare("SELECT COUNT(*) FROM entity WHERE group_id = ?").pluck().get(groupId) as number;
    // Only groups sync made go away on their own. Ones I made or edited stay until I delete them.
    if (members < 2) this.db.prepare("DELETE FROM entity_group WHERE id = ? AND origin = 'suggested'").run(groupId);
  }

  // --- groups as things in their own right --------------------------------------

  getGroup(groupId: number): GroupDetail {
    const group = this.db.prepare("SELECT id, campaign_id, label, category, origin FROM entity_group WHERE id = ?").get(groupId) as
      | (GroupInfo & { campaign_id: number })
      | undefined;
    if (!group) throw notFound("That group doesn't exist.");

    const rows = this.db
      .prepare(
        `SELECT id, name, status, description, group_source, live_mention_count, is_orphaned, image_count,
                (SELECT text FROM description_draft WHERE entity_id = entity_summary.id) AS draft
           FROM entity_summary WHERE group_id = ? ORDER BY name COLLATE NOCASE`,
      )
      .all(groupId) as Omit<GroupDetail["members"][number], "notes">[];
    // The doc's appearance notes for each version, so its description can be drafted here too.
    const notesFor = this.db
      .prepare(
        `SELECT m.appearance_notes FROM mention m JOIN chunk c ON c.id = m.chunk_id
          WHERE m.entity_id = ? AND c.removed_sync_id IS NULL AND m.appearance_notes <> ''
          ORDER BY c.document_id, c.position`,
      )
      .pluck();
    const members = rows.map((row) => ({ ...row, notes: [...new Set(notesFor.all(row.id) as string[])] }));

    // Links made at the group level (covering every version). The other end is an entry or another group.
    const links = this.db
      .prepare(
        `SELECT l.id AS link_id, l.origin,
                CASE WHEN coalesce(oe.id, og.id) IS NULL THEN NULL WHEN oe.id IS NOT NULL THEN 'entity' ELSE 'group' END AS other_kind,
                coalesce(oe.id, og.id) AS other_id,
                coalesce(oe.name, og.label) AS other_name,
                coalesce(oe.category, og.category) AS other_category
           FROM scene_battlemap_link l
           LEFT JOIN entity oe
             ON oe.id = CASE WHEN l.scene_group_id = @group THEN l.battlemap_entity_id ELSE l.scene_entity_id END
           LEFT JOIN entity_group og
             ON og.id = CASE WHEN l.scene_group_id = @group THEN l.battlemap_group_id ELSE l.scene_group_id END
          WHERE l.scene_group_id = @group OR l.battlemap_group_id = @group
          ORDER BY other_name COLLATE NOCASE`,
      )
      .all({ group: groupId }) as GroupDetail["links"];

    return { ...group, members, links };
  }

  /** Makes an empty group to add versions to. */
  createGroup(campaignId: number, input: { label: string; category: Category }): GroupDetail {
    this.requireCampaign(campaignId);
    const label = input.label.trim();
    if (!label) throw badRequest("The group needs a name.");
    const id = Number(
      this.db
        .prepare("INSERT INTO entity_group (campaign_id, label, category, origin) VALUES (?, ?, ?, 'manual')")
        .run(campaignId, label, input.category).lastInsertRowid,
    );
    return this.getGroup(id);
  }

  /** Adds an ungrouped entry to a group as another version. */
  addToGroup(groupId: number, entityId: number): GroupDetail {
    const group = this.getGroup(groupId);
    const entity = this.requireEntity(entityId);
    if (entity.campaign_id !== group.campaign_id) throw badRequest("That entry is in a different campaign.");
    if (entity.group_id === groupId) return group;
    if (entity.group_id !== null) throw conflict(`"${entity.name}" is already in another group. Remove it from that group first.`);
    if (entity.category !== group.category) {
      throw conflict(`This group holds ${group.category}s, and "${entity.name}" is a ${entity.category}. Change one of them first.`);
    }
    this.db.transaction(() => {
      this.db
        .prepare(
          "UPDATE entity SET group_id = ?, group_source = 'manual', status = CASE status WHEN 'new' THEN 'active' ELSE status END WHERE id = ?",
        )
        .run(groupId, entityId);
      this.db.prepare("UPDATE entity_group SET origin = 'manual' WHERE id = ?").run(groupId);
      // Putting them together by hand overrides any earlier "not versions" decision.
      for (const member of group.members) {
        this.db
          .prepare("DELETE FROM suggestion_rejection WHERE kind = 'group' AND first_entity_id = ? AND second_entity_id = ?")
          .run(Math.min(entityId, member.id), Math.max(entityId, member.id));
      }
    })();
    return this.getGroup(groupId);
  }

  /**
   * Deletes a group. Its members are kept and simply stop being grouped. Each
   * pairing among them is recorded as rejected so sync doesn't regroup them,
   * and group-level links go away with the group.
   */
  deleteGroup(groupId: number): void {
    const group = this.getGroup(groupId);
    this.db.transaction(() => {
      const reject = this.db.prepare(
        "INSERT OR IGNORE INTO suggestion_rejection (campaign_id, kind, first_entity_id, second_entity_id) VALUES (?, 'group', ?, ?)",
      );
      const ids = group.members.map((m) => m.id).sort((a, b) => a - b);
      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) reject.run(group.campaign_id, ids[i], ids[j]);
      }
      // The schema's trigger ungroups the members as the group is deleted.
      this.db.prepare("DELETE FROM entity_group WHERE id = ?").run(groupId);
    })();
  }

  // --- names and mentions -----------------------------------------------------

  /** Adds another name for an entry, so mentions under that name attach to it. */
  addAlias(entityId: number, alias: string): EntityDetail {
    const entity = this.requireEntity(entityId);
    const name = alias.trim();
    const normalized = normalizeName(name);
    if (!normalized) throw badRequest("The name needs at least one letter or number.");
    const taken = this.db
      .prepare(
        `SELECT e.name FROM entity_alias a JOIN entity e ON e.id = a.entity_id
          WHERE e.campaign_id = ? AND e.category = ? AND a.normalized = ? AND e.id <> ?`,
      )
      .pluck()
      .get(entity.campaign_id, entity.category, normalized, entityId) as string | undefined;
    if (taken) throw conflict(`"${taken}" already goes by that name. If they're the same thing, merge them instead.`);
    this.db.prepare("INSERT OR IGNORE INTO entity_alias (entity_id, alias, normalized) VALUES (?, ?, ?)").run(entityId, name, normalized);
    return this.get(entityId);
  }

  /** Removes one of an entry's other names. Its current name can't be removed. */
  removeAlias(entityId: number, alias: string): EntityDetail {
    const entity = this.requireEntity(entityId);
    const normalized = normalizeName(alias);
    if (normalized === normalizeName(entity.name)) throw badRequest("That's the entry's current name. Rename the entry instead.");
    this.db.prepare("DELETE FROM entity_alias WHERE entity_id = ? AND normalized = ?").run(entityId, normalized);
    return this.get(entityId);
  }

  /** Removes mentions that are simply wrong (the paragraph isn't about this entry). */
  removeMentions(entityId: number, mentionIds: number[]): EntityDetail {
    this.requireEntity(entityId);
    if (mentionIds.length === 0) throw badRequest("Choose at least one mention to remove.");
    this.db.transaction(() => {
      const remove = this.db.prepare("DELETE FROM mention WHERE id = ? AND entity_id = ?");
      let removed = 0;
      for (const id of new Set(mentionIds)) removed += remove.run(id, entityId).changes;
      if (removed !== new Set(mentionIds).size) throw badRequest("Some of those mentions don't belong to this entry.");
    })();
    return this.get(entityId);
  }

  private requireEntity(entityId: number) {
    const row = this.db.prepare("SELECT id, campaign_id, category, name, description, status, group_id FROM entity WHERE id = ?").get(entityId) as
      | { id: number; campaign_id: number; category: Category; name: string; description: string; status: EntityStatus; group_id: number | null }
      | undefined;
    if (!row) throw notFound("That entry doesn't exist.");
    return row;
  }

  // --- descriptions in bulk (CSV) ----------------------------------------------------

  /**
   * A CSV of a tab's entries (for the given view and search) for writing
   * descriptions in a spreadsheet. Only `description` is read back on import;
   * `last_edited` lets the import notice entries edited in the app since.
   */
  exportDescriptions(campaignId: number, category: Category, view: EntityView, query = ""): { filename: string; csv: string } {
    const campaign = this.db.prepare("SELECT name FROM campaign WHERE id = ?").get(campaignId) as { name: string } | undefined;
    if (!campaign) throw notFound("That campaign doesn't exist.");
    const { entities, groups } = this.list(campaignId, category, view, query);
    const groupLabel = new Map(groups.map((g) => [g.id, g.label]));
    const detail = this.db.prepare("SELECT description, updated_at FROM entity WHERE id = ?");
    const notes = this.db
      .prepare(
        `SELECT m.appearance_notes FROM mention m JOIN chunk c ON c.id = m.chunk_id
          WHERE m.entity_id = ? AND c.removed_sync_id IS NULL AND m.appearance_notes <> ''
          ORDER BY c.document_id, c.position`,
      )
      .pluck();

    const rows = [["id", "category", "name", "group", "other_names", "doc_notes", "description", "last_edited"]];
    const sorted = [...entities].sort(
      (a, b) =>
        (groupLabel.get(a.group_id ?? -1) ?? a.name).localeCompare(groupLabel.get(b.group_id ?? -1) ?? b.name) ||
        a.name.localeCompare(b.name),
    );
    for (const e of sorted) {
      const { description, updated_at } = detail.get(e.id) as { description: string; updated_at: string };
      const otherNames = (e.alias_text ?? "").split(" | ").filter((a) => a && a !== e.name);
      rows.push([
        String(e.id),
        e.category,
        asPlainText(e.name),
        asPlainText(e.group_id !== null ? (groupLabel.get(e.group_id) ?? "") : ""),
        asPlainText(otherNames.join("; ")),
        asPlainText([...new Set(notes.all(e.id) as string[])].join("; ")),
        description,
        // Written as text so spreadsheets don't turn it into a date and change its format.
        `as of ${updated_at}`,
      ]);
    }
    const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "campaign";
    return { filename: `${slug(campaign.name)}-${category}-descriptions.csv`, csv: toCsv(rows) };
  }

  /**
   * Reads descriptions back from a CSV made by exportDescriptions (columns can
   * be reordered, and extra columns are ignored). Only descriptions change,
   * matched by id. A row is skipped if its entry was edited in the app after
   * the export (its updated_at is newer than the file's last_edited), so neither copy
   * silently overwrites the other. With `apply: false` nothing is saved and the
   * report previews what would happen.
   */
  /**
   * Keeps an unsaved description for an entry. Text that matches the saved
   * description (ignoring surrounding spaces) isn't a draft, so it clears it.
   * Drafts aren't edits: the entry's updated_at doesn't change.
   */
  setDraft(entityId: number, text: string): { draft: string | null } {
    const entity = this.db.prepare("SELECT description FROM entity WHERE id = ?").get(entityId) as { description: string } | undefined;
    if (!entity) throw notFound("That entry doesn't exist.");
    if (text.trim() === entity.description) {
      this.db.prepare("DELETE FROM description_draft WHERE entity_id = ?").run(entityId);
      return { draft: null };
    }
    this.db
      .prepare(
        `INSERT INTO description_draft (entity_id, text) VALUES (?, ?)
         ON CONFLICT (entity_id) DO UPDATE SET text = excluded.text, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
      )
      .run(entityId, text);
    return { draft: text };
  }

  discardDraft(entityId: number): void {
    this.requireEntity(entityId);
    this.db.prepare("DELETE FROM description_draft WHERE entity_id = ?").run(entityId);
  }

  /**
   * Reads descriptions back from a CSV. Without `apply` it only reports what
   * would change. With `apply`, `mode` says what happens: "save" saves them
   * (marking new entries reviewed), "stage" keeps them as drafts to review and
   * save entry by entry.
   */
  importDescriptions(campaignId: number, csvText: string, options: { apply: boolean; mode?: "save" | "stage" }): ImportReport {
    this.requireCampaign(campaignId);
    let rows: string[][];
    try {
      rows = parseCsv(csvText);
    } catch (err) {
      throw badRequest((err as Error).message);
    }
    if (rows.length === 0) throw badRequest("The file is empty.");

    const header = rows[0]!.map((h) => h.trim().toLowerCase());
    const col = (name: string) => header.indexOf(name);
    const [idCol, descriptionCol] = [col("id"), col("description")];
    const updatedCol = col("last_edited") >= 0 ? col("last_edited") : col("updated_at");
    if (idCol < 0 || descriptionCol < 0) {
      throw badRequest('The file needs an "id" column and a "description" column, like the ones the export makes.');
    }

    const report: ImportReport = { updated: [], unchanged: 0, skipped: [], problems: [], checkedForEdits: updatedCol >= 0 };
    const find = this.db.prepare("SELECT id, name, description, status, updated_at FROM entity WHERE id = ? AND campaign_id = ?");
    const seen = new Set<number>();
    const changes: { id: number; description: string }[] = [];

    rows.slice(1).forEach((row, index) => {
      const line = index + 2; // 1-based, after the header
      const rawId = (row[idCol] ?? "").trim();
      const id = /^\d+$/.test(rawId) ? Number(rawId) : NaN;
      if (!Number.isInteger(id)) {
        report.problems.push({ line, reason: `"${rawId}" isn't an entry id.` });
        return;
      }
      if (seen.has(id)) {
        report.problems.push({ line, reason: `Entry ${id} appears more than once; only its first row was used.` });
        return;
      }
      seen.add(id);
      const entity = find.get(id, campaignId) as
        | { id: number; name: string; description: string; status: string; updated_at: string }
        | undefined;
      if (!entity) {
        report.problems.push({ line, reason: `There's no entry ${id} in this campaign (it may have been merged or deleted).` });
        return;
      }
      const description = (row[descriptionCol] ?? "").trim();
      if (description === entity.description) {
        report.unchanged++;
        return;
      }
      const exportedAt = updatedCol >= 0 ? parseEditedAt(row[updatedCol] ?? "") : null;
      if (exportedAt !== null && Date.parse(entity.updated_at) > exportedAt) {
        report.skipped.push({ id, name: entity.name, reason: "Edited in the app after this file was exported." });
        return;
      }
      report.updated.push({ id, name: entity.name, before: entity.description, after: description });
      changes.push({ id, description });
    });

    if (options.apply && changes.length > 0 && options.mode === "stage") {
      this.db.transaction(() => {
        for (const change of changes) this.setDraft(change.id, change.description);
      })();
    } else if (options.apply && changes.length > 0) {
      // All or nothing: one transaction for the whole file.
      this.db.transaction(() => {
        const save = this.db.prepare(
          "UPDATE entity SET description = ?, status = CASE status WHEN 'new' THEN 'active' ELSE status END WHERE id = ?",
        );
        const clearDraft = this.db.prepare("DELETE FROM description_draft WHERE entity_id = ?");
        for (const change of changes) {
          save.run(change.description, change.id);
          clearDraft.run(change.id);
        }
      })();
    }
    return report;
  }

  /**
   * The campaign overview. Counts cover the Current view (not dismissed, not
   * orphaned), the same entries the tabs count.
   */
  overview(campaignId: number): CampaignOverview {
    this.requireCampaign(campaignId);

    const rows = this.db
      .prepare(
        `SELECT s.category,
                COUNT(*) AS total,
                SUM(s.status = 'active') AS reviewed,
                SUM(s.description <> '') AS described,
                SUM(s.image_count > 0) AS withImages,
                SUM(EXISTS (SELECT 1 FROM image i WHERE i.entity_id = s.id AND i.exported_path IS NOT NULL)) AS exported
           FROM entity_summary s
          WHERE s.campaign_id = ? AND s.status <> 'dismissed' AND s.is_orphaned = 0
          GROUP BY s.category`,
      )
      .all(campaignId) as CampaignOverview["progress"];
    const progress = CATEGORIES.map(
      (category) => rows.find((r) => r.category === category) ?? { category, total: 0, reviewed: 0, described: 0, withImages: 0, exported: 0 },
    );

    const unreviewed = this.db
      .prepare(`SELECT COUNT(*) FROM entity_summary WHERE campaign_id = ? AND status = 'new' AND is_orphaned = 0`)
      .pluck()
      .get(campaignId) as number;

    const duplicates = (
      this.db
        .prepare(
          `SELECT e.id, e.name, e.category, o.id AS other_id, o.name AS other_name, o.category AS other_category
             FROM entity e JOIN entity o ON o.id = e.possible_duplicate_of
            WHERE e.campaign_id = ? AND e.status <> 'dismissed'
            ORDER BY e.name COLLATE NOCASE`,
        )
        .all(campaignId) as (EntityRef & { other_id: number; other_name: string; other_category: Category })[]
    ).map(({ other_id, other_name, other_category, ...ref }) => ({ ...ref, other: { id: other_id, name: other_name, category: other_category } }));

    const orphaned = this.db
      .prepare(
        `SELECT id, name, category FROM entity_summary
          WHERE campaign_id = ? AND is_orphaned = 1 AND status <> 'dismissed' ORDER BY name COLLATE NOCASE`,
      )
      .all(campaignId) as EntityRef[];

    // Something I've written to search with (a saved description or a draft),
    // and nothing kept yet. Notes pulled from the doc don't count: a batch
    // search doesn't use them unless asked to.
    const readyForImages = this.db
      .prepare(
        `SELECT s.id, s.name, s.category FROM entity_summary s
          WHERE s.campaign_id = ? AND s.status <> 'dismissed' AND s.is_orphaned = 0 AND s.image_count = 0
            AND (s.description <> '' OR EXISTS (SELECT 1 FROM description_draft d WHERE d.entity_id = s.id))
          ORDER BY s.category, s.name COLLATE NOCASE`,
      )
      .all(campaignId) as EntityRef[];

    const docRows = this.db
      .prepare(
        `SELECT d.id, d.google_file_id, d.title, d.state, d.created_at, d.last_synced_at, d.last_modified_time, d.last_error,
                (SELECT COUNT(*) FROM chunk c WHERE c.document_id = d.id AND c.removed_sync_id IS NULL) AS paragraphs,
                (SELECT COUNT(*) FROM chunk c
                  WHERE c.document_id = d.id AND c.removed_sync_id IS NULL AND c.extracted_at IS NULL) AS pending,
                (SELECT MAX(r.finished_at) FROM sync_run r
                  WHERE r.document_id = d.id AND r.status = 'succeeded'
                    AND r.chunks_added + r.chunks_removed > 0) AS last_updated_at,
                (SELECT COUNT(DISTINCT m.entity_id)
                   FROM mention m JOIN chunk c ON c.id = m.chunk_id JOIN entity e ON e.id = m.entity_id
                  WHERE c.document_id = d.id AND c.removed_sync_id IS NULL AND e.status <> 'dismissed') AS entries,
                (SELECT COUNT(DISTINCT m.entity_id)
                   FROM mention m JOIN chunk c ON c.id = m.chunk_id JOIN entity e ON e.id = m.entity_id
                  WHERE c.document_id = d.id AND c.removed_sync_id IS NULL AND e.status <> 'dismissed'
                    AND NOT EXISTS (SELECT 1 FROM mention m2 JOIN chunk c2 ON c2.id = m2.chunk_id
                                     WHERE m2.entity_id = m.entity_id AND c2.removed_sync_id IS NULL
                                       AND c2.document_id <> d.id)) AS entries_only_here
           FROM document d WHERE d.campaign_id = ? AND d.state <> 'removed' ORDER BY d.id`,
      )
      .all(campaignId) as Omit<OverviewDoc, "last_sync">[];
    const lastSync = this.db.prepare(
      `SELECT status, finished_at, chunks_added, chunks_removed, entities_created FROM sync_run
        WHERE document_id = ? AND finished_at IS NOT NULL ORDER BY finished_at DESC, id DESC LIMIT 1`,
    );
    const docs: OverviewDoc[] = docRows.map((d) => ({ ...d, last_sync: (lastSync.get(d.id) as OverviewDoc["last_sync"]) ?? null }));

    const recent = this.db
      .prepare(
        `SELECT id, name, category, created_at FROM entity
          WHERE campaign_id = ? AND origin = 'extracted' AND status <> 'dismissed'
          ORDER BY created_at DESC, id DESC LIMIT 12`,
      )
      .all(campaignId) as CampaignOverview["recent"];

    return { progress, attention: { unreviewed, duplicates, orphaned, readyForImages }, docs, recent };
  }

  private requireCampaign(campaignId: number): void {
    if (!this.db.prepare("SELECT 1 FROM campaign WHERE id = ?").get(campaignId)) {
      throw notFound("That campaign doesn't exist.");
    }
  }
}
