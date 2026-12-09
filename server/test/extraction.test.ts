import assert from "node:assert/strict";
import path from "node:path";
import { beforeEach, describe, test } from "node:test";
import { openDatabase, type DB } from "../src/db.ts";
import type { EntityExtractor } from "../src/extract/claude.ts";
import { buildBatches, ExtractionService } from "../src/extract/extraction.ts";
import { isFullerName, looksLikeSameName, normalizeName } from "../src/extract/names.ts";
import type { ExtractionOutput } from "../src/extract/schema.ts";

const migrationsDir = path.resolve(import.meta.dirname, "..", "migrations");

/** Returns scripted answers in order and records the prompts it was sent. */
class FakeExtractor implements EntityExtractor {
  answers: Partial<ExtractionOutput>[] = [];
  prompts: string[] = [];
  async extract(userMessage: string) {
    this.prompts.push(userMessage);
    const answer = this.answers.shift() ?? {};
    return {
      output: { new_entities: [], mentions: [], versions: [], battlemap_links: [], ...answer },
      usage: { inputTokens: 100, cacheReadTokens: 0, outputTokens: 50 },
    };
  }
}

describe("names", () => {
  test("normalization ignores case, accents, apostrophes and a leading article", () => {
    assert.equal(normalizeName("The Grovekeeper"), "grovekeeper");
    assert.equal(normalizeName("Alroyzo’s  Academy"), "alroyzos academy");
    assert.equal(normalizeName("Taye’Inar"), "tayeinar");
  });

  test("similar names: shared words count for characters, only spelling counts for places", () => {
    assert.ok(looksLikeSameName("khorda", "khorda bloodfist", "portrait"));
    assert.ok(looksLikeSameName("bloodfist", "khorda bloodfist", "portrait"));
    assert.ok(looksLikeSameName("jarril", "jarrill", "portrait"));
    assert.ok(!looksLikeSameName("elwyn", "elaine", "portrait"));
    // Nested place names from the Myridia run that were wrongly flagged before.
    assert.ok(!looksLikeSameName("library at alroyzos academy", "alroyzos academy", "scene"));
    assert.ok(!looksLikeSameName("memorial garden of castle ravenscrest", "castle ravenscrest", "scene"));
    assert.ok(looksLikeSameName("farhaven", "farhavan", "scene"));
    assert.ok(looksLikeSameName("mistland werewolves", "mistland werewolfs", "creature"));
    // Different short words aren't typos (a false flag from the Myridia doc).
    assert.ok(!looksLikeSameName("fire giants", "ice giants", "creature"));
    assert.ok(!looksLikeSameName("frost giants", "fire giants", "creature"));
  });

  test("a fuller name must extend the current one with proper-name words", () => {
    assert.ok(isFullerName("Curtis", "Curtis Aberdee"));
    assert.ok(isFullerName("Elwyn", "Elwyn Scourge-Slayer"));
    assert.ok(isFullerName("Uramaz", "Uramaz the Terrible"));
    assert.ok(isFullerName("Akende", "Akende of Zenis-Takam"));
    // The three bad renames from the Myridia run.
    assert.ok(!isFullerName("Alroyzo Allstaff", "the real Alroyzo Allstaff"));
    assert.ok(!isFullerName("The Warden", "the spirit of the Warden"));
    assert.ok(!isFullerName("The Fellgate Key", "the key to Fellgate prison"));
    assert.ok(!isFullerName("Grover", "Grover's gardens"));
  });
});

describe("buildBatches", () => {
  const chunk = (id: number, position: number, text: string, extracted = false) => ({
    id, position, text, heading_path: "Chapter 1", extracted_at: extracted ? "done" : null,
  });

  test("labels pending chunks, shows neighbors as context and marks gaps", () => {
    const chunks = [
      chunk(1, 0, "a", true), chunk(2, 1, "b", true), chunk(3, 2, "c"), chunk(4, 3, "d", true),
      chunk(5, 4, "e", true), chunk(6, 5, "f", true), chunk(7, 6, "g", true), chunk(8, 7, "h"),
    ];
    const [batch, ...rest] = buildBatches(chunks, { maxChars: 1000, maxChunks: 10, contextRadius: 1 });
    assert.equal(rest.length, 0);
    assert.deepEqual(batch!.chunkIds, [3, 8]);
    assert.deepEqual(batch!.lines.map((l) => l.label), ["ctx", "c3", "ctx", "gap", "ctx", "c8"]);
  });

  test("splits by size", () => {
    const chunks = [chunk(1, 0, "x".repeat(60)), chunk(2, 1, "y".repeat(60)), chunk(3, 2, "z".repeat(60))];
    const batches = buildBatches(chunks, { maxChars: 100, maxChunks: 10, contextRadius: 0 });
    assert.deepEqual(batches.map((b) => b.chunkIds), [[1], [2], [3]]);
  });
});

