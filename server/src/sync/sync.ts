import type { DB } from "../db.ts";
import { badRequest, conflict, notFound } from "../errors.ts";
import type { ExtractionResult, ExtractionService } from "../extract/extraction.ts";
import { GoogleNotConnectedError } from "../google/auth.ts";
import { extractParagraphs } from "./chunker.ts";
import { diffChunks, type LiveChunk } from "./diff.ts";
import {
  DocUnavailableError,
  fetchDocContent,
  fetchDocMeta,
  parseDocId,
  type DriveFileMeta,
  type GoogleApi,
} from "./google-docs.ts";

export type DocumentState = "active" | "paused" | "removed" | "unavailable";

export interface DocumentRow {
  id: number;
  campaign_id: number;
  google_file_id: string;
  title: string | null;
  state: DocumentState;
  last_version: string | null;
  last_modified_time: string | null;
  /** The last time the app was in sync with the doc: a successful check, whether or not it found changes. */
  last_synced_at: string | null;
  last_error: string | null;
  created_at: string;
}

export interface DocumentSummary extends DocumentRow {
  live_chunks: number;
  pending_extraction: number;
  /** The last time a sync brought in updates (paragraphs added or removed), from the sync history. */
  last_updated_at: string | null;
}

export interface SyncResult {
  syncRunId: number;
  documentId: number;
  status: "succeeded" | "skipped" | "failed";
  chunksAdded: number;
  chunksRemoved: number;
  chunksUnchanged: number;
  entitiesCreated: number;
  /** Extraction details, when extraction ran and finished. */
  extraction?: ExtractionResult;
  /** Why the sync failed, or why extraction stopped after a successful diff. */
  error: string | null;
}

export interface RemoveResult {
  syncRunId: number;
  chunksRemoved: number;
  entitiesDeleted: number;
}

const now = () => new Date().toISOString();

/** SQL for a doc's new state after a sync: a paused doc synced by hand stays paused. */
const KEEP_PAUSED_ELSE = (state: "active" | "unavailable") => `CASE state WHEN 'paused' THEN 'paused' ELSE '${state}' END`;

/**
 * Keeps a campaign's chunks in step with its Google Docs (SPEC.md section 6).
 *
 * Network calls happen outside transactions. Each write to the database is one
 * short transaction, so the UI's own writes are never blocked for long and a
 * failure never leaves a half-applied diff.
 */
export class SyncService {
  private readonly db: DB;
  private readonly google: GoogleApi;
  /** Turns new chunks into entities after each diff. Optional so sync can be tested on its own. */
  private readonly extraction: ExtractionService | undefined;
  /** Documents with a sync in progress, so two syncs of one doc never overlap. */
  private readonly running = new Set<number>();

  constructor(db: DB, google: GoogleApi, extraction?: ExtractionService) {
    this.db = db;
    this.google = google;
    this.extraction = extraction;
    // A run still marked 'running' at startup was cut off by a restart. Its
    // writes either all happened or none did, so it only needs closing out.
    db.prepare(
      `UPDATE sync_run SET status = 'failed', finished_at = ?, error = 'Interrupted: the server stopped during this sync.'
        WHERE status = 'running'`,
    ).run(now());
  }

  listDocuments(campaignId: number): DocumentSummary[] {
    this.requireCampaign(campaignId);
    return this.db
      .prepare(
        `SELECT d.*,
                (SELECT COUNT(*) FROM chunk c
                  WHERE c.document_id = d.id AND c.removed_sync_id IS NULL) AS live_chunks,
                (SELECT COUNT(*) FROM chunk c
                  WHERE c.document_id = d.id AND c.removed_sync_id IS NULL AND c.extracted_at IS NULL) AS pending_extraction,
                (SELECT MAX(r.finished_at) FROM sync_run r
                  WHERE r.document_id = d.id AND r.status = 'succeeded'
                    AND r.chunks_added + r.chunks_removed > 0) AS last_updated_at
           FROM document d
          WHERE d.campaign_id = ?
          ORDER BY d.created_at, d.id`,
      )
      .all(campaignId) as DocumentSummary[];
  }

