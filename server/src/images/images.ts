import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { DB } from "../db.ts";
import { badRequest, conflict, notFound } from "../errors.ts";
import type { Category } from "../extract/schema.ts";
import { downloadImage, type DownloadError } from "./download.ts";
import type { QueryWriter } from "./queries.ts";
import type { FoundImage, ImageSource } from "./sources.ts";

export interface CandidateRow {
  id: number;
  request_id: number;
  source: "brave" | "openverse" | "generated";
  image_url: string;
  thumbnail_url: string | null;
  page_url: string | null;
  title: string | null;
  width: number | null;
  height: number | null;
  rank: number;
  decision: "pending" | "kept" | "rejected";
}

export interface ImageRow {
  id: number;
  entity_id: number;
  candidate_id: number | null;
  file_path: string;
  mime_type: string;
  width: number | null;
  height: number | null;
  created_at: string;
  /** Where the last export copied this image, if it has been exported. */
  exported_path: string | null;
  /** The same location as Foundry names it (relative to its Data folder). */
  foundry_path?: string | null;
}

export interface SearchRun {
  id: number;
  description_snapshot: string;
  queries: string[];
  created_at: string;
  candidates: CandidateRow[];
}

export interface EntityImages {
  images: ImageRow[];
  /** Most recent searches first, with their candidates. */
  searches: SearchRun[];
}

export interface SearchResult extends SearchRun {
  /** Sources that failed for some query; the search still returns what the others found. */
  warnings: string[];
}

export interface BatchStatus {
  id: number;
  total: number;
  done: number;
  failed: number;
  skipped: number;
  running: boolean;
  /** The entry being searched right now. */
  current: string | null;
  errors: string[];
}

interface EntityForSearch {
  id: number;
  campaign_id: number;
  category: Category;
  name: string;
  description: string;
  status: string;
}

/** Image search and kept images for entries (SPEC.md section 4, steps 5–6). */
export class ImageService {
  private readonly db: DB;
  private readonly dataDir: string;
  private readonly sources: ImageSource[];
  private readonly queries: QueryWriter | undefined;
  private readonly download: typeof downloadImage;
  private readonly batches = new Map<number, BatchStatus>();
  private nextBatchId = 1;

  constructor(
    db: DB,
    options: { dataDir: string; sources: ImageSource[]; queries?: QueryWriter; download?: typeof downloadImage },
  ) {
    this.db = db;
    this.dataDir = options.dataDir;
    this.sources = options.sources;
    this.queries = options.queries;
    // Tests substitute a fake: the real one refuses local addresses, by design.
    this.download = options.download ?? downloadImage;
  }

  get searchEnabled(): boolean {
    return this.sources.length > 0;
  }

  forEntity(entityId: number, searchLimit = 5): EntityImages {
    this.requireEntity(entityId);
    const images = this.db
      .prepare(
        `SELECT i.id, i.entity_id, i.candidate_id, i.file_path, i.mime_type, i.width, i.height, i.created_at, i.exported_path,
                c.export_folder
           FROM image i JOIN entity e ON e.id = i.entity_id JOIN campaign c ON c.id = e.campaign_id
          WHERE i.entity_id = ? ORDER BY i.created_at, i.id`,
      )
      .all(entityId)
      .map((row) => {
        const { export_folder, ...image } = row as ImageRow & { export_folder: string | null };
        const foundry_path =
          image.exported_path && export_folder && image.exported_path.startsWith(export_folder)
            ? path.relative(export_folder, image.exported_path).split(path.sep).join("/")
            : null;
        return { ...image, foundry_path };
      });
    const requests = this.db
      .prepare("SELECT id, description_snapshot, queries, created_at FROM image_request WHERE entity_id = ? ORDER BY created_at DESC, id DESC LIMIT ?")
      .all(entityId, searchLimit) as { id: number; description_snapshot: string; queries: string; created_at: string }[];
    const candidatesFor = this.db.prepare("SELECT * FROM image_candidate WHERE request_id = ? ORDER BY rank");
    const searches = requests.map((r) => ({
      ...r,
      queries: JSON.parse(r.queries) as string[],
      candidates: candidatesFor.all(r.id) as CandidateRow[],
    }));
    return { images, searches };
  }

