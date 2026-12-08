import type { DB } from "../db.ts";
import type { EntityExtractor, ExtractionUsage } from "./claude.ts";
import { capitalizeFirst, isFullerName, looksLikeSameName, normalizeName } from "./names.ts";
import { renderUserMessage, type PromptLine, type RosterEntry } from "./prompt.ts";
import type { Category, ExtractionOutput } from "./schema.ts";

interface ChunkRow {
  id: number;
  heading_path: string;
  text: string;
  position: number;
  extracted_at: string | null;
}

export interface Batch {
  /** Chunks to extract from in this batch. */
  chunkIds: number[];
  /** Everything shown to Claude, in doc order: labeled chunks, context lines and gaps. */
  lines: PromptLine[];
}

export interface ExtractionResult {
  batches: number;
  chunksProcessed: number;
  chunksRemaining: number;
  entitiesCreated: number;
  mentionsCreated: number;
  groupsSuggested: number;
  linksSuggested: number;
  /** Labels in Claude's answer that didn't refer to anything real; dropped. */
  invalidReferences: number;
  usage: ExtractionUsage;
}

export interface BatchOptions {
  maxChars: number;
  maxChunks: number;
  /** How many neighboring paragraphs to show on each side as context. */
  contextRadius: number;
}

export const DEFAULT_BATCH_OPTIONS: BatchOptions = { maxChars: 7000, maxChunks: 60, contextRadius: 2 };

/**
 * Splits a doc's pending chunks into batches, in doc order, each with nearby
 * paragraphs as context. `chunks` is every live chunk of the doc.
 */
export function buildBatches(chunks: ChunkRow[], options: BatchOptions = DEFAULT_BATCH_OPTIONS): Batch[] {
  const ordered = [...chunks].sort((a, b) => a.position - b.position);
  const pendingIndexes = ordered.flatMap((c, i) => (c.extracted_at === null ? [i] : []));

  const groups: number[][] = [];
  let current: number[] = [];
  let chars = 0;
  for (const index of pendingIndexes) {
    const size = ordered[index]!.text.length;
    if (current.length > 0 && (chars + size > options.maxChars || current.length >= options.maxChunks)) {
      groups.push(current);
      current = [];
      chars = 0;
    }
    current.push(index);
    chars += size;
  }
  if (current.length > 0) groups.push(current);

  return groups.map((indexes) => {
    const inBatch = new Set(indexes);
    const shown = new Set<number>();
    for (const i of indexes) {
      for (let j = i - options.contextRadius; j <= i + options.contextRadius; j++) {
        if (j >= 0 && j < ordered.length) shown.add(j);
      }
    }
    const lines: PromptLine[] = [];
    let previous = -1;
    for (const i of [...shown].sort((a, b) => a - b)) {
      if (previous !== -1 && i !== previous + 1) lines.push({ label: "gap", headingPath: "", text: "" });
      const chunk = ordered[i]!;
      lines.push({ label: inBatch.has(i) ? `c${chunk.id}` : "ctx", headingPath: chunk.heading_path, text: chunk.text });
      previous = i;
    }
    return { chunkIds: indexes.map((i) => ordered[i]!.id), lines };
  });
}

/**
 * Turns pending chunks into entities, mentions and suggestions (SPEC.md
 * section 6, steps 5–7). Each batch is one Claude call followed by one short
 * transaction, so an interruption loses at most the batch in flight.
 */
export class ExtractionService {
  private readonly db: DB;
  private readonly extractor: EntityExtractor;
  private readonly options: BatchOptions;

  constructor(db: DB, extractor: EntityExtractor, options: BatchOptions = DEFAULT_BATCH_OPTIONS) {
    this.db = db;
    this.extractor = extractor;
    this.options = options;
  }

  pendingCount(documentId: number): number {
    return this.db
      .prepare("SELECT COUNT(*) FROM chunk WHERE document_id = ? AND removed_sync_id IS NULL AND extracted_at IS NULL")
      .pluck()
      .get(documentId) as number;
  }

