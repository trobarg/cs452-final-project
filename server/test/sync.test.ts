import assert from "node:assert/strict";
import path from "node:path";
import { beforeEach, describe, test } from "node:test";
import { openDatabase, type DB } from "../src/db.ts";
import { buildApp } from "../src/app.ts";
import { extractParagraphs, normalizeText } from "../src/sync/chunker.ts";
import { diffChunks } from "../src/sync/diff.ts";
import { GOOGLE_DOC_MIME, parseDocId, type DocsDocument, type DocsStructuralElement, type GoogleApi } from "../src/sync/google-docs.ts";
import { SyncService } from "../src/sync/sync.ts";
import { ExtractionService } from "../src/extract/extraction.ts";

const migrationsDir = path.resolve(import.meta.dirname, "..", "migrations");

// --- building fake Docs API documents --------------------------------------------

type Line = string | { text: string; style?: string; strike?: boolean } | { table: string[][] };

function element(line: Line): DocsStructuralElement {
  if (typeof line === "string") return element({ text: line });
  if ("table" in line) {
    return {
      table: {
        tableRows: line.table.map((row) => ({
          tableCells: row.map((cell) => ({ content: [element(cell)] })),
        })),
      },
    };
  }
  return {
    paragraph: {
      paragraphStyle: { namedStyleType: line.style ?? "NORMAL_TEXT" },
      elements: [{ textRun: { content: `${line.text}\n`, textStyle: { strikethrough: line.strike ?? false } } }],
    },
  };
}

function docOf(lines: Line[], tabTitle = "Tab 1"): DocsDocument {
  return { title: "Doc", tabs: [{ tabProperties: { title: tabTitle }, documentTab: { body: { content: lines.map(element) } } }] };
}

/** A fake Google: files can be edited, deleted or locked between syncs. */
class FakeGoogle implements GoogleApi {
  files = new Map<string, { name: string; version: number; lines: Line[]; status?: number }>();
  calls: string[] = [];

  put(id: string, name: string, lines: Line[]) {
    const previous = this.files.get(id);
    this.files.set(id, { name, lines, version: (previous?.version ?? 0) + 1 });
  }

  async get<T>(url: string): Promise<T> {
    this.calls.push(url);
    const id = decodeURIComponent(/\/(?:files|documents)\/([^?]+)/.exec(url)![1]!);
    const file = this.files.get(id);
    const status = !file ? 404 : file.status;
    if (status) throw Object.assign(new Error(`HTTP ${status}`), { response: { status } });
    if (url.includes("/drive/v3/files/")) {
      return {
        id, name: file!.name, mimeType: GOOGLE_DOC_MIME, trashed: false,
        version: String(file!.version), modifiedTime: `2026-12-05T00:00:0${file!.version}Z`,
      } as T;
    }
    return docOf(file!.lines) as T;
  }
}

const DOC_ID = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789";
const DOC_URL = `https://docs.google.com/document/d/${DOC_ID}/edit?tab=t.0`;

// --- chunker and diff ----------------------------------------------------------

describe("chunker", () => {
  test("drops strikethrough and empty paragraphs, and tracks headings", () => {
    const paragraphs = extractParagraphs(docOf([
      "Geography of Myridia:",
      { text: "Chapter 1: Alroyzo's Academy", style: "HEADING_2" },
      "Alroyzo's Academy is outside the city of New Dawnward.",
      { text: "Song of Elwyn:", strike: true },
      "   ",
      { text: "Barbarian program director", style: "HEADING_3" },
      "Khorda Bloodfist, female half-orc.",
      { text: "Chapter 2: Into the West", style: "HEADING_2" },
      "Pearlport is the hub of trade.",
    ]));
    assert.deepEqual(
      paragraphs.map((p) => [p.position, p.headingPath, p.text]),
      [
        [0, "", "Geography of Myridia:"],
        [1, "", "Chapter 1: Alroyzo's Academy"],
        [2, "Chapter 1: Alroyzo's Academy", "Alroyzo's Academy is outside the city of New Dawnward."],
        [3, "Chapter 1: Alroyzo's Academy", "Barbarian program director"],
        [4, "Chapter 1: Alroyzo's Academy > Barbarian program director", "Khorda Bloodfist, female half-orc."],
        [5, "", "Chapter 2: Into the West"],
        [6, "Chapter 2: Into the West", "Pearlport is the hub of trade."],
      ],
    );
  });

  test("numbers repeated paragraphs and reads table cells", () => {
    const paragraphs = extractParagraphs(docOf(["[Chorus]", "Verse", "[Chorus]", { table: [["Level 1", "3"]] }]));
    assert.deepEqual(paragraphs.map((p) => [p.text, p.occurrence]), [
      ["[Chorus]", 0], ["Verse", 0], ["[Chorus]", 1], ["Level 1", 0], ["3", 0],
    ]);
    assert.equal(paragraphs[0]!.hash, paragraphs[2]!.hash);
  });

  test("normalization ignores invisible differences", () => {
    assert.equal(normalizeText("A  Yot  is\tfive feet?\u000b\u000bNext line \n"), "A Yot is five feet?\nNext line");
  });
});

