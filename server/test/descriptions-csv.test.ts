import assert from "node:assert/strict";
import path from "node:path";
import { beforeEach, describe, test } from "node:test";
import { buildApp } from "../src/app.ts";
import { openDatabase, type DB } from "../src/db.ts";
import { asPlainText, parseCsv, toCsv } from "../src/entities/csv.ts";
import { EntityService, parseEditedAt } from "../src/entities/entities.ts";

const migrationsDir = path.resolve(import.meta.dirname, "..", "migrations");

describe("CSV", () => {
  test("round-trips commas, quotes, line breaks and accents", () => {
    const rows = [
      ["id", "description"],
      ["1", 'A "grizzled" dwarf, scarred\nacross one eye'],
      ["2", "Taye’Inar, the elven capital"],
    ];
    const csv = toCsv(rows);
    assert.ok(csv.startsWith("﻿"), "starts with a byte-order mark for Excel");
    assert.deepEqual(parseCsv(csv), rows);
  });

  test("accepts LF or CRLF line endings, skips blank lines, and rejects an unterminated quote", () => {
    assert.deepEqual(parseCsv("id,description\n1,hi\n\n2,there\n"), [["id", "description"], ["1", "hi"], ["2", "there"]]);
    assert.deepEqual(parseCsv("a,b\r\n1,\r\n"), [["a", "b"], ["1", ""]]);
    assert.throws(() => parseCsv('id,description\n1,"never closed'), /ends inside a quoted field/);
  });

  test("read-only text that a spreadsheet would run as a formula is neutralized", () => {
    assert.equal(asPlainText("=HYPERLINK(\"x\")"), "'=HYPERLINK(\"x\")");
    assert.equal(asPlainText("- Welcome by Alroyzo"), "'- Welcome by Alroyzo");
    assert.equal(asPlainText("Khorda"), "Khorda");
  });

  test("the last_edited column survives as text, and plain dates are read too", () => {
    assert.equal(parseEditedAt("as of 2026-12-06T02:48:29.799Z"), Date.parse("2026-12-06T02:48:29.799Z"));
    assert.equal(parseEditedAt("2026-12-06T02:48:29.799Z"), Date.parse("2026-12-06T02:48:29.799Z"));
    assert.equal(parseEditedAt("whenever"), null);
    assert.equal(parseEditedAt(""), null);
  });
});