  /**
   * Runs an image search for an entry. Without `queries`, Claude writes them
   * from the description (or the doc's notes). `description` is the text in
   * the description box when the search started, saved or not; without it
   * (batch search), the saved description is used. The search is saved with
   * the description and queries it actually used.
   */
  async search(entityId: number, options: { queries?: string[]; description?: string } = {}): Promise<SearchResult> {
    if (!this.searchEnabled) throw conflict("Image search isn't set up: add BRAVE_API_KEY to .env and restart the app.");
    const entity = this.requireEntity(entityId);
    const written = options.description !== undefined ? options.description.trim() : entity.description;
    const description = written || this.docNotes(entityId).join("; ");

    let queries = (options.queries ?? []).map((q) => q.trim()).filter(Boolean).slice(0, 5);
    if (queries.length === 0) {
      if (!this.queries) throw conflict("Writing search queries needs ANTHROPIC_API_KEY in .env. You can also type your own queries.");
      queries = await this.queries.write({
        category: entity.category,
        name: entity.name,
        description,
        aliases: this.db.prepare("SELECT alias FROM entity_alias WHERE entity_id = ?").pluck().all(entityId) as string[],
        excerpts: this.excerpts(entityId),
      });
    }

    // Every query on every source that handles this category, in parallel.
    // A failing source is reported, not fatal.
    const sources = this.sources.filter((s) => !s.categories || s.categories.includes(entity.category));
    if (sources.length === 0) throw conflict(`No image source is set up for ${entity.category}s. Add BRAVE_API_KEY to .env.`);
    const warnings: string[] = [];
    const lists = await Promise.all(
      queries.flatMap((query) =>
        sources.map((source) =>
          source.search(query).catch((err: Error) => {
            warnings.push(`${source.name}: ${err.message}`);
            return [] as FoundImage[];
          }),
        ),
      ),
    );
    if (lists.every((l) => l.length === 0) && warnings.length === lists.length) {
      throw conflict(`The image search failed. ${[...new Set(warnings)].join(" ")}`);
    }

    // Take results round-robin across query/source lists so the top of the grid is varied.
    const merged: FoundImage[] = [];
    const seen = new Set<string>();
    for (let i = 0; lists.some((l) => i < l.length); i++) {
      for (const list of lists) {
        const found = list[i];
        if (found && !seen.has(found.imageUrl)) {
          seen.add(found.imageUrl);
          merged.push(found);
        }
      }
    }

    const requestId = this.db.transaction(() => {
      const id = Number(
        this.db
          .prepare("INSERT INTO image_request (entity_id, kind, description_snapshot, queries) VALUES (?, 'search', ?, ?)")
          .run(entityId, description, JSON.stringify(queries)).lastInsertRowid,
      );
      const insert = this.db.prepare(
        `INSERT OR IGNORE INTO image_candidate (request_id, source, image_url, thumbnail_url, page_url, title, width, height, rank)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      merged.forEach((f, rank) => insert.run(id, f.source, f.imageUrl, f.thumbnailUrl, f.pageUrl, f.title, f.width, f.height, rank));
      return id;
    })();

    const run = this.forEntity(entityId, 1).searches.find((s) => s.id === requestId)!;
    return { ...run, warnings: [...new Set(warnings)] };
  }

  /**
   * Keeps a candidate: downloads it and stores it with the entry. If the
   * original can't be downloaded (many sites block it), the search engine's
   * smaller preview copy is kept instead, and the result says so.
   */
  async keep(candidateId: number): Promise<{ image: ImageRow; usedPreview: boolean }> {
    const candidate = this.db
      .prepare(
        `SELECT c.*, r.entity_id FROM image_candidate c JOIN image_request r ON r.id = c.request_id WHERE c.id = ?`,
      )
      .get(candidateId) as (CandidateRow & { entity_id: number }) | undefined;
    if (!candidate) throw notFound("That search result doesn't exist.");

    let usedPreview = false;
    let file;
    try {
      file = await this.download(candidate.image_url);
    } catch (err) {
      if (!candidate.thumbnail_url) throw badRequest((err as DownloadError).message);
      try {
        file = await this.download(candidate.thumbnail_url);
        usedPreview = true;
      } catch {
        throw badRequest((err as DownloadError).message);
      }
    }

    const sha256 = createHash("sha256").update(file.bytes).digest("hex");
    const existing = this.db.prepare("SELECT * FROM image WHERE entity_id = ? AND sha256 = ?").get(candidate.entity_id, sha256) as
      | ImageRow
      | undefined;
    if (existing) {
      this.db.prepare("UPDATE image_candidate SET decision = 'kept' WHERE id = ?").run(candidateId);
      return { image: existing, usedPreview };
    }

    // Named by content, so the same file is never stored twice for one entry.
    const relative = path.join("images", String(candidate.entity_id), `${sha256.slice(0, 32)}.${file.extension}`);
    const absolute = path.join(this.dataDir, relative);
    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, file.bytes);

    try {
      const image = this.db.transaction(() => {
        const id = Number(
          this.db
            .prepare(
              `INSERT INTO image (entity_id, candidate_id, file_path, sha256, mime_type, width, height)
               VALUES (?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              candidate.entity_id, candidateId, relative, sha256, file.mimeType,
              usedPreview ? null : candidate.width, usedPreview ? null : candidate.height,
            ).lastInsertRowid,
        );
        this.db.prepare("UPDATE image_candidate SET decision = 'kept' WHERE id = ?").run(candidateId);
        this.db.prepare("UPDATE entity SET status = 'active' WHERE id = ? AND status = 'new'").run(candidate.entity_id);
        return this.db.prepare("SELECT * FROM image WHERE id = ?").get(id) as ImageRow;
      })();
      return { image, usedPreview };
    } catch (err) {
      rmSync(absolute, { force: true }); // don't leave a file the database doesn't know about
      throw err;
    }
  }

  /** Marks a candidate as not wanted, or back to undecided. */
  decide(candidateId: number, decision: "rejected" | "pending"): CandidateRow {
    const changed = this.db
      .prepare("UPDATE image_candidate SET decision = ? WHERE id = ? AND decision <> 'kept'")
      .run(decision, candidateId).changes;
    if (!changed && !this.db.prepare("SELECT 1 FROM image_candidate WHERE id = ?").get(candidateId)) {
      throw notFound("That search result doesn't exist.");
    }
    return this.db.prepare("SELECT * FROM image_candidate WHERE id = ?").get(candidateId) as CandidateRow;
  }

  /** Removes a kept image and its file. Its search result goes back to undecided. */
  deleteImage(imageId: number): void {
    const image = this.db.prepare("SELECT * FROM image WHERE id = ?").get(imageId) as ImageRow | undefined;
    if (!image) throw notFound("That image doesn't exist.");
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM image WHERE id = ?").run(imageId);
      if (image.candidate_id !== null) {
        this.db.prepare("UPDATE image_candidate SET decision = 'pending' WHERE id = ?").run(image.candidate_id);
      }
    })();
    rmSync(path.join(this.dataDir, image.file_path), { force: true });
  }

  /** Where a kept image's file is, for serving it. */
  filePath(imageId: number): { absolute: string; mimeType: string } {
    const image = this.db.prepare("SELECT file_path, mime_type FROM image WHERE id = ?").get(imageId) as
      | { file_path: string; mime_type: string }
      | undefined;
    if (!image) throw notFound("That image doesn't exist.");
    const absolute = path.join(this.dataDir, image.file_path);
    if (!existsSync(absolute)) throw notFound("That image's file is missing.");
    return { absolute, mimeType: image.mime_type };
  }

  /**
   * Deletes image files no row refers to any more. Deleting or merging
   * entries removes rows through the database's cascades, which can't touch
   * files, so this runs at startup to tidy up.
   */
  removeOrphanFiles(): number {
    const root = path.join(this.dataDir, "images");
    if (!existsSync(root)) return 0;
    const known = new Set(this.db.prepare("SELECT file_path FROM image").pluck().all() as string[]);
    let removed = 0;
    for (const dir of readdirSync(root)) {
      const dirPath = path.join(root, dir);
      if (!statSync(dirPath).isDirectory()) continue;
      for (const file of readdirSync(dirPath)) {
        if (!known.has(path.join("images", dir, file))) {
          rmSync(path.join(dirPath, file), { force: true });
          removed++;
        }
      }
      if (readdirSync(dirPath).length === 0) rmSync(dirPath, { recursive: true, force: true });
    }
    return removed;
  }

  // --- batch search --------------------------------------------------------------

  /**
   * Starts searching for several entries, one after another, in the
   * background. Returns at once with a status to poll.
   *
   * What each search is based on, in order: the entry's unsaved draft (unless
   * `useDrafts` is false), its saved description, and, only with
   * `useDocNotes`, the appearance notes pulled from the doc. An entry with none
   * of these is skipped: there's nothing to search for yet.
   */
  startBatch(
    campaignId: number,
    entityIds: number[],
    options: { useDrafts?: boolean; useDocNotes?: boolean } = {},
  ): BatchStatus {
    const useDrafts = options.useDrafts ?? true;
    const useDocNotes = options.useDocNotes ?? false;
    if (!this.searchEnabled) throw conflict("Image search isn't set up: add BRAVE_API_KEY to .env and restart the app.");
    if (!this.queries) throw conflict("Batch search needs ANTHROPIC_API_KEY in .env to write queries.");
    if ([...this.batches.values()].some((b) => b.running)) throw conflict("A batch search is already running.");

    const entities = entityIds
      .map((id) => this.db.prepare("SELECT id, name, campaign_id FROM entity WHERE id = ?").get(id) as
        | { id: number; name: string; campaign_id: number }
        | undefined)
      .filter((e): e is { id: number; name: string; campaign_id: number } => e !== undefined && e.campaign_id === campaignId);
    if (entities.length === 0) throw badRequest("None of those entries are in this campaign.");

    const status: BatchStatus = {
      id: this.nextBatchId++, total: entities.length, done: 0, failed: 0, skipped: 0, running: true, current: null, errors: [],
    };
    this.batches.set(status.id, status);

    void (async () => {
      for (const entity of entities) {
        status.current = entity.name;
        const entry = this.requireEntity(entity.id);
        const draft = useDrafts
          ? ((this.db.prepare("SELECT text FROM description_draft WHERE entity_id = ?").pluck().get(entity.id) as string | undefined) ?? "")
          : "";
        const text = draft.trim() || entry.description || (useDocNotes ? this.docNotes(entity.id).join("; ") : "");
        if (!text) {
          status.skipped++;
          continue;
        }
        try {
          await this.search(entity.id, { description: text });
          status.done++;
        } catch (err) {
          status.failed++;
          status.errors.push(`${entity.name}: ${(err as Error).message}`);
        }
      }
      status.current = null;
      status.running = false;
    })();
    return status;
  }

  batchStatus(batchId: number): BatchStatus {
    const status = this.batches.get(batchId);
    if (!status) throw notFound("That batch search doesn't exist (the app may have restarted).");
    return status;
  }

  // --- helpers ---------------------------------------------------------------------

  private requireEntity(entityId: number): EntityForSearch {
    const row = this.db.prepare("SELECT id, campaign_id, category, name, description, status FROM entity WHERE id = ?").get(entityId) as
      | EntityForSearch
      | undefined;
    if (!row) throw notFound("That entry doesn't exist.");
    return row;
  }

  /** Distinct appearance notes from paragraphs still in the docs. */
  private docNotes(entityId: number): string[] {
    const notes = this.db
      .prepare(
        `SELECT m.appearance_notes FROM mention m JOIN chunk c ON c.id = m.chunk_id
          WHERE m.entity_id = ? AND c.removed_sync_id IS NULL AND m.appearance_notes <> ''
          ORDER BY c.document_id, c.position`,
      )
      .pluck()
      .all(entityId) as string[];
    return [...new Set(notes)];
  }

  /** Up to three paragraphs that mention the entry, shortened, as context for query writing. */
  private excerpts(entityId: number): string[] {
    const texts = this.db
      .prepare(
        `SELECT c.text FROM mention m JOIN chunk c ON c.id = m.chunk_id
          WHERE m.entity_id = ? AND c.removed_sync_id IS NULL ORDER BY c.document_id, c.position LIMIT 3`,
      )
      .pluck()
      .all(entityId) as string[];
    return texts.map((t) => (t.length > 300 ? `${t.slice(0, 300)}…` : t));
  }
}