describe("diff", () => {
  test("an edited paragraph is a removal plus an addition; moved paragraphs are unchanged", () => {
    const before = extractParagraphs(docOf(["A", "B", "C"]));
    const live = before.map((p, i) => ({ id: i + 1, content_hash: p.hash, occurrence: p.occurrence, position: p.position, heading_path: p.headingPath }));
    const after = extractParagraphs(docOf(["New intro", "A", "B (edited)", "C"]));

    const diff = diffChunks(live, after);
    assert.deepEqual(diff.added.map((p) => p.text), ["New intro", "B (edited)"]);
    assert.deepEqual(diff.removedIds, [2]);
    assert.deepEqual(diff.unchanged.map((u) => [u.id, u.position, u.moved]), [[1, 1, true], [3, 3, true]]);
  });
});

describe("parseDocId", () => {
  test("accepts doc URLs and bare ids, rejects other text", () => {
    assert.equal(parseDocId(DOC_URL), DOC_ID);
    assert.equal(parseDocId(`https://docs.google.com/document/u/1/d/${DOC_ID}/`), DOC_ID);
    assert.equal(parseDocId(` ${DOC_ID} `), DOC_ID);
    assert.equal(parseDocId("https://example.com/not-a-doc"), null);
  });
});

// --- the sync service ----------------------------------------------------------------

