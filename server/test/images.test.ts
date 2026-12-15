import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { openDatabase, type DB } from "../src/db.ts";
import { DownloadError, downloadImage, isPrivateAddress } from "../src/images/download.ts";
import { ImageService } from "../src/images/images.ts";
import type { QueryInput, QueryWriter } from "../src/images/queries.ts";
import { openverseCategories, type FoundImage, type ImageSource } from "../src/images/sources.ts";

const migrationsDir = path.resolve(import.meta.dirname, "..", "migrations");

describe("download safety", () => {
  test("private and local addresses are recognized", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.5", "169.254.169.254", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1"]) {
      assert.ok(isPrivateAddress(ip), ip);
    }
    for (const ip of ["93.184.216.34", "8.8.8.8", "172.32.0.1", "2606:4700::1111"]) {
      assert.ok(!isPrivateAddress(ip), ip);
    }
  });

  test("downloads from this machine or non-web addresses are refused before any request", async () => {
    await assert.rejects(downloadImage("http://127.0.0.1:3001/api/health"), DownloadError);
    await assert.rejects(downloadImage("http://localhost/secret.png"), /private or local/);
    await assert.rejects(downloadImage("file:///etc/passwd"), /Only web/);
    await assert.rejects(downloadImage("not a url"), /valid image address/);
  });
});

/** A source that returns scripted results per query, or fails. */
class FakeSource implements ImageSource {
  name: FoundImage["source"];
  categories?: readonly string[];
  results: Record<string, FoundImage[]> = {};
  fail = false;
  searched: string[] = [];
  constructor(name: FoundImage["source"], categories?: readonly string[]) {
    this.name = name;
    this.categories = categories;
  }
  async search(query: string) {
    this.searched.push(query);
    if (this.fail) throw new Error("service unavailable");
    return this.results[query] ?? [];
  }
}

class FakeWriter implements QueryWriter {
  inputs: QueryInput[] = [];
  async write(input: QueryInput) {
    this.inputs.push(input);
    return ["q1", "q2"];
  }
}

const found = (source: FoundImage["source"], name: string): FoundImage => ({
  source, imageUrl: `https://img.example/${name}.png`, thumbnailUrl: `https://thumb.example/${name}.png`,
  pageUrl: `https://page.example/${name}`, title: name, width: 800, height: 600,
});

// A tiny valid PNG and a different one, standing in for downloaded files.
const PNG_A = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex");
const PNG_B = Buffer.from("89504e470d0a1a0a0000000d4948445200000002000000020806000000", "hex");

