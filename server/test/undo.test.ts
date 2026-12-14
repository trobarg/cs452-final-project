import assert from "node:assert/strict";
import path from "node:path";
import { beforeEach, describe, test } from "node:test";
import { buildApp } from "../src/app.ts";
import { openDatabase, type DB } from "../src/db.ts";
import { EntityService } from "../src/entities/entities.ts";
import { UNDO_HISTORY_LIMIT, UndoService } from "../src/undo/undo.ts";

const migrationsDir = path.resolve(import.meta.dirname, "..", "migrations");

describe("UndoService", () => {
  let db: DB;
  let entities: EntityService;
  let undo: UndoService;
  let campaignId: number;
  let chunkIds: number[];

  const insertId = (sql: string, ...params: unknown[]) => Number(db.prepare(sql).run(...params).lastInsertRowid);

  function entity(name: string, mentionIn: number) {
    const id = insertId("INSERT INTO entity (campaign_id, category, name, origin) VALUES (?, 'portrait', ?, 'extracted')", campaignId, name);
    db.prepare("INSERT INTO entity_alias (entity_id, alias, normalized) VALUES (?, ?, ?)").run(id, name, name.toLowerCase());
    db.prepare("INSERT INTO mention (entity_id, chunk_id, surface_text) VALUES (?, ?, ?)").run(id, chunkIds[mentionIn], name);
    return id;
  }

  /** Everything undo could touch, to compare the database before and after. */
  const snapshot = () =>
    ["entity", "entity_alias", "mention", "entity_group", "scene_battlemap_link", "suggestion_rejection"].map((t) =>
      db.prepare(`SELECT * FROM ${t} ORDER BY 1, 2`).all(),
    );

  beforeEach(() => {
    db = openDatabase(":memory:", migrationsDir);
    entities = new EntityService(db);
    undo = new UndoService(db);
    campaignId = insertId("INSERT INTO campaign (name) VALUES ('Myridia')");
    const documentId = insertId("INSERT INTO document (campaign_id, google_file_id) VALUES (?, 'f')", campaignId);
    const run = insertId("INSERT INTO sync_run (document_id) VALUES (?)", documentId);
    chunkIds = ["Curtis Aberdee studies.", "Uramaz the Terrible rises."].map((text, position) =>
      insertId("INSERT INTO chunk (document_id, content_hash, text, position, added_sync_id) VALUES (?, ?, ?, ?, ?)", documentId, `h${position}`, text, position, run),
    );
  });

  test("an edit can be undone and redone, down to its updated_at", () => {
    const curtis = entity("Curtis Aberdee", 0);
    const before = snapshot();
    undo.record(campaignId, "Edit the description", () => entities.update(curtis, { description: "Young human wizard." }));
    const after = snapshot();
    assert.deepEqual(undo.status(campaignId), { canUndo: "Edit the description", canRedo: null });

    assert.equal(undo.undo(campaignId).status, "done");
    assert.deepEqual(snapshot(), before);
    assert.deepEqual(undo.status(campaignId), { canUndo: null, canRedo: "Edit the description" });

    assert.equal(undo.redo(campaignId).status, "done");
    assert.deepEqual(snapshot(), after);
    assert.equal(undo.redo(campaignId).status, "nothing");
  });

  test("a merge comes apart again: the absorbed entry, its names and its mentions return", () => {
    const curtis = entity("Curtis Aberdee", 0);
    const other = entity("Curtis", 1);
    const before = snapshot();
    undo.record(campaignId, "Merge", () => entities.merge(other, curtis));
    assert.equal(db.prepare("SELECT COUNT(*) FROM entity").pluck().get(), 1);
    const after = snapshot();

    undo.undo(campaignId);
    assert.deepEqual(snapshot(), before);
    undo.redo(campaignId);
    assert.deepEqual(snapshot(), after);
  });

  test("deleting a group, with the rejections it records, can be undone", () => {
    const curtis = entity("Curtis Aberdee", 0);
    const uramaz = entity("Uramaz the Terrible", 1);
    undo.record(campaignId, "Group", () => entities.groupWith(uramaz, curtis));
    const grouped = snapshot();
    const groupId = db.prepare("SELECT group_id FROM entity WHERE id = ?").pluck().get(curtis) as number;

    undo.record(campaignId, "Delete the group", () => entities.deleteGroup(groupId));
    assert.equal(db.prepare("SELECT group_id FROM entity WHERE id = ?").pluck().get(curtis), null);
    undo.undo(campaignId);
    assert.deepEqual(snapshot(), grouped);

    // And the grouping before it, back to two separate entries.
    undo.undo(campaignId);
    assert.equal(db.prepare("SELECT COUNT(*) FROM entity_group").pluck().get(), 0);
  });

  test("an action whose rows changed since (say, by a sync) is dropped instead of undone", () => {
    const curtis = entity("Curtis Aberdee", 0);
    undo.record(campaignId, "Rename", () => entities.update(curtis, { name: "Curtis the Younger" }));
    // A change made outside an undoable step, as sync makes.
    db.prepare("UPDATE entity SET possible_duplicate_of = NULL, status = 'dismissed' WHERE id = ?").run(curtis);
    const changed = snapshot();

    const result = undo.undo(campaignId);
    assert.deepEqual([result.status, result.label, result.canUndo], ["stale", "Rename", null]);
    assert.deepEqual(snapshot(), changed);
  });

  test("a new action clears the redo list; one that changes nothing isn't recorded", () => {
    const curtis = entity("Curtis Aberdee", 0);
    undo.record(campaignId, "First", () => entities.update(curtis, { description: "One." }));
    undo.undo(campaignId);
    undo.record(campaignId, "Second", () => entities.update(curtis, { description: "Two." }));
    assert.deepEqual(undo.status(campaignId), { canUndo: "Second", canRedo: null });

    undo.record(campaignId, "Nothing", () => entities.markReviewed(campaignId, []));
    assert.equal(undo.status(campaignId).canUndo, "Second");
  });

  test(`history keeps the latest ${UNDO_HISTORY_LIMIT} actions per campaign`, () => {
    const curtis = entity("Curtis Aberdee", 0);
    for (let i = 0; i < UNDO_HISTORY_LIMIT + 5; i++) {
      undo.record(campaignId, `Edit ${i}`, () => entities.update(curtis, { description: `Version ${i}` }));
    }
    assert.equal(db.prepare("SELECT COUNT(*) FROM undo_action").pluck().get(), UNDO_HISTORY_LIMIT);
  });

  test("an action that fails leaves no trace in the history", () => {
    const curtis = entity("Curtis Aberdee", 0);
    assert.throws(() => undo.record(campaignId, "Blank name", () => entities.update(curtis, { name: "  " })), /can't be blank/);
    assert.equal(db.prepare("SELECT COUNT(*) FROM undo_action").pluck().get(), 0);
    assert.equal(db.prepare("SELECT capture_action_id FROM undo_state").pluck().get(), null);
  });

  test("the capture triggers record every column of every tracked table", () => {
    for (const table of ["entity", "entity_alias", "mention", "entity_group", "scene_battlemap_link", "suggestion_rejection", "image_candidate", "image"]) {
      const columns = (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
      for (const kind of ["insert", "update", "delete"]) {
        const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?").pluck().get(`undo_${table}_${kind}`) as string;
        const row = kind === "delete" ? "OLD" : "NEW";
        for (const c of columns) assert.ok(sql.includes(`'${c}', ${row}.${c}`), `${table}.${c} in undo_${table}_${kind}`);
      }
    }
  });

  test("edits through the API are undoable steps, with readable labels", async () => {
    const curtis = entity("Curtis Aberdee", 0);
    const app = await buildApp(db);
    const patch = await app.inject({ method: "PATCH", url: `/api/entities/${curtis}`, payload: { status: "dismissed" } });
    assert.equal(patch.statusCode, 200);
    const status = await app.inject({ method: "GET", url: `/api/campaigns/${campaignId}/undo` });
    assert.deepEqual(status.json(), { canUndo: 'Dismiss "Curtis Aberdee"', canRedo: null });

    const undone = await app.inject({ method: "POST", url: `/api/campaigns/${campaignId}/undo` });
    assert.deepEqual(undone.json(), { status: "done", label: 'Dismiss "Curtis Aberdee"', canUndo: null, canRedo: 'Dismiss "Curtis Aberdee"' });
    assert.equal(db.prepare("SELECT status FROM entity WHERE id = ?").pluck().get(curtis), "new");
    await app.close();
  });
});
