import assert from "node:assert/strict";
import path from "node:path";
import { beforeEach, describe, test } from "node:test";
import { loadMigrations, openDatabase, type DB } from "../src/db.ts";
import { buildApp } from "../src/app.ts";

const migrationsDir = path.resolve(import.meta.dirname, "..", "migrations");

let db: DB;

beforeEach(() => {
  db = openDatabase(":memory:", migrationsDir);
});

// --- helpers ---------------------------------------------------------------

function insertId(sql: string, ...params: unknown[]): number {
  return Number(db.prepare(sql).run(...params).lastInsertRowid);
}

function campaign(name: string) {
  return insertId("INSERT INTO campaign (name) VALUES (?)", name);
}

function documentIn(campaignId: number, fileId = `file-${campaignId}`) {
  return insertId("INSERT INTO document (campaign_id, google_file_id) VALUES (?, ?)", campaignId, fileId);
}

function syncRun(documentId: number) {
  return insertId("INSERT INTO sync_run (document_id) VALUES (?)", documentId);
}

function chunk(documentId: number, syncId: number, hash: string, position = 0, occurrence = 0) {
  return insertId(
    `INSERT INTO chunk (document_id, content_hash, occurrence, text, position, added_sync_id)
     VALUES (?, ?, ?, ?, ?, ?)`,
    documentId, hash, occurrence, `text ${hash}`, position, syncId,
  );
}

function entity(campaignId: number, category: string, name: string, origin = "extracted") {
  return insertId(
    "INSERT INTO entity (campaign_id, category, name, origin) VALUES (?, ?, ?, ?)",
    campaignId, category, name, origin,
  );
}

function group(campaignId: number, category: string, label: string) {
  return insertId("INSERT INTO entity_group (campaign_id, category, label) VALUES (?, ?, ?)", campaignId, category, label);
}

function mention(entityId: number, chunkId: number, surface = "name") {
  return insertId("INSERT INTO mention (entity_id, chunk_id, surface_text) VALUES (?, ?, ?)", entityId, chunkId, surface);
}

function joinGroup(entityId: number, groupId: number, source = "manual") {
  db.prepare("UPDATE entity SET group_id = ?, group_source = ? WHERE id = ?").run(groupId, source, entityId);
}

type End = { entity: number } | { group: number };

/** Inserts a scene -> battlemap link whose ends are each an entity or a group. */
function linkEnds(campaignId: number, scene: End, battlemap: End, origin = "manual") {
  return insertId(
    `INSERT INTO scene_battlemap_link
       (campaign_id, scene_entity_id, scene_group_id, battlemap_entity_id, battlemap_group_id, origin)
     VALUES (?, ?, ?, ?, ?, ?)`,
    campaignId,
    "entity" in scene ? scene.entity : null,
    "group" in scene ? scene.group : null,
    "entity" in battlemap ? battlemap.entity : null,
    "group" in battlemap ? battlemap.group : null,
    origin,
  );
}

function link(campaignId: number, sceneId: number, battlemapId: number) {
  return linkEnds(campaignId, { entity: sceneId }, { entity: battlemapId });
}

function pairs(campaignId: number) {
  return db
    .prepare("SELECT DISTINCT scene_id, battlemap_id FROM linked_entity_pair WHERE campaign_id = ? ORDER BY 1, 2")
    .all(campaignId)
    .map((row) => {
      const r = row as { scene_id: number; battlemap_id: number };
      return [r.scene_id, r.battlemap_id];
    });
}

function summary(entityId: number) {
  return db.prepare("SELECT * FROM entity_summary WHERE id = ?").get(entityId) as {
    live_mention_count: number;
    is_orphaned: number;
    first_appearance: string | null;
  };
}

// --- tests -----------------------------------------------------------------

describe("migrations", () => {
  test("a fresh database reaches the latest schema version with foreign keys on", () => {
    const latest = Math.max(...loadMigrations(migrationsDir).map((m) => m.version));
    assert.equal(db.pragma("user_version", { simple: true }), latest);
    assert.equal(db.pragma("foreign_keys", { simple: true }), 1);
  });
});

describe("check constraints", () => {
  test("rejects unknown categories, statuses and document states", () => {
    const c = campaign("Myridia");
    assert.throws(() => entity(c, "portraits", "Typo"), /CHECK/);
    assert.throws(
      () => db.prepare("INSERT INTO entity (campaign_id, category, name, origin, status) VALUES (?, 'item', 'X', 'manual', 'orphaned')").run(c),
      /CHECK/,
    );
    assert.throws(
      () => db.prepare("INSERT INTO document (campaign_id, google_file_id, state) VALUES (?, 'f', 'deleted')").run(c),
      /CHECK/,
    );
  });

  test("campaign names are unique regardless of case", () => {
    campaign("Myridia");
    assert.throws(() => campaign("myridia"), /UNIQUE/);
  });
});