  async extractDocument(documentId: number, options: { maxBatches?: number } = {}): Promise<ExtractionResult> {
    const doc = this.db.prepare("SELECT campaign_id, title FROM document WHERE id = ?").get(documentId) as
      | { campaign_id: number; title: string | null }
      | undefined;
    if (!doc) throw new Error(`Document ${documentId} doesn't exist.`);

    const chunks = this.db
      .prepare(
        `SELECT id, heading_path, text, position, extracted_at FROM chunk
          WHERE document_id = ? AND removed_sync_id IS NULL ORDER BY position`,
      )
      .all(documentId) as ChunkRow[];
    const batches = buildBatches(chunks, this.options).slice(0, options.maxBatches ?? Infinity);

    const result: ExtractionResult = {
      batches: 0, chunksProcessed: 0, chunksRemaining: 0, entitiesCreated: 0, mentionsCreated: 0,
      groupsSuggested: 0, linksSuggested: 0, invalidReferences: 0,
      usage: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
    };

    try {
      for (const batch of batches) {
        // The roster is re-read for every batch, so entities found in earlier
        // batches (and any edits I made meanwhile) are reused.
        const message = renderUserMessage(doc.title ?? "Untitled", this.roster(doc.campaign_id), batch.lines);
        const { output, usage } = await this.extractor.extract(message);
        result.usage.inputTokens += usage.inputTokens;
        result.usage.cacheReadTokens += usage.cacheReadTokens;
        result.usage.outputTokens += usage.outputTokens;

        this.db.transaction(() => this.applyBatch(doc.campaign_id, batch, output, result))();
        result.batches++;
        result.chunksProcessed += batch.chunkIds.length;
      }
    } finally {
      result.chunksRemaining = this.pendingCount(documentId);
    }
    return result;
  }

  /** Every entity in the campaign, dismissed ones included, so their mentions attach to them. */
  private roster(campaignId: number): RosterEntry[] {
    const rows = this.db
      .prepare(
        `SELECT e.id, e.category, e.name, group_concat(a.alias, char(31)) AS aliases
           FROM entity e LEFT JOIN entity_alias a ON a.entity_id = e.id
          WHERE e.campaign_id = ?
          GROUP BY e.id
          ORDER BY e.category, e.name`,
      )
      .all(campaignId) as { id: number; category: string; name: string; aliases: string | null }[];
    return rows.map((r) => ({ ...r, aliases: r.aliases ? r.aliases.split("\u001f") : [] }));
  }