describe("ExtractionService", () => {
  let db: DB;
  let fake: FakeExtractor;
  let service: ExtractionService;
  let campaignId: number;
  let documentId: number;
  let chunkIds: number[];

  beforeEach(() => {
    db = openDatabase(":memory:", migrationsDir);
    fake = new FakeExtractor();
    service = new ExtractionService(db, fake, { maxChars: 10_000, maxChunks: 100, contextRadius: 1 });
    campaignId = Number(db.prepare("INSERT INTO campaign (name) VALUES ('Myridia')").run().lastInsertRowid);
    documentId = Number(db.prepare("INSERT INTO document (campaign_id, google_file_id, title) VALUES (?, 'f', 'Myridia')").run(campaignId).lastInsertRowid);
    const run = Number(db.prepare("INSERT INTO sync_run (document_id) VALUES (?)").run(documentId).lastInsertRowid);
    const texts = [
      "Curtis is born in Adoras.",
      "Curtis Aberdee, Uramaz the Terrible, Necromancy.",
      "The Grovekeeper/Grover is the middle of the three surviving treants.",
    ];
    chunkIds = texts.map((text, position) =>
      Number(db.prepare(
        `INSERT INTO chunk (document_id, content_hash, text, position, added_sync_id) VALUES (?, ?, ?, ?, ?)`,
      ).run(documentId, `h${position}`, text, position, run).lastInsertRowid),
    );
  });

  const entity = (name: string) =>
    db.prepare("SELECT * FROM entity WHERE name = ?").get(name) as
      { id: number; category: string; group_id: number | null; group_source: string; possible_duplicate_of: number | null } | undefined;
  const c = (i: number) => `c${chunkIds[i]}`;

  test("creates entities and mentions, marks chunks done, and drops references to unknown or context lines", async () => {
    fake.answers.push({
      new_entities: [
        { key: "n1", category: "portrait", name: "Curtis", aliases: [] },
        { key: "n2", category: "scene", name: "Adoras", aliases: [] },
      ],
      mentions: [
        { chunk: c(0), entity: "n1", surface_text: "Curtis", appearance_notes: "" },
        { chunk: c(0), entity: "n2", surface_text: "Adoras", appearance_notes: "" },
        { chunk: "c99999", entity: "n1", surface_text: "Curtis", appearance_notes: "" },
        { chunk: c(1), entity: "n7", surface_text: "Uramaz", appearance_notes: "" },
      ],
    });
    const result = await service.extractDocument(documentId);
    assert.deepEqual(
      [result.entitiesCreated, result.mentionsCreated, result.invalidReferences, result.chunksRemaining],
      [2, 2, 2, 0],
    );
    // The roster and labeled lines were in the prompt.
    assert.match(fake.prompts[0]!, /<existing_entities>\n\(none yet\)/);
    assert.match(fake.prompts[0]!, new RegExp(`\\[${c(2)}\\] The Grovekeeper`));
  });

  test("a later batch reuses existing entities by alias and upgrades a short name to a fuller one", async () => {
    fake.answers.push({
      new_entities: [{ key: "n1", category: "portrait", name: "Curtis", aliases: [] }],
      mentions: [{ chunk: c(0), entity: "n1", surface_text: "Curtis", appearance_notes: "" }],
    });
    await service.extractDocument(documentId, { maxBatches: 1 });
    const curtis = entity("Curtis")!;

    // Re-queue the second chunk to simulate a later sync, and have Claude refer
    // to the existing entity by id with a fuller name.
    db.prepare("UPDATE chunk SET extracted_at = NULL WHERE id = ?").run(chunkIds[1]);
    fake.answers.push({
      mentions: [{ chunk: c(1), entity: `e${curtis.id}`, surface_text: "Curtis Aberdee", appearance_notes: "" }],
    });
    await service.extractDocument(documentId);
    assert.match(fake.prompts[1]!, new RegExp(`e${curtis.id} \\| portrait \\| Curtis`));
    assert.equal(entity("Curtis Aberdee")!.id, curtis.id);
  });

  test("a renamed entity I've reviewed keeps its name", async () => {
    const id = Number(db.prepare("INSERT INTO entity (campaign_id, category, name, origin, status) VALUES (?, 'portrait', 'Curtis', 'extracted', 'active')").run(campaignId).lastInsertRowid);
    fake.answers.push({ mentions: [{ chunk: c(1), entity: `e${id}`, surface_text: "Curtis Aberdee", appearance_notes: "" }] });
    await service.extractDocument(documentId);
    assert.ok(entity("Curtis"));
  });

  test("a 'new' entity matching an existing alias in the same category is reused, not duplicated", async () => {
    const grover = Number(db.prepare("INSERT INTO entity (campaign_id, category, name, origin) VALUES (?, 'creature', 'Grover', 'extracted')").run(campaignId).lastInsertRowid);
    db.prepare("INSERT INTO entity_alias (entity_id, alias, normalized) VALUES (?, 'Grover', 'grover')").run(grover);
    fake.answers.push({
      new_entities: [{ key: "n1", category: "creature", name: "The Grovekeeper", aliases: ["Grover"] }],
      mentions: [{ chunk: c(2), entity: "n1", surface_text: "The Grovekeeper", appearance_notes: "treant" }],
    });
    const result = await service.extractDocument(documentId);
    assert.equal(result.entitiesCreated, 0);
    assert.equal(db.prepare("SELECT COUNT(*) FROM entity_alias WHERE entity_id = ?").pluck().get(grover), 2);
  });

  test("possible duplicates: similar names in the same category, exact names across categories", async () => {
    const khorda = Number(db.prepare("INSERT INTO entity (campaign_id, category, name, origin) VALUES (?, 'portrait', 'Khorda Bloodfist', 'extracted')").run(campaignId).lastInsertRowid);
    db.prepare("INSERT INTO entity_alias (entity_id, alias, normalized) VALUES (?, 'Khorda Bloodfist', 'khorda bloodfist')").run(khorda);
    const adoras = Number(db.prepare("INSERT INTO entity (campaign_id, category, name, origin) VALUES (?, 'scene', 'Adoras', 'extracted')").run(campaignId).lastInsertRowid);
    db.prepare("INSERT INTO entity_alias (entity_id, alias, normalized) VALUES (?, 'Adoras', 'adoras')").run(adoras);

    fake.answers.push({
      new_entities: [
        { key: "n1", category: "portrait", name: "Bloodfist", aliases: [] },
        { key: "n2", category: "battlemap", name: "Adoras", aliases: [] },
        { key: "n3", category: "item", name: "Map of Adoras", aliases: [] },
      ],
    });
    await service.extractDocument(documentId);
    assert.equal(entity("Bloodfist")!.possible_duplicate_of, khorda);
    assert.equal((db.prepare("SELECT possible_duplicate_of FROM entity WHERE category = 'battlemap'").pluck().get()), adoras);
    assert.equal(entity("Map of Adoras")!.possible_duplicate_of, null);
  });

  test("version suggestions group entities, but never move one I grouped or ungrouped by hand, or a rejected pair", async () => {
    fake.answers.push({
      new_entities: [
        { key: "n1", category: "portrait", name: "Curtis Aberdee", aliases: [] },
        { key: "n2", category: "portrait", name: "Uramaz the Terrible", aliases: [] },
        { key: "n3", category: "portrait", name: "Shade", aliases: [] },
        { key: "n4", category: "portrait", name: "Ilsar Krinstock", aliases: [] },
        { key: "n5", category: "scene", name: "Adoras", aliases: [] },
      ],
      versions: [
        { entity: "n2", version_of: "n1", reason: "Curtis became Uramaz" },
        { entity: "n3", version_of: "n4", reason: "cover name" },
        { entity: "n5", version_of: "n1", reason: "different categories" },
      ],
    });
    const result = await service.extractDocument(documentId);
    assert.equal(result.groupsSuggested, 2);
    assert.equal(result.invalidReferences, 1);
    const curtis = entity("Curtis Aberdee")!;
    const uramaz = entity("Uramaz the Terrible")!;
    assert.equal(curtis.group_id, uramaz.group_id);
    assert.equal(curtis.group_source, "suggested");

    // I ungroup Shade by hand and reject the pair; a re-sync suggests it again.
    const shade = entity("Shade")!;
    const ilsar = entity("Ilsar Krinstock")!;
    db.prepare("UPDATE entity SET group_id = NULL, group_source = 'manual' WHERE id = ?").run(shade.id);
    db.prepare("INSERT INTO suggestion_rejection (campaign_id, kind, first_entity_id, second_entity_id) VALUES (?, 'group', ?, ?)")
      .run(campaignId, Math.min(shade.id, ilsar.id), Math.max(shade.id, ilsar.id));
    db.prepare("UPDATE chunk SET extracted_at = NULL").run();
    fake.answers.push({ versions: [{ entity: `e${shade.id}`, version_of: `e${ilsar.id}`, reason: "again" }] });
    const again = await service.extractDocument(documentId);
    assert.equal(again.groupsSuggested, 0);
    assert.equal(entity("Shade")!.group_id, null);
  });

  test("link suggestions skip pairs already linked through a group", async () => {
    const scene = Number(db.prepare("INSERT INTO entity (campaign_id, category, name, origin) VALUES (?, 'scene', 'The Wreck', 'extracted')").run(campaignId).lastInsertRowid);
    const map = Number(db.prepare("INSERT INTO entity (campaign_id, category, name, origin) VALUES (?, 'battlemap', 'Wreck main deck', 'extracted')").run(campaignId).lastInsertRowid);
    const maps = Number(db.prepare("INSERT INTO entity_group (campaign_id, label, category) VALUES (?, 'Wreck decks', 'battlemap')").run(campaignId).lastInsertRowid);
    db.prepare("UPDATE entity SET group_id = ?, group_source = 'manual' WHERE id = ?").run(maps, map);
    db.prepare("INSERT INTO scene_battlemap_link (campaign_id, scene_entity_id, battlemap_group_id) VALUES (?, ?, ?)").run(campaignId, scene, maps);

    fake.answers.push({ battlemap_links: [{ scene: `e${scene}`, battlemap: `e${map}`, reason: "deck of the Wreck" }] });
    const result = await service.extractDocument(documentId);
    assert.equal(result.linksSuggested, 0);
    assert.equal(db.prepare("SELECT COUNT(*) FROM scene_battlemap_link").pluck().get(), 1);
  });
});