describe("chunks", () => {
  test("a live paragraph is unique, but a removed copy doesn't block re-adding it", () => {
    const d = documentIn(campaign("Myridia"));
    const s1 = syncRun(d);
    const first = chunk(d, s1, "abc");
    assert.throws(() => chunk(d, s1, "abc"), /UNIQUE/);
    // Same text again as a second occurrence is fine.
    chunk(d, s1, "abc", 1, 1);

    const s2 = syncRun(d);
    db.prepare("UPDATE chunk SET removed_sync_id = ? WHERE id = ?").run(s2, first);
    assert.doesNotThrow(() => chunk(d, s2, "abc"));
  });
});

describe("groups", () => {
  test("a member must match its group's category and campaign", () => {
    const c1 = campaign("Myridia");
    const c2 = campaign("Other");
    const g = group(c1, "portrait", "Curtis / Uramaz");
    const curtis = entity(c1, "portrait", "Curtis Aberdee");
    const scene = entity(c1, "scene", "Ravenscrest");
    const outsider = entity(c2, "portrait", "Someone else");

    assert.doesNotThrow(() => joinGroup(curtis, g));
    assert.throws(() => joinGroup(scene, g), /FOREIGN KEY/);
    assert.throws(() => joinGroup(outsider, g), /FOREIGN KEY/);
  });

  test("changing a group's category recategorizes its members", () => {
    const c = campaign("Myridia");
    const g = group(c, "portrait", "Wolfrider");
    const e = entity(c, "portrait", "Wolfrider (human)");
    joinGroup(e, g);

    db.prepare("UPDATE entity_group SET category = 'creature' WHERE id = ?").run(g);
    assert.equal(db.prepare("SELECT category FROM entity WHERE id = ?").pluck().get(e), "creature");
  });

  test("deleting a group ungroups its members instead of deleting them", () => {
    const c = campaign("Myridia");
    const g = group(c, "portrait", "Curtis / Uramaz");
    const e = entity(c, "portrait", "Curtis Aberdee");
    joinGroup(e, g);

    db.prepare("DELETE FROM entity_group WHERE id = ?").run(g);
    assert.equal(db.prepare("SELECT group_id FROM entity WHERE id = ?").pluck().get(e), null);
  });

  test("a grouped entity can't be recategorized on its own", () => {
    const c = campaign("Myridia");
    const g = group(c, "portrait", "Curtis / Uramaz");
    const e = entity(c, "portrait", "Curtis Aberdee");
    joinGroup(e, g);
    assert.throws(() => db.prepare("UPDATE entity SET category = 'creature' WHERE id = ?").run(e), /FOREIGN KEY/);
  });
});

describe("scene ↔ battlemap links", () => {
  test("only link a scene to a battlemap in the same campaign", () => {
    const c1 = campaign("Myridia");
    const c2 = campaign("Other");
    const wreck = entity(c1, "scene", "The Wreck");
    const deck = entity(c1, "battlemap", "The Wreck: main deck");
    const portrait = entity(c1, "portrait", "Captain Lanrick");
    const foreignMap = entity(c2, "battlemap", "Elsewhere");

    assert.doesNotThrow(() => link(c1, wreck, deck));
    assert.throws(() => link(c1, deck, wreck), /FOREIGN KEY|CHECK/);
    assert.throws(() => link(c1, portrait, deck), /FOREIGN KEY/);
    assert.throws(() => link(c1, wreck, foreignMap), /FOREIGN KEY/);
  });

  test("deleting either side removes the link", () => {
    const c = campaign("Myridia");
    const wreck = entity(c, "scene", "The Wreck");
    const deck = entity(c, "battlemap", "The Wreck: main deck");
    link(c, wreck, deck);
    db.prepare("DELETE FROM entity WHERE id = ?").run(deck);
    assert.equal(db.prepare("SELECT COUNT(*) FROM scene_battlemap_link").pluck().get(), 0);
  });
});

