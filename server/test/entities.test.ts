import assert from "node:assert/strict";
import path from "node:path";
import { beforeEach, describe, test } from "node:test";
import { buildApp } from "../src/app.ts";
import { openDatabase, type DB } from "../src/db.ts";
import { EntityService, snippetAround } from "../src/entities/entities.ts";

const migrationsDir = path.resolve(import.meta.dirname, "..", "migrations");

describe("EntityService", () => {
  let db: DB;
  let service: EntityService;
  let campaignId: number;
  let chunkIds: number[];
  let syncRunId: number;

  const insertId = (sql: string, ...params: unknown[]) => Number(db.prepare(sql).run(...params).lastInsertRowid);

  function entity(category: string, name: string, extra: { status?: string; origin?: string; mentionIn?: number } = {}) {
    const id = insertId(
      "INSERT INTO entity (campaign_id, category, name, origin, status) VALUES (?, ?, ?, ?, ?)",
      campaignId, category, name, extra.origin ?? "extracted", extra.status ?? "new",
    );
    db.prepare("INSERT INTO entity_alias (entity_id, alias, normalized) VALUES (?, ?, ?)").run(id, name, name.toLowerCase());
    if (extra.mentionIn !== undefined) {
      db.prepare("INSERT INTO mention (entity_id, chunk_id, surface_text, appearance_notes) VALUES (?, ?, ?, ?)")
        .run(id, chunkIds[extra.mentionIn], name, extra.mentionIn === 0 ? "female half-orc" : "");
    }
    return id;
  }

  beforeEach(() => {
    db = openDatabase(":memory:", migrationsDir);
    service = new EntityService(db);
    campaignId = insertId("INSERT INTO campaign (name) VALUES ('Myridia')");
    const documentId = insertId("INSERT INTO document (campaign_id, google_file_id, title) VALUES (?, 'f', 'Myridia')", campaignId);
    syncRunId = insertId("INSERT INTO sync_run (document_id) VALUES (?)", documentId);
    chunkIds = ["Khorda Bloodfist, female half-orc.", "Khorda challenges Adelar to a bout."].map((text, position) =>
      insertId(
        "INSERT INTO chunk (document_id, content_hash, text, heading_path, position, added_sync_id) VALUES (?, ?, ?, 'Chapter 1', ?, ?)",
        documentId, `h${position}`, text, position, syncRunId,
      ),
    );
  });

  test("views separate default, orphaned and dismissed entries, with counts for each", () => {
    const khorda = entity("portrait", "Khorda Bloodfist", { mentionIn: 0 });
    const orphan = entity("portrait", "Cut Character"); // extracted, no mentions
    const dismissed = entity("portrait", "Background Guard", { mentionIn: 1, status: "dismissed" });
    entity("portrait", "Handmade NPC", { origin: "manual" }); // manual: never orphaned
    entity("scene", "Adoras", { mentionIn: 1 });

    const ids = (view: "default" | "orphaned" | "dismissed" | "all") =>
      service.list(campaignId, "portrait", view).entities.map((e) => e.id).sort((a, b) => a - b);
    assert.equal(ids("default").length, 2);
    assert.ok(ids("default").includes(khorda));
    assert.deepEqual(ids("orphaned"), [orphan]);
    assert.deepEqual(ids("dismissed"), [dismissed]);
    assert.equal(ids("all").length, 4);
    assert.deepEqual(service.list(campaignId, "portrait", "default").viewCounts, { default: 2, orphaned: 1, dismissed: 1, all: 4 });

    assert.deepEqual(service.tabCounts(campaignId).portrait, { total: 2, unreviewed: 2 });
    assert.deepEqual(service.tabCounts(campaignId).scene, { total: 1, unreviewed: 1 });
    assert.deepEqual(service.tabCounts(campaignId).item, { total: 0, unreviewed: 0 });
  });

  test("the list includes the groups its entities belong to", () => {
    const curtis = entity("portrait", "Curtis Aberdee", { mentionIn: 0 });
    const uramaz = entity("portrait", "Uramaz the Terrible", { mentionIn: 1 });
    const groupId = insertId("INSERT INTO entity_group (campaign_id, label, category, origin) VALUES (?, 'Curtis / Uramaz', 'portrait', 'suggested')", campaignId);
    for (const id of [curtis, uramaz]) db.prepare("UPDATE entity SET group_id = ?, group_source = 'suggested' WHERE id = ?").run(groupId, id);

    const list = service.list(campaignId, "portrait", "default");
    assert.deepEqual(list.groups, [{ id: groupId, label: "Curtis / Uramaz", category: "portrait", origin: "suggested" }]);
    assert.deepEqual(service.get(curtis).group?.members.map((m) => m.name), ["Curtis Aberdee", "Uramaz the Terrible"]);
  });

  test("details include mentions with their paragraphs, and mark removed paragraphs", () => {
    const khorda = entity("portrait", "Khorda Bloodfist", { mentionIn: 0 });
    db.prepare("INSERT INTO mention (entity_id, chunk_id, surface_text) VALUES (?, ?, 'Khorda')").run(khorda, chunkIds[1]);
    db.prepare("UPDATE chunk SET removed_sync_id = ? WHERE id = ?").run(syncRunId, chunkIds[1]);

    const detail = service.get(khorda);
    assert.equal(detail.live_mention_count, 1);
    assert.deepEqual(
      detail.mentions.map((m) => [m.surface_text, m.appearance_notes, m.heading_path, m.removed]),
      [["Khorda Bloodfist", "female half-orc", "Chapter 1", 0], ["Khorda", "", "Chapter 1", 1]],
    );
  });

  test("details list linked battlemaps, including ones linked through a group", () => {
    const wreck = entity("scene", "The Wreck", { mentionIn: 0 });
    const deck = entity("battlemap", "Main deck", { mentionIn: 1 });
    const hold = entity("battlemap", "Cargo hold", { mentionIn: 1 });
    const maps = insertId("INSERT INTO entity_group (campaign_id, label, category) VALUES (?, 'Wreck maps', 'battlemap')", campaignId);
    db.prepare("UPDATE entity SET group_id = ?, group_source = 'manual' WHERE id = ?").run(maps, hold);
    db.prepare("INSERT INTO scene_battlemap_link (campaign_id, scene_entity_id, battlemap_entity_id, origin) VALUES (?, ?, ?, 'suggested')").run(campaignId, wreck, deck);
    db.prepare("INSERT INTO scene_battlemap_link (campaign_id, scene_entity_id, battlemap_group_id) VALUES (?, ?, ?)").run(campaignId, wreck, maps);

    assert.deepEqual(
      service.get(wreck).linked.map((l) => [l.name, l.via_group, l.origin]),
      [["Cargo hold", 1, "manual"], ["Main deck", 0, "suggested"]],
    );
    assert.deepEqual(service.get(deck).linked.map((l) => l.name), ["The Wreck"]);
  });

  test("editing marks a new entry reviewed, keeps the old name as an alias, and can dismiss and restore", () => {
    const id = entity("portrait", "Curtis", { mentionIn: 0 });
    const renamed = service.update(id, { name: "  Curtis Aberdee ", description: "Young human wizard, early 20s." });
    assert.equal(renamed.name, "Curtis Aberdee");
    assert.equal(renamed.status, "active");
    assert.equal(renamed.description, "Young human wizard, early 20s.");
    assert.deepEqual(renamed.aliases, ["Curtis", "Curtis Aberdee"]);

    assert.equal(service.update(id, { status: "dismissed" }).status, "dismissed");
    assert.equal(service.update(id, { status: "active" }).status, "active");
    assert.throws(() => service.update(id, { name: "   " }), /can't be blank/);
  });

  test("recategorizing works for a free entry and explains why it can't for grouped or linked ones", () => {
    const angie = entity("creature", "Angie the Annis Hag", { mentionIn: 0 });
    assert.equal(service.update(angie, { category: "portrait" }).category, "portrait");

    const groupId = insertId("INSERT INTO entity_group (campaign_id, label, category) VALUES (?, 'Angie / Nerian', 'portrait')", campaignId);
    db.prepare("UPDATE entity SET group_id = ?, group_source = 'manual' WHERE id = ?").run(groupId, angie);
    assert.throws(() => service.update(angie, { category: "creature" }), /in a group/);

    const scene = entity("scene", "The Wreck", { mentionIn: 0 });
    const map = entity("battlemap", "Main deck", { mentionIn: 1 });
    db.prepare("INSERT INTO scene_battlemap_link (campaign_id, scene_entity_id, battlemap_entity_id) VALUES (?, ?, ?)").run(campaignId, scene, map);
    assert.throws(() => service.update(scene, { category: "item" }), /links/);
    // A failed edit changes nothing, including the status.
    assert.equal(service.get(scene).status, "new");
  });

  test("the API validates categories and views", async () => {
    entity("portrait", "Khorda Bloodfist", { mentionIn: 0 });
    const app = buildApp(db, { logger: false });
    const ok = await app.inject({ method: "GET", url: `/api/campaigns/${campaignId}/entities?category=portrait&view=default` });
    assert.equal(ok.statusCode, 200);
    assert.equal(ok.json().entities.length, 1);
    const bad = await app.inject({ method: "GET", url: `/api/campaigns/${campaignId}/entities?category=monster` });
    assert.equal(bad.statusCode, 400);
    const missing = await app.inject({ method: "GET", url: "/api/entities/9999" });
    assert.deepEqual([missing.statusCode, missing.json().error], [404, "That entry doesn't exist."]);
    await app.close();
  });

  test("merge folds one entry into another: mentions, names, description and duplicate hints follow", () => {
    const lucy = entity("portrait", "Lucy", { mentionIn: 0 });
    const construct = entity("portrait", "Final exam construct", { mentionIn: 1 });
    db.prepare("UPDATE entity SET description = 'Large spider-like construct', possible_duplicate_of = ? WHERE id = ?").run(lucy, construct);
    const other = entity("portrait", "Another construct", { mentionIn: 1 });
    db.prepare("UPDATE entity SET possible_duplicate_of = ? WHERE id = ?").run(construct, other);

    const merged = service.merge(construct, lucy);
    assert.equal(merged.id, lucy);
    assert.equal(merged.status, "active");
    assert.equal(merged.live_mention_count, 2);
    assert.deepEqual(merged.aliases, ["Final exam construct", "Lucy"]);
    assert.equal(merged.description, "Large spider-like construct");
    assert.equal(db.prepare("SELECT COUNT(*) FROM entity WHERE id = ?").pluck().get(construct), 0);
    assert.equal(service.get(other).possibleDuplicate?.id, lucy);

    assert.throws(() => service.merge(lucy, lucy), /into itself/);
  });

  test("merging away a group member dissolves a group left with one version", () => {
    const a = entity("portrait", "Curtis", { mentionIn: 0 });
    const b = entity("portrait", "Curtis Aberdee", { mentionIn: 1 });
    const c = entity("portrait", "Uramaz", { mentionIn: 1 });
    const groupId = insertId("INSERT INTO entity_group (campaign_id, label, category, origin) VALUES (?, 'g', 'portrait', 'suggested')", campaignId);
    for (const id of [a, c]) db.prepare("UPDATE entity SET group_id = ?, group_source = 'suggested' WHERE id = ?").run(groupId, id);

    service.merge(a, b); // the grouped "Curtis" is folded into the ungrouped "Curtis Aberdee"
    assert.equal(db.prepare("SELECT COUNT(*) FROM entity_group").pluck().get(), 0);
    assert.deepEqual(db.prepare("SELECT group_id, group_source FROM entity WHERE id = ?").get(c), { group_id: null, group_source: "none" });
  });

  test("not-duplicate clears the hint", () => {
    const a = entity("portrait", "Elaine", { mentionIn: 0 });
    const b = entity("portrait", "Queen Elaine", { mentionIn: 1 });
    db.prepare("UPDATE entity SET possible_duplicate_of = ? WHERE id = ?").run(a, b);
    assert.equal(service.clearDuplicateFlag(b).possibleDuplicate, null);
  });

  test("moving mentions splits an entry in two, and names only the moved mentions used go with them", () => {
    const id = entity("portrait", "Alroyzo Allstaff", { mentionIn: 0 });
    const cloneMention = insertId("INSERT INTO mention (entity_id, chunk_id, surface_text) VALUES (?, ?, 'Alroyzo Allstaff the Third')", id, chunkIds[1]);
    db.prepare("INSERT INTO entity_alias (entity_id, alias, normalized) VALUES (?, 'Alroyzo Allstaff the Third', 'alroyzo allstaff the third')").run(id);

    const { source, target } = service.moveMentions(id, [cloneMention], { newName: "Alroyzo's clone" });
    assert.equal(source.live_mention_count, 1);
    assert.deepEqual(source.aliases, ["Alroyzo Allstaff"]);
    assert.equal(target.name, "Alroyzo's clone");
    assert.equal(target.category, "portrait");
    assert.equal(target.status, "active");
    assert.equal(target.live_mention_count, 1);
    assert.deepEqual(target.aliases, ["Alroyzo Allstaff the Third", "Alroyzo's clone"]);

    // Moving to an existing entry works the same way, and bad input is refused.
    const back = service.moveMentions(target.id, [cloneMention], { entityId: id });
    assert.equal(back.target.live_mention_count, 2);
    assert.equal(back.source.is_orphaned, 1);
    assert.throws(() => service.moveMentions(id, [999_999], { newName: "X" }), /don't belong/);
    assert.throws(() => service.moveMentions(id, [cloneMention], { entityId: id }), /different entry/);
  });

  test("list search looks in names, aliases, descriptions, doc notes, versions, links and paragraphs, best match first", () => {
    const khorda = entity("portrait", "Khorda Bloodfist", { mentionIn: 0 }); // notes: "female half-orc"
    const ilsar = entity("portrait", "Ilsar Krinstock", { mentionIn: 1 });
    db.prepare("INSERT INTO entity_alias (entity_id, alias, normalized) VALUES (?, 'Shade', 'shade')").run(ilsar);
    const curtis = entity("portrait", "Curtis Aberdee", { origin: "manual" });
    db.prepare("UPDATE entity SET description = 'Young wizard in a half-cape' WHERE id = ?").run(curtis);
    const uramaz = entity("portrait", "Uramaz the Terrible", { origin: "manual" });
    const groupId = insertId("INSERT INTO entity_group (campaign_id, label, category) VALUES (?, 'g', 'portrait')", campaignId);
    for (const id of [curtis, uramaz]) db.prepare("UPDATE entity SET group_id = ?, group_source = 'manual' WHERE id = ?").run(groupId, id);
    const wreck = entity("scene", "The Wreck", { origin: "manual" });
    const deck = entity("battlemap", "Main deck brawl", { origin: "manual" });
    db.prepare("INSERT INTO scene_battlemap_link (campaign_id, scene_entity_id, battlemap_entity_id) VALUES (?, ?, ?)").run(campaignId, wreck, deck);

    const found = (category: "portrait" | "scene" | "battlemap", q: string) =>
      service.list(campaignId, category, "all", q).entities.map((e) => [e.name, e.match?.field, e.match?.snippet]);

    assert.deepEqual(found("portrait", "khorda"), [
      ["Ilsar Krinstock", "mention", "Khorda challenges Adelar to a bout."], // only its paragraph mentions Khorda
      ["Khorda Bloodfist", "name", "Khorda Bloodfist"],
    ]);
    assert.deepEqual(found("portrait", "shade"), [["Ilsar Krinstock", "alias", "Shade"]]);
    assert.deepEqual(found("portrait", "half-cape"), [["Curtis Aberdee", "description", "Young wizard in a half-cape"]]);
    assert.deepEqual(found("portrait", "HALF-ORC"), [["Khorda Bloodfist", "notes", "female half-orc"]]);
    assert.deepEqual(found("portrait", "uramaz"), [
      ["Curtis Aberdee", "version", "Uramaz the Terrible"],
      ["Uramaz the Terrible", "name", "Uramaz the Terrible"],
    ]);
    assert.deepEqual(found("scene", "brawl"), [["The Wreck", "link", "Main deck brawl"]]);
    assert.deepEqual(found("battlemap", "wreck"), [["Main deck brawl", "link", "The Wreck"]]);
    assert.deepEqual(found("portrait", "zzz"), []);
    // LIKE wildcards in the search text are matched literally.
    assert.deepEqual(found("portrait", "%%"), []);
    assert.deepEqual(found("portrait", "_h"), []);
    // A single character is too short to search; the list is left unfiltered.
    assert.equal(found("portrait", "k").length, 4);

    const counts = service.tabCounts(campaignId, "wreck");
    assert.deepEqual([counts.scene.matches, counts.battlemap.matches, counts.portrait.matches], [1, 1, 0]);
    assert.equal(service.tabCounts(campaignId).scene.matches, undefined);
  });

  test("snippets show the text around a match and ignore apostrophe style", () => {
    const long = "Alroyzo’s Academy is outside the city of New Dawnward, a (relatively) new city so named to embody optimism for the future.";
    assert.equal(snippetAround(long, "optimism"), "…relatively) new city so named to embody optimism for the future.");
    assert.equal(snippetAround(long, "alroyzo's academy", 10, 12), "Alroyzo’s Academy is outside…");
  });

  test("search matches names and aliases across categories, exact matches first", () => {
    const ilsar = entity("portrait", "Ilsar Krinstock", { mentionIn: 0 });
    db.prepare("INSERT INTO entity_alias (entity_id, alias, normalized) VALUES (?, 'Shade', 'shade')").run(ilsar);
    entity("scene", "Shadewood", { mentionIn: 1 });
    assert.deepEqual(service.search(campaignId, "shade").map((r) => r.name), ["Ilsar Krinstock", "Shadewood"]);
    assert.deepEqual(service.search(campaignId, "  "), []);
    assert.deepEqual(service.search(campaignId, "100%"), []);
  });
});