  private applyBatch(campaignId: number, batch: Batch, output: ExtractionOutput, result: ExtractionResult): void {
    const batchChunks = new Set(batch.chunkIds);
    const entityInCampaign = this.db.prepare("SELECT id, category FROM entity WHERE id = ? AND campaign_id = ?");

    // 1. Resolve new entities to ids, reusing an existing entity on an exact
    //    name or alias match in the same category.
    const keyToId = new Map<string, number>();
    for (const proposed of output.new_entities) {
      const names = [proposed.name, ...proposed.aliases].map((n) => n.trim()).filter(Boolean);
      if (names.length === 0 || keyToId.has(proposed.key)) {
        result.invalidReferences++;
        continue;
      }
      const existing = this.findByAlias(campaignId, proposed.category, names);
      if (existing) {
        keyToId.set(proposed.key, existing);
        for (const alias of names) this.addAlias(existing, alias, true);
        continue;
      }
      const duplicateOf = this.findPossibleDuplicate(campaignId, proposed.category, names);
      const id = Number(
        this.db
          .prepare(
            `INSERT INTO entity (campaign_id, category, name, origin, possible_duplicate_of)
             VALUES (?, ?, ?, 'extracted', ?)`,
          )
          .run(campaignId, proposed.category, capitalizeFirst(names[0]!), duplicateOf).lastInsertRowid,
      );
      for (const alias of names) this.addAlias(id, alias);
      keyToId.set(proposed.key, id);
      result.entitiesCreated++;
    }

    const resolve = (label: string): { id: number; category: Category } | null => {
      let id: number | undefined;
      if (/^e\d+$/.test(label)) id = Number(label.slice(1));
      else id = keyToId.get(label);
      if (id === undefined) return null;
      const row = entityInCampaign.get(id, campaignId) as { id: number; category: Category } | undefined;
      return row ?? null;
    };

    // 2. Mentions: only for chunks in this batch, never for context lines.
    const insertMention = this.db.prepare(
      `INSERT OR IGNORE INTO mention (entity_id, chunk_id, surface_text, appearance_notes) VALUES (?, ?, ?, ?)`,
    );
    for (const mention of output.mentions) {
      const chunkId = /^c\d+$/.test(mention.chunk) ? Number(mention.chunk.slice(1)) : NaN;
      const entity = resolve(mention.entity);
      if (!batchChunks.has(chunkId) || !entity) {
        result.invalidReferences++;
        continue;
      }
      const surface = mention.surface_text.trim() || "(unnamed)";
      result.mentionsCreated += insertMention.run(entity.id, chunkId, surface, mention.appearance_notes.trim()).changes;
      // Names an existing entity is called by help match later mentions exactly.
      if (/^e\d+$/.test(mention.entity) && surface.length <= 60 && /\p{Lu}/u.test(surface)) {
        this.addAlias(entity.id, surface, true);
      }
    }

    // 3. Suggestions.
    for (const pair of output.versions) {
      const a = resolve(pair.entity);
      const b = resolve(pair.version_of);
      if (!a || !b || a.id === b.id || a.category !== b.category) {
        result.invalidReferences++;
        continue;
      }
      if (this.suggestGroup(campaignId, a.id, b.id, a.category)) result.groupsSuggested++;
    }
    for (const link of output.battlemap_links) {
      const scene = resolve(link.scene);
      const map = resolve(link.battlemap);
      if (!scene || !map || scene.category !== "scene" || map.category !== "battlemap") {
        result.invalidReferences++;
        continue;
      }
      if (this.suggestLink(campaignId, scene.id, map.id)) result.linksSuggested++;
    }

    // 4. Mark the batch's chunks done, whether or not they mentioned anything.
    const done = this.db.prepare("UPDATE chunk SET extracted_at = ? WHERE id = ?");
    const now = new Date().toISOString();
    for (const id of batch.chunkIds) done.run(now, id);
  }

  private findByAlias(campaignId: number, category: string, names: string[]): number | null {
    const find = this.db.prepare(
      `SELECT e.id FROM entity_alias a JOIN entity e ON e.id = a.entity_id
        WHERE e.campaign_id = ? AND e.category = ? AND a.normalized = ? LIMIT 1`,
    );
    for (const name of names) {
      const id = find.pluck().get(campaignId, category, normalizeName(name)) as number | undefined;
      if (id !== undefined) return id;
    }
    return null;
  }

  /**
   * An existing entity that a new one might duplicate, or null. Within the
   * same category, similar names count (see looksLikeSameName). Across
   * categories only an exact name match counts, which catches the same thing
   * filed under two categories without flagging "Ravenscrest" against
   * "Royal heirlooms of Ravenscrest".
   */
  private findPossibleDuplicate(campaignId: number, category: string, names: string[]): number | null {
    const normalized = names.map(normalizeName).filter(Boolean);
    const aliases = this.db
      .prepare(
        `SELECT a.entity_id, a.normalized, e.category FROM entity_alias a JOIN entity e ON e.id = a.entity_id
          WHERE e.campaign_id = ?
          ORDER BY e.category = ? DESC, e.id`,
      )
      .all(campaignId, category) as { entity_id: number; normalized: string; category: string }[];
    for (const alias of aliases) {
      const sameCategory = alias.category === category;
      if (normalized.some((n) => n === alias.normalized || (sameCategory && looksLikeSameName(n, alias.normalized, category)))) {
        return alias.entity_id;
      }
    }
    return null;
  }