describe("exclusive-arc links", () => {
  function ravenscrest() {
    const c = campaign("Myridia");
    const scenes = group(c, "scene", "Ravenscrest seasons");
    const maps = group(c, "battlemap", "Ravenscrest courtyard");
    const winter = entity(c, "scene", "Ravenscrest (winter)");
    const summer = entity(c, "scene", "Ravenscrest (summer)");
    const snowyMap = entity(c, "battlemap", "Courtyard (snow)");
    const clearMap = entity(c, "battlemap", "Courtyard (clear)");
    for (const e of [winter, summer]) joinGroup(e, scenes);
    for (const e of [snowyMap, clearMap]) joinGroup(e, maps);
    return { c, scenes, maps, winter, summer, snowyMap, clearMap };
  }

  test("each end must be exactly one of entity or group", () => {
    const { c, scenes, winter, snowyMap } = ravenscrest();
    assert.throws(
      () => db.prepare(
        `INSERT INTO scene_battlemap_link (campaign_id, scene_entity_id, scene_group_id, battlemap_entity_id)
         VALUES (?, ?, ?, ?)`,
      ).run(c, winter, scenes, snowyMap),
      /CHECK/,
    );
    assert.throws(
      () => db.prepare("INSERT INTO scene_battlemap_link (campaign_id, battlemap_entity_id) VALUES (?, ?)").run(c, snowyMap),
      /CHECK/,
    );
  });

  test("group, mixed and entity links all work, with categories checked on the group arcs too", () => {
    const { c, scenes, maps, winter, snowyMap } = ravenscrest();
    assert.doesNotThrow(() => linkEnds(c, { group: scenes }, { group: maps }));
    assert.doesNotThrow(() => linkEnds(c, { entity: winter }, { group: maps }));
    assert.doesNotThrow(() => linkEnds(c, { group: scenes }, { entity: snowyMap }));
    assert.doesNotThrow(() => link(c, winter, snowyMap));
    // A battlemap group can't be the scene end.
    assert.throws(() => linkEnds(c, { group: maps }, { group: scenes }), /FOREIGN KEY/);
  });

  test("the same link can't be added twice, even though unused arcs are NULL", () => {
    const { c, scenes, maps } = ravenscrest();
    linkEnds(c, { group: scenes }, { group: maps });
    assert.throws(() => linkEnds(c, { group: scenes }, { group: maps }), /UNIQUE/);
  });

  test("linked_entity_pair expands group ends to their current members", () => {
    const { c, scenes, maps, winter, summer, snowyMap, clearMap } = ravenscrest();
    linkEnds(c, { group: scenes }, { group: maps });
    assert.deepEqual(pairs(c), [
      [winter, snowyMap], [winter, clearMap], [summer, snowyMap], [summer, clearMap],
    ].sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!));

    // A version added to the group later is linked automatically.
    const autumn = entity(c, "scene", "Ravenscrest (autumn)");
    joinGroup(autumn, scenes);
    assert.equal(pairs(c).filter(([s]) => s === autumn).length, 2);
  });

  test("deleting a group removes its group-level links but keeps the members", () => {
    const { c, scenes, maps, winter } = ravenscrest();
    linkEnds(c, { group: scenes }, { group: maps });
    db.prepare("DELETE FROM entity_group WHERE id = ?").run(scenes);
    assert.equal(db.prepare("SELECT COUNT(*) FROM scene_battlemap_link").pluck().get(), 0);
    assert.equal(db.prepare("SELECT COUNT(*) FROM entity WHERE id = ?").pluck().get(winter), 1);
    assert.deepEqual(db.pragma("foreign_key_check"), []);
  });
});