describe("description import and export", () => {
  let db: DB;
  let service: EntityService;
  let campaignId: number;
  const insertId = (sql: string, ...params: unknown[]) => Number(db.prepare(sql).run(...params).lastInsertRowid);

  function entry(name: string, description = "") {
    const id = insertId("INSERT INTO entity (campaign_id, category, name, origin, description) VALUES (?, 'portrait', ?, 'manual', ?)", campaignId, name, description);
    db.prepare("INSERT INTO entity_alias (entity_id, alias, normalized) VALUES (?, ?, ?)").run(id, name, name.toLowerCase());
    return id;
  }

  /** Exports, applies `edit` to the parsed rows (like a spreadsheet would), and returns the CSV text. */
  function exportEdited(edit: (rows: string[][]) => void): string {
    const rows = parseCsv(service.exportDescriptions(campaignId, "portrait", "default").csv);
    edit(rows);
    return toCsv(rows);
  }

  beforeEach(() => {
    db = openDatabase(":memory:", migrationsDir);
    service = new EntityService(db);
    campaignId = insertId("INSERT INTO campaign (name) VALUES ('Myridia')");
  });

  test("export has one row per entry with names, notes, description and edit time", () => {
    const khorda = entry("Khorda Bloodfist", "Scarred half-orc");
    db.prepare("INSERT INTO entity_alias (entity_id, alias, normalized) VALUES (?, 'Khorda', 'khorda')").run(khorda);
    const { filename, csv } = service.exportDescriptions(campaignId, "portrait", "default");
    assert.equal(filename, "myridia-portrait-descriptions.csv");
    const [header, row] = parseCsv(csv);
    assert.deepEqual(header, ["id", "category", "name", "group", "other_names", "doc_notes", "description", "last_edited"]);
    assert.deepEqual(row!.slice(0, 7), [String(khorda), "portrait", "Khorda Bloodfist", "", "Khorda", "", "Scarred half-orc"]);
    assert.match(row![7]!, /^as of \d{4}-\d\d-\d\dT/);
  });

  test("a preview changes nothing; applying updates descriptions and marks entries reviewed", () => {
    const a = entry("Khorda Bloodfist");
    const b = entry("Lucy", "Spider-like construct");
    const csv = exportEdited((rows) => {
      rows[1]![6] = "Tall, scarred half-orc in hide armor";
    });

    const preview = service.importDescriptions(campaignId, csv, { apply: false });
    assert.deepEqual(preview.updated.map((u) => [u.id, u.before, u.after]), [[a, "", "Tall, scarred half-orc in hide armor"]]);
    assert.equal(preview.unchanged, 1);
    assert.equal(service.get(a).description, "", "the preview didn't save anything");

    service.importDescriptions(campaignId, csv, { apply: true });
    assert.deepEqual([service.get(a).description, service.get(a).status], ["Tall, scarred half-orc in hide armor", "active"]);
    assert.equal(service.get(b).description, "Spider-like construct");
  });

  test("staging puts imported text into drafts: nothing is saved, the entries aren't edited, and saving clears the draft", () => {
    const a = entry("Khorda Bloodfist", "old");
    const editedAt = service.get(a).updated_at;
    const csv = exportEdited((rows) => {
      rows[1]![6] = "Tall, scarred half-orc";
    });

    const report = service.importDescriptions(campaignId, csv, { apply: true, mode: "stage" });
    assert.equal(report.updated.length, 1);
    const staged = service.get(a);
    assert.deepEqual([staged.description, staged.draft, staged.has_draft, staged.updated_at], ["old", "Tall, scarred half-orc", 1, editedAt]);
    assert.equal(service.list(campaignId, "portrait", "default").entities[0]!.has_draft, 1);

    service.update(a, { description: "Tall, scarred half-orc" });
    assert.deepEqual([service.get(a).description, service.get(a).draft], ["Tall, scarred half-orc", null]);
  });

  test("a draft matching the saved description isn't kept, and a draft can be discarded", () => {
    const a = entry("Khorda Bloodfist", "Scarred half-orc");
    assert.deepEqual(service.setDraft(a, "Scarred half-orc, older"), { draft: "Scarred half-orc, older" });
    assert.equal(service.get(a).draft, "Scarred half-orc, older");
    assert.deepEqual(service.setDraft(a, " Scarred half-orc "), { draft: null });
    assert.equal(service.get(a).draft, null);

    service.setDraft(a, "something else");
    service.discardDraft(a);
    assert.equal(service.get(a).draft, null);
    assert.throws(() => service.setDraft(9999, "x"), /doesn't exist/);
  });

  test("a row whose entry was edited in the app after the export is skipped", async () => {
    const a = entry("Khorda Bloodfist", "old");
    const csv = exportEdited((rows) => {
      rows[1]![6] = "from the spreadsheet";
    });
    await new Promise((resolve) => setTimeout(resolve, 5)); // make sure the edit is later
    service.update(a, { description: "edited in the app" });

    const report = service.importDescriptions(campaignId, csv, { apply: true });
    assert.deepEqual(report.skipped.map((s) => [s.id, s.reason]), [[a, "Edited in the app after this file was exported."]]);
    assert.equal(service.get(a).description, "edited in the app");
  });

  test("columns can be reordered; bad ids, unknown entries and repeats are reported per line", () => {
    const a = entry("Khorda Bloodfist");
    const csv = toCsv([
      ["description", "ID"],
      ["Scarred", String(a)],
      ["x", "abc"],
      ["y", "99999"],
      ["again", String(a)],
    ]);
    const report = service.importDescriptions(campaignId, csv, { apply: true });
    assert.deepEqual(report.updated.map((u) => u.after), ["Scarred"]);
    assert.equal(report.checkedForEdits, false);
    assert.deepEqual(report.problems.map((p) => p.line), [3, 4, 5]);
    assert.throws(() => service.importDescriptions(campaignId, toCsv([["name"], ["x"]]), { apply: false }), /"id" column/);
  });

  test("the API serves the CSV as a download and imports from JSON", async () => {
    const a = entry("Khorda Bloodfist");
    const app = buildApp(db, { logger: false });
    const download = await app.inject({ method: "GET", url: `/api/campaigns/${campaignId}/descriptions.csv?category=portrait` });
    assert.equal(download.statusCode, 200);
    assert.match(download.headers["content-type"] as string, /text\/csv/);
    assert.match(download.headers["content-disposition"] as string, /attachment; filename="myridia-portrait-descriptions.csv"/);

    const rows = parseCsv(download.body);
    rows[1]![6] = "Imported";
    const applied = await app.inject({
      method: "POST",
      url: `/api/campaigns/${campaignId}/descriptions/import?apply=true`,
      payload: { csv: toCsv(rows) },
    });
    assert.equal(applied.json().updated.length, 1);
    assert.equal(service.get(a).description, "Imported");
    await app.close();
  });
});