  /**
   * Records another name for an entity. With `mayRename`, an entity I haven't
   * touched yet takes the new name if it's a fuller version of the current one
   * ("Curtis" -> "Curtis Aberdee"; see isFullerName), since early mentions
   * often use short names.
   */
  private addAlias(entityId: number, alias: string, mayRename = false): void {
    const normalized = normalizeName(alias);
    if (!normalized) return;
    this.db
      .prepare("INSERT OR IGNORE INTO entity_alias (entity_id, alias, normalized) VALUES (?, ?, ?)")
      .run(entityId, alias.trim(), normalized);
    if (!mayRename) return;

    const entity = this.db.prepare("SELECT name, status, origin FROM entity WHERE id = ?").get(entityId) as
      { name: string; status: string; origin: string };
    if (entity.status !== "new" || entity.origin !== "extracted") return;
    if (isFullerName(entity.name, alias)) {
      this.db.prepare("UPDATE entity SET name = ? WHERE id = ?").run(capitalizeFirst(alias), entityId);
    }
  }

  /**
   * Puts two entities in a suggested group unless I've already decided about
   * either one, the pair was rejected, or they're already grouped elsewhere.
   */
  private suggestGroup(campaignId: number, a: number, b: number, category: Category): boolean {
    const [low, high] = a < b ? [a, b] : [b, a];
    const rejected = this.db
      .prepare("SELECT 1 FROM suggestion_rejection WHERE kind = 'group' AND first_entity_id = ? AND second_entity_id = ?")
      .get(low, high);
    if (rejected) return false;

    const get = this.db.prepare("SELECT id, name, group_id, group_source FROM entity WHERE id = ?");
    const ea = get.get(a) as { id: number; name: string; group_id: number | null; group_source: string };
    const eb = get.get(b) as { id: number; name: string; group_id: number | null; group_source: string };
    if (ea.group_id !== null && ea.group_id === eb.group_id) return false;

    // Versions of each other aren't duplicates, so a duplicate hint between them is cleared.
    this.db
      .prepare(
        `UPDATE entity SET possible_duplicate_of = NULL
          WHERE (id = ? AND possible_duplicate_of = ?) OR (id = ? AND possible_duplicate_of = ?)`,
      )
      .run(a, b, b, a);

    const join = this.db.prepare("UPDATE entity SET group_id = ?, group_source = 'suggested' WHERE id = ?");
    if (ea.group_id === null && eb.group_id === null) {
      if (ea.group_source === "manual" || eb.group_source === "manual") return false;
      const groupId = Number(
        this.db
          .prepare("INSERT INTO entity_group (campaign_id, label, category, origin) VALUES (?, ?, ?, 'suggested')")
          .run(campaignId, `${eb.name} / ${ea.name}`, category).lastInsertRowid,
      );
      join.run(groupId, a);
      join.run(groupId, b);
      return true;
    }
    // One is already grouped: add the other to that group, if it's free to move.
    const [grouped, loose] = ea.group_id !== null ? [ea, eb] : [eb, ea];
    if (loose.group_id !== null || loose.group_source === "manual") return false;
    join.run(grouped.group_id, loose.id);
    return true;
  }

  /** Links a scene to a battlemap unless the pair is already linked (directly or via groups) or was rejected. */
  private suggestLink(campaignId: number, sceneId: number, battlemapId: number): boolean {
    const rejected = this.db
      .prepare("SELECT 1 FROM suggestion_rejection WHERE kind = 'link' AND first_entity_id = ? AND second_entity_id = ?")
      .get(sceneId, battlemapId);
    const linked = this.db
      .prepare("SELECT 1 FROM linked_entity_pair WHERE scene_id = ? AND battlemap_id = ?")
      .get(sceneId, battlemapId);
    if (rejected || linked) return false;
    this.db
      .prepare(
        `INSERT INTO scene_battlemap_link (campaign_id, scene_entity_id, battlemap_entity_id, origin)
         VALUES (?, ?, ?, 'suggested')`,
      )
      .run(campaignId, sceneId, battlemapId);
    return true;
  }
}