describe("suggestions", () => {
  test("group_source must agree with group_id", () => {
    const c = campaign("Myridia");
    const e = entity(c, "portrait", "Uramaz the Terrible");
    // 'suggested' needs a group; 'none' can't have one.
    assert.throws(() => db.prepare("UPDATE entity SET group_source = 'suggested' WHERE id = ?").run(e), /CHECK/);
    const g = group(c, "portrait", "Curtis / Uramaz");
    assert.throws(() => db.prepare("UPDATE entity SET group_id = ? WHERE id = ?").run(g, e), /CHECK/);
    // 'manual' is allowed with or without a group (grouped or ungrouped by hand).
    assert.doesNotThrow(() => db.prepare("UPDATE entity SET group_source = 'manual' WHERE id = ?").run(e));
  });

  test("deleting a group resets suggested members to 'none' but leaves manual ones manual", () => {
    const c = campaign("Myridia");
    const g = group(c, "portrait", "Curtis / Uramaz");
    const suggested = entity(c, "portrait", "Uramaz the Terrible");
    const manual = entity(c, "portrait", "Curtis Aberdee");
    joinGroup(suggested, g, "suggested");
    joinGroup(manual, g, "manual");
    db.prepare("DELETE FROM entity_group WHERE id = ?").run(g);
    const source = (id: number) => db.prepare("SELECT group_source FROM entity WHERE id = ?").pluck().get(id);
    assert.equal(source(suggested), "none");
    assert.equal(source(manual), "manual");
  });

  test("rejections: group pairs are unordered, both sides share a campaign, and they go away with the entity", () => {
    const c1 = campaign("Myridia");
    const c2 = campaign("Other");
    const a = entity(c1, "portrait", "Adelar Krinstock");
    const b = entity(c1, "portrait", "Ilsar Krinstock");
    const outsider = entity(c2, "portrait", "Elsewhere");
    const reject = (kind: string, first: number, second: number, campaignId = c1) =>
      db.prepare("INSERT INTO suggestion_rejection (campaign_id, kind, first_entity_id, second_entity_id) VALUES (?, ?, ?, ?)")
        .run(campaignId, kind, first, second);

    const [low, high] = a < b ? [a, b] : [b, a];
    assert.throws(() => reject("group", high, low), /CHECK/);
    assert.doesNotThrow(() => reject("group", low, high));
    assert.throws(() => reject("group", low, outsider), /FOREIGN KEY/);

    db.prepare("DELETE FROM entity WHERE id = ?").run(a);
    assert.equal(db.prepare("SELECT COUNT(*) FROM suggestion_rejection").pluck().get(), 0);
  });
});

describe("mentions", () => {
  test("an entity can't be mentioned in another campaign's doc", () => {
    const c1 = campaign("Myridia");
    const c2 = campaign("Other");
    const d2 = documentIn(c2);
    const ch = chunk(d2, syncRun(d2), "abc");
    const e1 = entity(c1, "portrait", "Elwyn");
    assert.throws(() => mention(e1, ch), /different campaigns/);

    const e2 = entity(c2, "portrait", "Local");
    const m = mention(e2, ch);
    assert.throws(() => db.prepare("UPDATE mention SET entity_id = ? WHERE id = ?").run(e1, m), /different campaigns/);
  });
});

describe("entity_summary", () => {
  test("orphaned is derived from live mentions, and manual entities are never orphaned", () => {
    const c = campaign("Myridia");
    const d = documentIn(c);
    const s1 = syncRun(d);
    const ch = chunk(d, s1, "abc", 7);
    const grover = entity(c, "portrait", "Grover");
    const manual = entity(c, "item", "Fellgate Key", "manual");
    mention(grover, ch, "the Grovekeeper");

    assert.equal(summary(grover).live_mention_count, 1);
    assert.equal(summary(grover).is_orphaned, 0);
    assert.equal(summary(grover).first_appearance, `${String(d).padStart(10, "0")}:0000000007`);
    assert.equal(summary(manual).is_orphaned, 0);

    // The paragraph is deleted from the doc in a later sync.
    db.prepare("UPDATE chunk SET removed_sync_id = ? WHERE id = ?").run(syncRun(d), ch);
    assert.equal(summary(grover).live_mention_count, 0);
    assert.equal(summary(grover).is_orphaned, 1);
  });
});

describe("cascades", () => {
  test("deleting a campaign removes everything in it without foreign key errors", () => {
    const c = campaign("Myridia");
    const d = documentIn(c);
    const ch = chunk(d, syncRun(d), "abc");
    const g = group(c, "scene", "Ravenscrest seasons");
    const scene = entity(c, "scene", "Ravenscrest (winter)");
    const map = entity(c, "battlemap", "Ravenscrest courtyard");
    joinGroup(scene, g);
    link(c, scene, map);
    mention(scene, ch);

    db.prepare("DELETE FROM campaign WHERE id = ?").run(c);
    for (const table of ["document", "sync_run", "chunk", "entity", "entity_group", "mention", "scene_battlemap_link"]) {
      assert.equal(db.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get(), 0, table);
    }
    assert.deepEqual(db.pragma("foreign_key_check"), []);
  });
});

describe("API", () => {
  test("creates and lists campaigns, rejecting duplicates", async () => {
    const app = buildApp(db, { logger: false });
    const created = await app.inject({ method: "POST", url: "/api/campaigns", payload: { name: "  Myridia " } });
    assert.equal(created.statusCode, 201);
    assert.equal(created.json().name, "Myridia");

    const duplicate = await app.inject({ method: "POST", url: "/api/campaigns", payload: { name: "myridia" } });
    assert.equal(duplicate.statusCode, 409);

    const list = await app.inject({ method: "GET", url: "/api/campaigns" });
    assert.deepEqual(list.json().map((row: { name: string }) => row.name), ["Myridia"]);
    await app.close();
  });
});