describe("ImageService", () => {
  let db: DB;
  let dataDir: string;
  let brave: FakeSource;
  let openverse: FakeSource;
  let writer: FakeWriter;
  let downloads: string[];
  let downloadFails: Set<string>;
  let service: ImageService;
  let entityId: number;

  beforeEach(() => {
    db = openDatabase(":memory:", migrationsDir);
    dataDir = mkdtempSync(path.join(tmpdir(), "cif-images-"));
    brave = new FakeSource("brave");
    openverse = new FakeSource("openverse");
    writer = new FakeWriter();
    downloads = [];
    downloadFails = new Set();
    service = new ImageService(db, {
      dataDir,
      sources: [brave, openverse],
      queries: writer,
      download: async (url) => {
        downloads.push(url);
        if (downloadFails.has(url)) throw new DownloadError("The image's server refused the download (403).");
        return { bytes: url.includes("b.png") ? PNG_B : PNG_A, mimeType: "image/png", extension: "png" };
      },
    });

    const campaignId = Number(db.prepare("INSERT INTO campaign (name) VALUES ('Myridia')").run().lastInsertRowid);
    const documentId = Number(db.prepare("INSERT INTO document (campaign_id, google_file_id) VALUES (?, 'f')").run(campaignId).lastInsertRowid);
    const run = Number(db.prepare("INSERT INTO sync_run (document_id) VALUES (?)").run(documentId).lastInsertRowid);
    const chunk = Number(
      db.prepare("INSERT INTO chunk (document_id, content_hash, text, position, added_sync_id) VALUES (?, 'h', 'Khorda Bloodfist, female half-orc.', 0, ?)")
        .run(documentId, run).lastInsertRowid,
    );
    entityId = Number(db.prepare("INSERT INTO entity (campaign_id, category, name, origin) VALUES (?, 'portrait', 'Khorda Bloodfist', 'extracted')").run(campaignId).lastInsertRowid);
    db.prepare("INSERT INTO entity_alias (entity_id, alias, normalized) VALUES (?, 'Khorda Bloodfist', 'khorda bloodfist')").run(entityId);
    db.prepare("INSERT INTO mention (entity_id, chunk_id, surface_text, appearance_notes) VALUES (?, ?, 'Khorda Bloodfist', 'female half-orc')").run(entityId, chunk);
  });

  afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

  test("search writes queries from the doc notes when there's no description, and mixes and de-duplicates results", async () => {
    brave.results = { q1: [found("brave", "a"), found("brave", "b")], q2: [found("brave", "a"), found("brave", "c")] };
    openverse.results = { q1: [found("openverse", "d")] };

    const result = await service.search(entityId);
    assert.equal(writer.inputs[0]!.description, "female half-orc");
    assert.deepEqual(writer.inputs[0]!.excerpts, ["Khorda Bloodfist, female half-orc."]);
    assert.deepEqual(result.queries, ["q1", "q2"]);
    assert.equal(result.description_snapshot, "female half-orc");
    // Round-robin over (q1 brave, q1 openverse, q2 brave, q2 openverse): a, d, (a again: skipped), b, c.
    assert.deepEqual(result.candidates.map((c) => c.title), ["a", "d", "b", "c"]);
    assert.deepEqual(result.warnings, []);
  });

  test("a search uses the description box's text, saved or not, and falls back to the doc notes when the box is empty", async () => {
    db.prepare("UPDATE entity SET description = 'saved: tall half-orc' WHERE id = ?").run(entityId);
    const unsaved = await service.search(entityId, { description: "  edited: half-orc with a scarred face  " });
    assert.equal(writer.inputs[0]!.description, "edited: half-orc with a scarred face");
    assert.equal(unsaved.description_snapshot, "edited: half-orc with a scarred face");

    // Typed queries record the box's text too.
    const typed = await service.search(entityId, { queries: ["half-orc"], description: "typed: half-orc" });
    assert.equal(typed.description_snapshot, "typed: half-orc");

    // An emptied box means no description, so the doc's notes are used.
    const emptied = await service.search(entityId, { description: "  " });
    assert.equal(emptied.description_snapshot, "female half-orc");

    // Without the box's text (batch search), the saved description is used.
    const batch = await service.search(entityId);
    assert.equal(batch.description_snapshot, "saved: tall half-orc");
  });

  test("typed queries skip the query writer; one failing source is a warning, all failing is an error", async () => {
    openverse.fail = true;
    brave.results = { "half-orc warrior": [found("brave", "a")] };
    const result = await service.search(entityId, { queries: [" half-orc warrior "] });
    assert.equal(writer.inputs.length, 0);
    assert.deepEqual(result.candidates.map((c) => c.title), ["a"]);
    assert.deepEqual(result.warnings, ["openverse: service unavailable"]);

    brave.fail = true;
    await assert.rejects(service.search(entityId, { queries: ["x"] }), /image search failed/);
  });

  test("keeping stores the file once per entry, marks the entry reviewed, and deleting removes the file", async () => {
    brave.results = { q1: [found("brave", "a"), found("brave", "b")] };
    const { candidates } = await service.search(entityId);
    const [a, b] = candidates;

    const kept = await service.keep(a!.id);
    assert.equal(kept.usedPreview, false);
    const file = path.join(dataDir, kept.image.file_path);
    assert.deepEqual(readFileSync(file), PNG_A);
    assert.equal(db.prepare("SELECT status FROM entity WHERE id = ?").pluck().get(entityId), "active");
    assert.equal(service.forEntity(entityId).searches[0]!.candidates[0]!.decision, "kept");

    // The same bytes again (here, keeping the same result twice) aren't stored twice.
    const again = await service.keep(a!.id);
    assert.equal(again.image.id, kept.image.id);
    assert.equal(service.forEntity(entityId).images.length, 1);

    await service.keep(b!.id);
    assert.equal(service.forEntity(entityId).images.length, 2);

    service.deleteImage(kept.image.id);
    assert.ok(!existsSync(file));
    assert.equal(service.forEntity(entityId).searches[0]!.candidates[0]!.decision, "pending");
  });

  test("when the original can't be downloaded, the preview copy is kept instead", async () => {
    brave.results = { q1: [found("brave", "a")] };
    const { candidates } = await service.search(entityId);
    downloadFails.add("https://img.example/a.png");
    const kept = await service.keep(candidates[0]!.id);
    assert.equal(kept.usedPreview, true);
    assert.deepEqual(downloads, ["https://img.example/a.png", "https://thumb.example/a.png"]);
    assert.equal(kept.image.width, null); // the preview's size isn't the original's
  });

  test("rejecting a result, and orphaned files being tidied up", async () => {
    brave.results = { q1: [found("brave", "a")] };
    const { candidates } = await service.search(entityId);
    assert.equal(service.decide(candidates[0]!.id, "rejected").decision, "rejected");
    assert.equal(service.decide(candidates[0]!.id, "pending").decision, "pending");

    const kept = await service.keep(candidates[0]!.id);
    const stray = path.join(dataDir, "images", "999", "left-behind.png");
    mkdirSync(path.dirname(stray), { recursive: true });
    writeFileSync(stray, PNG_B);
    assert.equal(service.removeOrphanFiles(), 1);
    assert.ok(!existsSync(path.dirname(stray)));
    assert.ok(existsSync(path.join(dataDir, kept.image.file_path)));
  });

  test("a source limited to some categories isn't used for others", async () => {
    const scenesOnly = new FakeSource("openverse", ["scene", "item"]);
    const limited = new ImageService(db, { dataDir, sources: [brave, scenesOnly], queries: writer });
    brave.results = { q1: [found("brave", "a")] };
    await limited.search(entityId); // Khorda is a portrait
    assert.deepEqual(scenesOnly.searched, []);
    assert.deepEqual(brave.searched, ["q1", "q2"]);

    const onlyScenes = new ImageService(db, { dataDir, sources: [scenesOnly], queries: writer });
    await assert.rejects(onlyScenes.search(entityId), /No image source is set up for portraits/);
  });

  test("a batch search skips entries with nothing to search for and reports progress", async () => {
    const campaignId = db.prepare("SELECT campaign_id FROM entity WHERE id = ?").pluck().get(entityId) as number;
    const blank = Number(db.prepare("INSERT INTO entity (campaign_id, category, name, origin) VALUES (?, 'portrait', 'Mystery NPC', 'manual')").run(campaignId).lastInsertRowid);
    brave.results = { q1: [found("brave", "a")] };

    const started = service.startBatch(campaignId, [entityId, blank], { useDocNotes: true });
    assert.equal(started.total, 2);
    while (service.batchStatus(started.id).running) await new Promise((resolve) => setImmediate(resolve));
    const finished = service.batchStatus(started.id);
    assert.deepEqual([finished.done, finished.skipped, finished.failed, finished.current], [1, 1, 0, null]);
    assert.equal(service.forEntity(entityId).searches.length, 1);
  });

  test("by default a batch search uses drafts but not the doc's notes; each can be switched", async () => {
    const campaignId = db.prepare("SELECT campaign_id FROM entity WHERE id = ?").pluck().get(entityId) as number;
    const drafted = Number(db.prepare("INSERT INTO entity (campaign_id, category, name, origin, description) VALUES (?, 'portrait', 'Lucy', 'manual', 'saved text')").run(campaignId).lastInsertRowid);
    db.prepare("INSERT INTO description_draft (entity_id, text) VALUES (?, 'draft text')").run(drafted);
    const finish = async (id: number) => {
      while (service.batchStatus(id).running) await new Promise((resolve) => setImmediate(resolve));
      return service.batchStatus(id);
    };
    const basis = (id: number) => service.forEntity(id).searches[0]?.description_snapshot;

    // Khorda only has notes from the doc, so the default skips it; Lucy's draft wins over her saved text.
    const defaults = await finish(service.startBatch(campaignId, [entityId, drafted]).id);
    assert.deepEqual([defaults.done, defaults.skipped], [1, 1]);
    assert.equal(basis(drafted), "draft text");

    const switched = await finish(service.startBatch(campaignId, [entityId, drafted], { useDrafts: false, useDocNotes: true }).id);
    assert.deepEqual([switched.done, switched.skipped], [2, 0]);
    assert.equal(basis(drafted), "saved text");
    assert.equal(basis(entityId), "female half-orc");
  });
});

describe("Openverse setting", () => {
  test("is off unless turned on, and can cover any categories", () => {
    assert.equal(openverseCategories(undefined), null);
    assert.equal(openverseCategories(" off "), null);
    assert.deepEqual(openverseCategories("on"), ["scene", "item"]);
    assert.deepEqual(openverseCategories("all"), ["portrait", "creature", "scene", "battlemap", "item"]);
    assert.deepEqual(openverseCategories("Scene, battlemap"), ["scene", "battlemap"]);
    assert.throws(() => openverseCategories("scenes"), /OPENVERSE should be/);
  });
});