  /** Adds a doc to a campaign (or reactivates it if it was removed) and runs its first sync. */
  async addDocument(campaignId: number, urlOrId: string): Promise<{ document: DocumentRow; sync: SyncResult }> {
    this.requireCampaign(campaignId);
    const fileId = parseDocId(urlOrId);
    if (!fileId) throw badRequest("That doesn't look like a Google Docs link.");

    const existing = this.db
      .prepare("SELECT * FROM document WHERE campaign_id = ? AND google_file_id = ?")
      .get(campaignId, fileId) as DocumentRow | undefined;
    if (existing && existing.state !== "removed") {
      throw conflict(`"${existing.title ?? "That doc"}" is already in this campaign.`);
    }

    let meta: DriveFileMeta;
    try {
      meta = await fetchDocMeta(this.google, fileId);
    } catch (err) {
      if (err instanceof DocUnavailableError) throw badRequest(`Can't add the doc: ${err.message}`);
      throw err;
    }

    let documentId: number;
    if (existing) {
      // Previously removed: bring it back. Clearing last_version forces a full fetch.
      this.db
        .prepare("UPDATE document SET state = 'active', title = ?, last_version = NULL, last_error = NULL WHERE id = ?")
        .run(meta.name, existing.id);
      documentId = existing.id;
    } else {
      documentId = Number(
        this.db
          .prepare("INSERT INTO document (campaign_id, google_file_id, title) VALUES (?, ?, ?)")
          .run(campaignId, fileId, meta.name).lastInsertRowid,
      );
    }

    const sync = await this.syncDocument(documentId);
    return { document: this.getDocument(documentId), sync };
  }

  /**
   * Syncs every active or unavailable doc in a campaign, one at a time. With
   * `includePaused`, paused docs are synced too (a manual catch-up) and stay paused.
   */
  async syncCampaign(campaignId: number, options: { includePaused?: boolean } = {}): Promise<SyncResult[]> {
    this.requireCampaign(campaignId);
    const states = options.includePaused ? ["active", "unavailable", "paused"] : ["active", "unavailable"];
    const ids = this.db
      .prepare(
        `SELECT id FROM document WHERE campaign_id = ? AND state IN (${states.map(() => "?").join(", ")}) ORDER BY id`,
      )
      .pluck()
      .all(campaignId, ...states) as number[];
    const results: SyncResult[] = [];
    for (const id of ids) {
      if (this.running.has(id)) continue;
      results.push(await this.syncDocument(id, { includePaused: options.includePaused }));
    }
    return results;
  }

  /**
   * Syncs one doc: a cheap Drive check for changes, then (if changed) a fetch,
   * chunk and diff, applied in one short transaction. A paused doc is only
   * synced with `includePaused`, and stays paused afterward.
   */
  async syncDocument(documentId: number, options: { force?: boolean; includePaused?: boolean } = {}): Promise<SyncResult> {
    const doc = this.getDocument(documentId);
    if ((doc.state === "paused" && !options.includePaused) || doc.state === "removed") {
      throw conflict(
        doc.state === "paused"
          ? `"${doc.title ?? "This doc"}" is cold (auto-sync paused), so it's only synced with the cold docs included.`
          : `"${doc.title ?? "This doc"}" was removed, so it isn't synced.`,
      );
    }
    if (this.running.has(documentId)) throw conflict(`"${doc.title ?? "This doc"}" is already syncing.`);
    this.running.add(documentId);
    try {
      const result = await this.fetchAndDiff(doc, options);
      // Extraction also runs after a skipped diff, to finish chunks left
      // pending by an earlier interrupted or failed extraction.
      if (result.status !== "failed") await this.extractPending(result);
      return result;
    } finally {
      this.running.delete(documentId);
    }
  }

  /** Runs extraction for a doc's pending chunks and records the outcome on the sync run. */
  private async extractPending(result: SyncResult): Promise<void> {
    if (!this.extraction || this.extraction.pendingCount(result.documentId) === 0) return;
    try {
      const extraction = await this.extraction.extractDocument(result.documentId);
      result.entitiesCreated = extraction.entitiesCreated;
      result.extraction = extraction;
      this.db.prepare("UPDATE sync_run SET entities_created = ? WHERE id = ?").run(extraction.entitiesCreated, result.syncRunId);
    } catch (err) {
      // Batches saved before the failure stay saved; the rest are retried next sync.
      const message = `Extraction stopped: ${err instanceof Error ? err.message : String(err)}`;
      result.error = message;
      result.extraction = undefined;
      this.db.transaction(() => {
        this.db.prepare("UPDATE sync_run SET error = ? WHERE id = ?").run(message, result.syncRunId);
        this.db.prepare("UPDATE document SET last_error = ? WHERE id = ?").run(message, result.documentId);
      })();
    }
  }