describe("SyncService", () => {
  let db: DB;
  let google: FakeGoogle;
  let sync: SyncService;
  let campaignId: number;

  beforeEach(() => {
    db = openDatabase(":memory:", migrationsDir);
    google = new FakeGoogle();
    sync = new SyncService(db, google);
    campaignId = Number(db.prepare("INSERT INTO campaign (name) VALUES ('Myridia')").run().lastInsertRowid);
    google.put(DOC_ID, "Myridia", ["Adoras", "Farhaven", "Pearlport"]);
  });

  const liveTexts = (documentId: number) =>
    db.prepare("SELECT text FROM chunk WHERE document_id = ? AND removed_sync_id IS NULL ORDER BY position")
      .pluck().all(documentId);

  test("adding a doc stores it and runs a first sync of every paragraph", async () => {
    const { document, sync: first } = await sync.addDocument(campaignId, DOC_URL);
    assert.equal(document.title, "Myridia");
    assert.equal(document.state, "active");
    assert.equal(document.last_version, "1");
    assert.deepEqual([first.status, first.chunksAdded], ["succeeded", 3]);
    assert.deepEqual(liveTexts(document.id), ["Adoras", "Farhaven", "Pearlport"]);
  });

  test("an unchanged doc is skipped after one cheap metadata request", async () => {
    const { document } = await sync.addDocument(campaignId, DOC_URL);
    google.calls = [];
    const result = await sync.syncDocument(document.id);
    assert.equal(result.status, "skipped");
    assert.equal(google.calls.length, 1);
    assert.match(google.calls[0]!, /drive\/v3\/files/);
  });

  test("an edit only adds and removes the affected chunks, and is recorded in sync_run", async () => {
    const { document } = await sync.addDocument(campaignId, DOC_URL);
    google.put(DOC_ID, "Myridia", ["Adoras", "Farhaven (renamed?)", "Pearlport", "New Dawnward"]);

    const result = await sync.syncDocument(document.id);
    assert.deepEqual(
      [result.status, result.chunksAdded, result.chunksRemoved, result.chunksUnchanged],
      ["succeeded", 2, 1, 2],
    );
    assert.deepEqual(liveTexts(document.id), ["Adoras", "Farhaven (renamed?)", "Pearlport", "New Dawnward"]);

    const run = db.prepare("SELECT status, doc_version, chunks_added, chunks_removed FROM sync_run WHERE id = ?").get(result.syncRunId);
    assert.deepEqual(run, { status: "succeeded", doc_version: "2", chunks_added: 2, chunks_removed: 1 });
  });

  test("adding the same doc twice is refused", async () => {
    await sync.addDocument(campaignId, DOC_URL);
    await assert.rejects(sync.addDocument(campaignId, DOC_ID), /already in this campaign/);
  });

  test("a deleted or inaccessible doc becomes unavailable without losing data, then recovers", async () => {
    const { document } = await sync.addDocument(campaignId, DOC_URL);
    google.files.get(DOC_ID)!.status = 403;
    google.files.get(DOC_ID)!.version++;

    const failed = await sync.syncDocument(document.id);
    assert.equal(failed.status, "failed");
    assert.equal(sync.getDocument(document.id).state, "unavailable");
    assert.match(sync.getDocument(document.id).last_error ?? "", /doesn't have access/);
    assert.equal(liveTexts(document.id).length, 3);

    delete google.files.get(DOC_ID)!.status;
    const recovered = await sync.syncDocument(document.id);
    assert.equal(recovered.status, "succeeded");
    assert.equal(sync.getDocument(document.id).state, "active");
  });

  test("paused docs are skipped by campaign sync and can be resumed", async () => {
    const { document } = await sync.addDocument(campaignId, DOC_URL);
    sync.pause(document.id);
    assert.deepEqual(await sync.syncCampaign(campaignId), []);
    await assert.rejects(sync.syncDocument(document.id), /paused/);
    // Resuming syncs at once, so edits made while paused come in without waiting for the timer.
    google.files.get(DOC_ID)!.version++;
    const resumed = await sync.resume(document.id);
    assert.equal(resumed.document.state, "active");
    assert.equal(resumed.sync.status, "succeeded");
    assert.equal((await sync.syncCampaign(campaignId)).length, 1);
  });

  test("a manual sync of all docs includes paused ones and leaves them paused", async () => {
    const { document } = await sync.addDocument(campaignId, DOC_URL);
    sync.pause(document.id);
    google.put(DOC_ID, "Doc", ["A new paragraph written while paused."]);

    const results = await sync.syncCampaign(campaignId, { includePaused: true });
    assert.equal(results.length, 1);
    assert.equal(results[0]!.status, "succeeded");
    assert.equal(results[0]!.chunksAdded, 1);
    assert.equal(sync.getDocument(document.id).state, "paused");
    assert.deepEqual(liveTexts(document.id), ["A new paragraph written while paused."]);

    // Losing access while paused records the error but keeps it paused.
    google.files.get(DOC_ID)!.status = 403;
    const failed = await sync.syncCampaign(campaignId, { includePaused: true });
    assert.equal(failed[0]!.status, "failed");
    assert.equal(sync.getDocument(document.id).state, "paused");
    assert.ok(sync.getDocument(document.id).last_error);
    // The automatic sync still skips it.
    assert.deepEqual(await sync.syncCampaign(campaignId), []);
  });

  test("a check that finds no changes still counts as synced; last updated only moves when updates come in", async () => {
    const { document } = await sync.addDocument(campaignId, DOC_URL);
    const [added] = sync.listDocuments(campaignId);
    assert.ok(added!.last_updated_at);
    assert.ok(added!.last_synced_at);

    await new Promise((resolve) => setTimeout(resolve, 5)); // so the two times differ
    const skipped = await sync.syncDocument(document.id);
    assert.equal(skipped.status, "skipped");
    const [checked] = sync.listDocuments(campaignId);
    assert.ok(checked!.last_synced_at! > added!.last_synced_at!);
    assert.equal(checked!.last_updated_at, added!.last_updated_at);
  });

  test("removing a doc orphans its entities; deleteUntouched deletes only the ones I never touched", async () => {
    const { document } = await sync.addDocument(campaignId, DOC_URL);
    const chunkIds = db.prepare("SELECT id FROM chunk WHERE document_id = ? ORDER BY position").pluck().all(document.id) as number[];
    const addEntity = (name: string, chunkId: number, extra = "") => {
      const id = Number(db.prepare(`INSERT INTO entity (campaign_id, category, name, origin${extra ? ", description" : ""})
                                    VALUES (?, 'scene', ?, 'extracted'${extra ? ", ?" : ""})`)
        .run(...[campaignId, name, ...(extra ? [extra] : [])]).lastInsertRowid);
      db.prepare("INSERT INTO entity_alias (entity_id, alias, normalized) VALUES (?, ?, ?)").run(id, name, name.toLowerCase());
      db.prepare("INSERT INTO mention (entity_id, chunk_id, surface_text) VALUES (?, ?, ?)").run(id, chunkId, name);
      return id;
    };
    const untouched = addEntity("Adoras", chunkIds[0]!);
    const described = addEntity("Farhaven", chunkIds[1]!, "Walled town of archers");

    const result = sync.remove(document.id, { deleteUntouched: true });
    assert.deepEqual([result.chunksRemoved, result.entitiesDeleted], [3, 1]);
    assert.equal(sync.getDocument(document.id).state, "removed");
    assert.equal(db.prepare("SELECT COUNT(*) FROM entity WHERE id = ?").pluck().get(untouched), 0);
    assert.equal(db.prepare("SELECT is_orphaned FROM entity_summary WHERE id = ?").pluck().get(described), 1);
  });

  test("re-adding a removed doc reactivates it instead of duplicating it", async () => {
    const { document } = await sync.addDocument(campaignId, DOC_URL);
    sync.remove(document.id);
    const again = await sync.addDocument(campaignId, DOC_URL);
    assert.equal(again.document.id, document.id);
    assert.equal(again.document.state, "active");
    assert.equal(again.sync.chunksAdded, 3);
    assert.equal(db.prepare("SELECT COUNT(*) FROM document").pluck().get(), 1);
  });

  test("sync runs extraction on new chunks; a failed extraction is recorded and resumed on the next sync", async () => {
    let fail = true;
    const extractor = {
      async extract(message: string) {
        if (fail) throw new Error("API overloaded");
        const chunk = /\[(c\d+)\] Adoras/.exec(message)?.[1];
        return {
          output: {
            new_entities: chunk ? [{ key: "n1", category: "scene" as const, name: "Adoras", aliases: [] }] : [],
            mentions: chunk ? [{ chunk, entity: "n1", surface_text: "Adoras", appearance_notes: "" }] : [],
            versions: [], battlemap_links: [],
          },
          usage: { inputTokens: 1, cacheReadTokens: 0, outputTokens: 1 },
        };
      },
    };
    const withExtraction = new SyncService(db, google, new ExtractionService(db, extractor));

    const { document, sync: first } = await withExtraction.addDocument(campaignId, DOC_URL);
    assert.equal(first.status, "succeeded");
    assert.match(first.error ?? "", /Extraction stopped: API overloaded/);
    assert.equal(withExtraction.listDocuments(campaignId)[0]!.pending_extraction, 3);

    fail = false;
    const second = await withExtraction.syncDocument(document.id);
    assert.equal(second.status, "skipped");
    assert.equal(second.entitiesCreated, 1);
    assert.equal(second.error, null);
    assert.equal(withExtraction.listDocuments(campaignId)[0]!.pending_extraction, 0);
    assert.equal(db.prepare("SELECT entities_created FROM sync_run WHERE id = ?").pluck().get(second.syncRunId), 1);
  });

  test("a sync cut off by a server restart is marked failed when the service starts", async () => {
    const { document } = await sync.addDocument(campaignId, DOC_URL);
    const stuck = Number(db.prepare("INSERT INTO sync_run (document_id) VALUES (?)").run(document.id).lastInsertRowid);
    new SyncService(db, google);
    const run = db.prepare("SELECT status, error FROM sync_run WHERE id = ?").get(stuck) as { status: string; error: string };
    assert.equal(run.status, "failed");
    assert.match(run.error, /Interrupted/);
  });

  test("the API reports lifecycle errors as readable messages", async () => {
    const app = buildApp(db, { logger: false, sync });
    const added = await app.inject({ method: "POST", url: `/api/campaigns/${campaignId}/documents`, payload: { url: DOC_URL } });
    assert.equal(added.statusCode, 201);
    const documentId = added.json().document.id;

    const badLink = await app.inject({ method: "POST", url: `/api/campaigns/${campaignId}/documents`, payload: { url: "hello" } });
    assert.deepEqual([badLink.statusCode, badLink.json().error], [400, "That doesn't look like a Google Docs link."]);

    await app.inject({ method: "POST", url: `/api/documents/${documentId}/pause` });
    const syncPaused = await app.inject({ method: "POST", url: `/api/documents/${documentId}/sync` });
    assert.equal(syncPaused.statusCode, 409);

    const list = await app.inject({ method: "GET", url: `/api/campaigns/${campaignId}/documents` });
    assert.deepEqual(
      list.json().map((d: { state: string; live_chunks: number; pending_extraction: number }) => [d.state, d.live_chunks, d.pending_extraction]),
      [["paused", 3, 3]],
    );
    await app.close();
  });
});
