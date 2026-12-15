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

  test("marking many entries reviewed changes only new ones in this campaign", () => {
    const fresh = entity("portrait", "Khorda Bloodfist", { mentionIn: 0 });
    const alsoNew = entity("scene", "Adoras", { mentionIn: 1 });
    const dismissed = entity("portrait", "Background Guard", { status: "dismissed" });
    const otherCampaign = insertId("INSERT INTO campaign (name) VALUES ('Other')");
    const elsewhere = insertId("INSERT INTO entity (campaign_id, category, name, origin) VALUES (?, 'portrait', 'Stranger', 'extracted')", otherCampaign);

    assert.deepEqual(service.markReviewed(campaignId, [fresh, alsoNew, dismissed, elsewhere]), { updated: 2 });
    const status = (id: number) => db.prepare("SELECT status FROM entity WHERE id = ?").pluck().get(id);
    assert.equal(status(fresh), "active");
    assert.equal(status(alsoNew), "active");
    assert.equal(status(dismissed), "dismissed");
    assert.equal(status(elsewhere), "new");
    assert.deepEqual(service.markReviewed(campaignId, [fresh]), { updated: 0 });
  });

  test("a selection can be dismissed and restored at once, and summarized", () => {
    const khorda = entity("portrait", "Khorda Bloodfist", { mentionIn: 0 });
    const adoras = entity("scene", "Adoras", { mentionIn: 1, status: "active" });
    const guard = entity("portrait", "Background Guard", { status: "dismissed" });
    db.prepare("INSERT INTO description_draft (entity_id, text) VALUES (?, 'draft')").run(khorda);

    const summaries = service.summaries(campaignId, [adoras, khorda, 9999]);
    assert.deepEqual(summaries.map((s) => [s.id, s.draft, s.notes, s.image_ids]), [
      [adoras, null, [], []],
      [khorda, "draft", ["female half-orc"], []],
    ]);

    assert.deepEqual(service.setStatusMany(campaignId, [khorda, adoras, guard], "dismiss"), { updated: 2 });
    assert.deepEqual(service.setStatusMany(campaignId, [khorda, guard], "restore"), { updated: 2 });
    const status = (id: number) => db.prepare("SELECT status FROM entity WHERE id = ?").pluck().get(id);
    assert.deepEqual([status(khorda), status(adoras), status(guard)], ["active", "dismissed", "active"]);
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

  test("entries added by hand are reviewed, never orphaned, and can be deleted", () => {
    const made = service.create(campaignId, { name: "  Player handout map ", category: "item" });
    assert.deepEqual([made.name, made.origin, made.status, made.is_orphaned], ["Player handout map", "manual", "active", 0]);
    assert.deepEqual(made.aliases, ["Player handout map"]);
    service.delete(made.id);
    assert.throws(() => service.get(made.id), /doesn't exist/);
    assert.throws(() => service.create(campaignId, { name: "  ", category: "item" }), /needs a name/);
  });

  test("delete is refused while the docs still mention an entry, and allowed once it's dismissed or orphaned", () => {
    const mentioned = entity("portrait", "Khorda Bloodfist", { mentionIn: 0 });
    assert.throws(() => service.delete(mentioned), /Dismiss it instead/);
    service.update(mentioned, { status: "dismissed" });
    assert.doesNotThrow(() => service.delete(mentioned));

    const orphan = entity("portrait", "Cut Character");
    assert.doesNotThrow(() => service.delete(orphan));
  });

  test("grouping by hand creates or joins a group; ungrouping is remembered as a rejection", () => {
    const curtis = entity("portrait", "Curtis Aberdee", { mentionIn: 0 });
    const uramaz = entity("portrait", "Uramaz the Terrible", { mentionIn: 1 });
    const young = entity("portrait", "Young Curtis", { mentionIn: 1 });
    const scene = entity("scene", "Adoras", { mentionIn: 1 });

    const grouped = service.groupWith(uramaz, curtis);
    assert.equal(grouped.group?.label, "Curtis Aberdee / Uramaz the Terrible");
    assert.deepEqual([grouped.group?.origin, grouped.group_source, grouped.status], ["manual", "manual", "active"]);
    assert.equal(service.groupWith(young, curtis).group?.members.length, 3);
    assert.throws(() => service.groupWith(scene, curtis), /same category/);

    const out = service.ungroup(young);
    assert.deepEqual([out.group, out.group_source], [null, "manual"]);
    assert.deepEqual(
      db.prepare("SELECT kind, first_entity_id, second_entity_id FROM suggestion_rejection ORDER BY first_entity_id").all(),
      [
        { kind: "group", first_entity_id: curtis, second_entity_id: young },
        { kind: "group", first_entity_id: uramaz, second_entity_id: young },
      ],
    );

    // A group I made stays even with one version left, until I delete it.
    service.ungroup(uramaz);
    assert.equal(db.prepare("SELECT COUNT(*) FROM entity_group").pluck().get(), 1);
    assert.deepEqual(service.get(curtis).group?.members.map((m) => m.name), ["Curtis Aberdee"]);

    // Grouping a pair again by hand forgets its rejection.
    service.groupWith(young, curtis);
    assert.equal(
      db.prepare("SELECT COUNT(*) FROM suggestion_rejection WHERE first_entity_id = ? AND second_entity_id = ?").pluck().get(curtis, young),
      0,
    );
  });

  test("a suggested group dissolves when one version is left, unless I've edited it", () => {
    const make = (label: string) => {
      const a = entity("portrait", `${label} A`, { mentionIn: 0 });
      const b = entity("portrait", `${label} B`, { mentionIn: 1 });
      const groupId = insertId("INSERT INTO entity_group (campaign_id, label, category, origin) VALUES (?, ?, 'portrait', 'suggested')", campaignId, label);
      for (const id of [a, b]) db.prepare("UPDATE entity SET group_id = ?, group_source = 'suggested' WHERE id = ?").run(groupId, id);
      return { a, b, groupId };
    };
    const untouched = make("Untouched");
    service.ungroup(untouched.a);
    assert.equal(db.prepare("SELECT COUNT(*) FROM entity_group WHERE id = ?").pluck().get(untouched.groupId), 0);
    assert.equal(service.get(untouched.b).group_source, "none");

    const renamed = make("Renamed");
    assert.equal(service.updateGroup(renamed.groupId, { label: "Mine now" }).origin, "manual");
    service.ungroup(renamed.a);
    assert.equal(db.prepare("SELECT COUNT(*) FROM entity_group WHERE id = ?").pluck().get(renamed.groupId), 1);
  });

  test("keeping sync's suggestions makes them mine: groups, memberships and links", async () => {
    const suggestedGroup = (label: string) => {
      const a = entity("scene", `${label} A`, { mentionIn: 0 });
      const b = entity("scene", `${label} B`, { mentionIn: 1 });
      const groupId = insertId("INSERT INTO entity_group (campaign_id, label, category, origin) VALUES (?, ?, 'scene', 'suggested')", campaignId, label);
      for (const id of [a, b]) db.prepare("UPDATE entity SET group_id = ?, group_source = 'suggested' WHERE id = ?").run(groupId, id);
      return { a, b, groupId };
    };

    // Keeping a whole group keeps every version sync put in it, and it no longer dissolves on its own.
    const whole = suggestedGroup("Whole");
    const kept = service.keepGroup(whole.groupId);
    assert.equal(kept.origin, "manual");
    assert.deepEqual(kept.members.map((m) => m.group_source), ["manual", "manual"]);
    service.ungroup(whole.a);
    assert.equal(db.prepare("SELECT COUNT(*) FROM entity_group WHERE id = ?").pluck().get(whole.groupId), 1);

    // Keeping one membership keeps the group too; the other version is still just a suggestion.
    const one = suggestedGroup("One");
    const detail = service.keepGroupMembership(one.a);
    assert.equal(detail.group_source, "manual");
    assert.equal(detail.group?.origin, "manual");
    assert.equal(service.get(one.b).group_source, "suggested");
    assert.throws(() => service.keepGroupMembership(entity("scene", "Loose")), /isn't in a group/);

    const map = entity("battlemap", "Deck", { mentionIn: 0 });
    const linkId = insertId(
      "INSERT INTO scene_battlemap_link (campaign_id, scene_entity_id, battlemap_entity_id, origin) VALUES (?, ?, ?, 'suggested')",
      campaignId, one.b, map,
    );
    service.keepLink(linkId);
    assert.equal(db.prepare("SELECT origin FROM scene_battlemap_link WHERE id = ?").pluck().get(linkId), "manual");
    assert.throws(() => service.keepLink(9999), /doesn't exist/);

    const app = buildApp(db, { logger: false });
    try {
      const other = suggestedGroup("Api");
      assert.equal((await app.inject({ method: "POST", url: `/api/groups/${other.groupId}/keep` })).json().origin, "manual");
      assert.equal((await app.inject({ method: "POST", url: `/api/entities/${other.a}/keep-group` })).json().group_source, "manual");
      assert.equal((await app.inject({ method: "POST", url: `/api/links/${linkId}/keep` })).statusCode, 204);
    } finally {
      await app.close();
    }
  });

  test("groups can be created empty, filled, viewed and deleted; deleting only disassociates the members", () => {
    const empty = service.createGroup(campaignId, { label: "Ravenscrest seasons", category: "scene" });
    assert.deepEqual([empty.members, empty.origin], [[], "manual"]);
    // The tab's list includes the empty group so it can be opened and filled.
    assert.deepEqual(service.list(campaignId, "scene", "default").groups.map((g) => g.label), ["Ravenscrest seasons"]);

    const winter = entity("scene", "Ravenscrest (winter)", { mentionIn: 0 });
    const summer = entity("scene", "Ravenscrest (summer)", { mentionIn: 1 });
    const portrait = entity("portrait", "Aleya", { mentionIn: 1 });
    service.addToGroup(empty.id, winter);
    const filled = service.addToGroup(empty.id, summer);
    assert.deepEqual(filled.members.map((m) => [m.name, m.group_source, m.status]), [
      ["Ravenscrest (summer)", "manual", "active"],
      ["Ravenscrest (winter)", "manual", "active"],
    ]);
    // Each version carries the doc's appearance notes, so its description can be drafted from the group view.
    assert.deepEqual(filled.members.map((m) => m.notes), [[], ["female half-orc"]]);
    assert.throws(() => service.addToGroup(empty.id, portrait), /holds scenes/);

    const other = service.createGroup(campaignId, { label: "Other", category: "scene" });
    assert.throws(() => service.addToGroup(other.id, winter), /already in another group/);

    service.deleteGroup(empty.id);
    assert.deepEqual(
      [service.get(winter).group, service.get(summer).group, service.get(winter).group_source],
      [null, null, "manual"],
    );
    // The pair is remembered as "not versions", so sync won't regroup them.
    assert.equal(
      db.prepare("SELECT COUNT(*) FROM suggestion_rejection WHERE kind = 'group' AND first_entity_id = ? AND second_entity_id = ?").pluck().get(winter, summer),
      1,
    );
    assert.throws(() => service.getGroup(empty.id), /doesn't exist/);
  });

  test("a group's view lists links made for the whole group, to entries or to other groups", () => {
    const scenes = service.createGroup(campaignId, { label: "Ravenscrest seasons", category: "scene" });
    const maps = service.createGroup(campaignId, { label: "Courtyard maps", category: "battlemap" });
    const winter = entity("scene", "Ravenscrest (winter)", { mentionIn: 0 });
    const snowy = entity("battlemap", "Courtyard (snow)", { mentionIn: 1 });
    const crypt = entity("battlemap", "Crypt", { mentionIn: 1 });
    service.addToGroup(scenes.id, winter);
    service.addToGroup(maps.id, snowy);

    service.link({ sceneId: winter, battlemapId: snowy, sceneWholeGroup: true, battlemapWholeGroup: true });
    service.link({ sceneId: winter, battlemapId: crypt, sceneWholeGroup: true });
    service.link({ sceneId: winter, battlemapId: crypt }); // entry-level: not a group link

    assert.deepEqual(
      service.getGroup(scenes.id).links.map((l) => [l.other_kind, l.other_name, l.other_category]),
      [["group", "Courtyard maps", "battlemap"], ["entity", "Crypt", "battlemap"]],
    );
    assert.deepEqual(service.getGroup(maps.id).links.map((l) => [l.other_kind, l.other_name]), [["group", "Ravenscrest seasons"]]);
    // Deleting a group takes its group-level links with it.
    service.deleteGroup(maps.id);
    assert.deepEqual(service.getGroup(scenes.id).links.map((l) => l.other_name), ["Crypt"]);
  });

  test("names can be added and removed directly; a name another entry uses is refused", () => {
    const traitor = entity("portrait", "The Traitor", { mentionIn: 0 });
    const other = entity("portrait", "Akrimon", { mentionIn: 1 });
    assert.deepEqual(service.addAlias(traitor, " Ahtten-Rey ").aliases, ["Ahtten-Rey", "The Traitor"]);
    assert.throws(() => service.addAlias(other, "ahtten rey"), /already goes by that name/);
    assert.throws(() => service.removeAlias(traitor, "the traitor"), /current name/);
    assert.deepEqual(service.removeAlias(traitor, "Ahtten-Rey").aliases, ["The Traitor"]);
  });

  test("wrong mentions can be removed outright", () => {
    const khorda = entity("portrait", "Khorda Bloodfist", { mentionIn: 0 });
    const wrong = insertId("INSERT INTO mention (entity_id, chunk_id, surface_text) VALUES (?, ?, 'Khorda')", khorda, chunkIds[1]);
    assert.equal(service.removeMentions(khorda, [wrong]).live_mention_count, 1);
    assert.throws(() => service.removeMentions(khorda, [wrong]), /don't belong/);
  });

  test("a group can be renamed, and recategorizing it moves every version", () => {
    const angie = entity("creature", "Angie the Annis Hag", { mentionIn: 0 });
    const nerian = entity("creature", "Nerian", { mentionIn: 1 });
    const groupId = service.groupWith(angie, nerian).group!.id;

    assert.equal(service.updateGroup(groupId, { label: "Angie (both forms)" }).label, "Angie (both forms)");
    assert.equal(service.updateGroup(groupId, { category: "portrait" }).category, "portrait");
    assert.deepEqual([service.get(angie).category, service.get(nerian).category], ["portrait", "portrait"]);
    assert.throws(() => service.updateGroup(groupId, { label: " " }), /needs a name/);
  });

  test("links can join single entries or whole groups; unlinking a single pair is remembered", () => {
    const wreck = entity("scene", "The Wreck", { mentionIn: 0 });
    const deck = entity("battlemap", "Main deck", { mentionIn: 1 });
    const hold = entity("battlemap", "Cargo hold", { mentionIn: 1 });
    const portrait = entity("portrait", "Captain Lanrick", { mentionIn: 1 });
    service.groupWith(deck, hold);

    const direct = service.link({ sceneId: wreck, battlemapId: deck });
    assert.throws(() => service.link({ sceneId: wreck, battlemapId: deck }), /already linked/);
    assert.throws(() => service.link({ sceneId: portrait, battlemapId: deck }), /isn't a scene/);
    assert.throws(() => service.link({ sceneId: wreck, battlemapId: deck, sceneWholeGroup: true }), /isn't in a group/);

    const viaGroup = service.link({ sceneId: wreck, battlemapId: deck, battlemapWholeGroup: true });
    assert.deepEqual(
      service.get(wreck).linked.map((l) => [l.name, l.via_group, l.link_id]),
      [["Cargo hold", 1, viaGroup], ["Main deck", 0, direct], ["Main deck", 1, viaGroup]],
    );

    service.unlink(direct);
    assert.deepEqual(db.prepare("SELECT kind, first_entity_id, second_entity_id FROM suggestion_rejection WHERE kind = 'link'").all(), [
      { kind: "link", first_entity_id: wreck, second_entity_id: deck },
    ]);
    // Removing the group link leaves nothing linked, and records no per-pair rejection.
    service.unlink(viaGroup);
    assert.deepEqual(service.get(wreck).linked, []);
    assert.equal(db.prepare("SELECT COUNT(*) FROM suggestion_rejection WHERE kind = 'link'").pluck().get(), 1);

    // Linking the pair again by hand forgets the rejection.
    service.link({ sceneId: wreck, battlemapId: deck });
    assert.equal(db.prepare("SELECT COUNT(*) FROM suggestion_rejection WHERE kind = 'link'").pluck().get(), 0);
  });

  test("the API exposes add, delete, group and link", async () => {
    const app = buildApp(db, { logger: false });
    const scene = (await app.inject({ method: "POST", url: `/api/campaigns/${campaignId}/entities`, payload: { name: "The Wreck", category: "scene" } })).json();
    const map = (await app.inject({ method: "POST", url: `/api/campaigns/${campaignId}/entities`, payload: { name: "Main deck", category: "battlemap" } })).json();
    const linked = await app.inject({ method: "POST", url: "/api/links", payload: { sceneId: scene.id, battlemapId: map.id } });
    assert.equal(linked.statusCode, 201);
    const again = await app.inject({ method: "POST", url: "/api/links", payload: { sceneId: scene.id, battlemapId: map.id } });
    assert.deepEqual([again.statusCode, again.json().error], [409, "Those two are already linked."]);
    assert.equal((await app.inject({ method: "DELETE", url: `/api/links/${linked.json().id}` })).statusCode, 204);
    assert.equal((await app.inject({ method: "DELETE", url: `/api/entities/${map.id}` })).statusCode, 204);
    const ungroup = await app.inject({ method: "POST", url: `/api/entities/${scene.id}/ungroup` });
    assert.deepEqual([ungroup.statusCode, ungroup.json().error], [409, "This entry isn't in a group."]);
    await app.close();
  });

  test("the overview counts progress and lists what needs attention", () => {
    const khorda = entity("portrait", "Khorda Bloodfist", { mentionIn: 0 }); // has a draft: ready for images
    db.prepare("INSERT INTO description_draft (entity_id, text) VALUES (?, 'Scarred half-orc')").run(khorda);
    const curtis = entity("portrait", "Curtis Aberdee", { mentionIn: 1, status: "active" });
    db.prepare("UPDATE entity SET description = 'Young wizard' WHERE id = ?").run(curtis);
    insertId("INSERT INTO image (entity_id, file_path, sha256, mime_type, exported_path) VALUES (?, 'images/x.png', 'abc', 'image/png', '/f/x.png')", curtis);
    const plain = entity("portrait", "Background NPC", { mentionIn: 1 }); // no draft, no description
    const orphan = entity("scene", "Cut Location");
    const lucy = entity("portrait", "Lucy", { mentionIn: 1 });
    const construct = entity("portrait", "Final exam construct", { mentionIn: 1 });
    db.prepare("UPDATE entity SET possible_duplicate_of = ? WHERE id = ?").run(lucy, construct);
    entity("portrait", "Dismissed Guard", { mentionIn: 1, status: "dismissed" });

    const overview = service.overview(campaignId);
    assert.deepEqual(overview.progress.find((p) => p.category === "portrait"), {
      category: "portrait", total: 5, reviewed: 1, described: 1, withImages: 1, exported: 1,
    });
    assert.equal(overview.attention.unreviewed, 4);
    assert.deepEqual(overview.attention.duplicates.map((d) => [d.name, d.other.name]), [["Final exam construct", "Lucy"]]);
    assert.deepEqual(overview.attention.orphaned.map((o) => o.id), [orphan]);
    assert.deepEqual(overview.attention.readyForImages.map((r) => r.id), [khorda]);
    assert.ok(!overview.attention.readyForImages.some((r) => r.id === plain));
    // Notes pulled from the doc alone don't make an entry ready: batch searches skip them by default.
    const notesOnly = entity("creature", "Sea hag", { mentionIn: 0 });
    assert.ok(!service.overview(campaignId).attention.readyForImages.some((r) => r.id === notesOnly));
    assert.deepEqual(overview.docs.map((d) => d.title), ["Myridia"]);
    // Every mentioned entry that isn't dismissed, and all of them only in this one doc.
    assert.deepEqual([overview.docs[0]!.entries, overview.docs[0]!.entries_only_here], [5, 5]);
    assert.equal(overview.recent.length, 6); // extracted, not dismissed
  });
});