  /** The Google half of a sync: change check, then fetch, chunk and diff. Never throws for doc problems. */
  private async fetchAndDiff(doc: DocumentRow, options: { force?: boolean }): Promise<SyncResult> {
    const documentId = doc.id;
    const syncRunId = Number(this.db.prepare("INSERT INTO sync_run (document_id) VALUES (?)").run(documentId).lastInsertRowid);
    const result: SyncResult = {
      syncRunId, documentId, status: "failed", chunksAdded: 0, chunksRemoved: 0, chunksUnchanged: 0,
      entitiesCreated: 0, error: null,
    };

    try {
      const meta = await fetchDocMeta(this.google, doc.google_file_id);

      if (!options.force && doc.last_version !== null && meta.version === doc.last_version) {
        this.db.transaction(() => {
          this.db
            // Finding no changes still means the app is in sync with the doc.
            .prepare(`UPDATE document SET state = ${KEEP_PAUSED_ELSE("active")}, title = ?, last_synced_at = ?, last_error = NULL WHERE id = ?`)
            .run(meta.name, now(), documentId);
          this.finishRun(syncRunId, "skipped", meta.version, result);
        })();
        result.status = "skipped";
        return result;
      }

      // If the doc is edited between these two requests, the stored version is
      // older than the content. The next sync then sees a "new" version and
      // finds nothing to change, so this is harmless.
      const content = await fetchDocContent(this.google, doc.google_file_id);
      const paragraphs = extractParagraphs(content);

      this.db.transaction(() => {
        const live = this.db
          .prepare(
            `SELECT id, content_hash, occurrence, position, heading_path
               FROM chunk WHERE document_id = ? AND removed_sync_id IS NULL`,
          )
          .all(documentId) as LiveChunk[];
        const diff = diffChunks(live, paragraphs);

        const move = this.db.prepare("UPDATE chunk SET position = ?, heading_path = ? WHERE id = ?");
        for (const u of diff.unchanged) if (u.moved) move.run(u.position, u.headingPath, u.id);

        const remove = this.db.prepare("UPDATE chunk SET removed_sync_id = ? WHERE id = ?");
        for (const id of diff.removedIds) remove.run(syncRunId, id);

        const insert = this.db.prepare(
          `INSERT INTO chunk (document_id, content_hash, occurrence, heading_path, text, position, added_sync_id)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const p of diff.added) {
          insert.run(documentId, p.hash, p.occurrence, p.headingPath, p.text, p.position, syncRunId);
        }

        this.db
          .prepare(
            `UPDATE document
                SET state = ${KEEP_PAUSED_ELSE("active")}, title = ?, last_version = ?, last_modified_time = ?,
                    last_synced_at = ?, last_error = NULL
              WHERE id = ?`,
          )
          .run(meta.name, meta.version, meta.modifiedTime, now(), documentId);

        result.chunksAdded = diff.added.length;
        result.chunksRemoved = diff.removedIds.length;
        result.chunksUnchanged = diff.unchanged.length;
        this.finishRun(syncRunId, "succeeded", meta.version, result);
      })();
      result.status = "succeeded";
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      result.error = message;
      this.db.transaction(() => {
        if (err instanceof DocUnavailableError) {
          this.db
            .prepare(`UPDATE document SET state = ${KEEP_PAUSED_ELSE("unavailable")}, last_error = ? WHERE id = ?`)
            .run(message, documentId);
        } else {
          this.db.prepare("UPDATE document SET last_error = ? WHERE id = ?").run(message, documentId);
        }
        this.finishRun(syncRunId, "failed", null, result);
      })();
      if (err instanceof GoogleNotConnectedError) throw conflict(message);
      return result;
    }
  }

  pause(documentId: number): DocumentRow {
    const doc = this.getDocument(documentId);
    if (doc.state !== "active" && doc.state !== "unavailable") {
      throw conflict(doc.state === "paused" ? "Auto-sync is already paused for that doc." : `Can't pause a ${doc.state} doc.`);
    }
    if (this.running.has(documentId)) throw conflict("Wait for the current sync to finish.");
    this.db.prepare("UPDATE document SET state = 'paused' WHERE id = ?").run(documentId);
    return this.getDocument(documentId);
  }

  /** Starts tracking a paused doc again, and syncs it right away to catch up on edits made meanwhile. */
  async resume(documentId: number): Promise<{ document: DocumentRow; sync: SyncResult }> {
    const doc = this.getDocument(documentId);
    if (doc.state !== "paused") throw conflict(`Only cold docs can have auto-sync resumed; this one is ${doc.state}.`);
    this.db.prepare("UPDATE document SET state = 'active' WHERE id = ?").run(documentId);
    const sync = await this.syncDocument(documentId);
    return { document: this.getDocument(documentId), sync };
  }

  /**
   * Removes a doc from its campaign: its chunks are marked removed in a final
   * sync run, so entities only it mentioned become orphaned. With
   * `deleteUntouched`, those orphans are deleted too if I never touched them.
   */
  remove(documentId: number, options: { deleteUntouched?: boolean } = {}): RemoveResult {
    const doc = this.getDocument(documentId);
    if (doc.state === "removed") throw conflict("That doc was already removed.");
    if (this.running.has(documentId)) throw conflict("Wait for the current sync to finish.");

    return this.db.transaction(() => {
      const syncRunId = Number(this.db.prepare("INSERT INTO sync_run (document_id) VALUES (?)").run(documentId).lastInsertRowid);

      // Entities this doc mentions, captured before its chunks are removed.
      const mentioned = this.db
        .prepare(
          `SELECT DISTINCT m.entity_id FROM mention m JOIN chunk c ON c.id = m.chunk_id
            WHERE c.document_id = ? AND c.removed_sync_id IS NULL`,
        )
        .pluck()
        .all(documentId) as number[];

      const chunksRemoved = this.db
        .prepare("UPDATE chunk SET removed_sync_id = ? WHERE document_id = ? AND removed_sync_id IS NULL")
        .run(syncRunId, documentId).changes;
      this.db.prepare("UPDATE document SET state = 'removed', last_error = NULL WHERE id = ?").run(documentId);

      let entitiesDeleted = 0;
      if (options.deleteUntouched && mentioned.length > 0) {
        const deleteUntouched = this.db.prepare(
          `DELETE FROM entity
            WHERE id = ?
              AND origin = 'extracted' AND status = 'new' AND description = ''
              AND group_id IS NULL AND group_source = 'none'
              AND (SELECT is_orphaned FROM entity_summary WHERE id = entity.id) = 1
              AND NOT EXISTS (SELECT 1 FROM image i WHERE i.entity_id = entity.id)
              AND NOT EXISTS (SELECT 1 FROM image_request r WHERE r.entity_id = entity.id)
              AND NOT EXISTS (SELECT 1 FROM scene_battlemap_link l
                               WHERE l.scene_entity_id = entity.id OR l.battlemap_entity_id = entity.id)
              -- More than one alias means I merged something into it.
              AND (SELECT COUNT(*) FROM entity_alias a WHERE a.entity_id = entity.id) <= 1`,
        );
        for (const id of mentioned) entitiesDeleted += deleteUntouched.run(id).changes;
      }

      this.db
        .prepare(
          `UPDATE sync_run SET status = 'succeeded', finished_at = ?, chunks_removed = ?, doc_version = ?
            WHERE id = ?`,
        )
        .run(now(), chunksRemoved, doc.last_version, syncRunId);
      return { syncRunId, chunksRemoved, entitiesDeleted };
    })();
  }

  getDocument(documentId: number): DocumentRow {
    const doc = this.db.prepare("SELECT * FROM document WHERE id = ?").get(documentId) as DocumentRow | undefined;
    if (!doc) throw notFound("That doc doesn't exist.");
    return doc;
  }

  private requireCampaign(campaignId: number): void {
    if (!this.db.prepare("SELECT 1 FROM campaign WHERE id = ?").get(campaignId)) {
      throw notFound("That campaign doesn't exist.");
    }
  }

  private finishRun(syncRunId: number, status: SyncResult["status"], version: string | null, r: SyncResult): void {
    this.db
      .prepare(
        `UPDATE sync_run
            SET status = ?, finished_at = ?, doc_version = ?, chunks_added = ?, chunks_removed = ?,
                chunks_unchanged = ?, error = ?
          WHERE id = ?`,
      )
      .run(status, now(), version, r.chunksAdded, r.chunksRemoved, r.chunksUnchanged, r.error, syncRunId);
  }
}
