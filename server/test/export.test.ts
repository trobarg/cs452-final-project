import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { buildApp } from "../src/app.ts";
import { openDatabase, type DB } from "../src/db.ts";
import { FoundryExportService, slugify } from "../src/export/foundry.ts";

const migrationsDir = path.resolve(import.meta.dirname, "..", "migrations");

describe("slugify", () => {
  test("makes safe, readable file names", () => {
    assert.equal(slugify("Khorda Bloodfist"), "khorda-bloodfist");
    assert.equal(slugify("Alroyzo’s Academy"), "alroyzos-academy");
    assert.equal(slugify("Taye’Inar (capital)"), "tayeinar-capital");
    assert.equal(slugify("../../etc/passwd"), "etc-passwd");
    assert.equal(slugify("???"), "entry");
  });
});

describe("FoundryExportService", () => {
  let db: DB;
  let dataDir: string;
  let foundry: string;
  let exporter: FoundryExportService;
  let campaignId: number;

  const insertId = (sql: string, ...params: unknown[]) => Number(db.prepare(sql).run(...params).lastInsertRowid);

  /** Adds an entry with one kept image whose file holds `content`. */
  function entryWithImage(name: string, category: string, content: string) {
    const entityId = insertId("INSERT INTO entity (campaign_id, category, name, origin) VALUES (?, ?, ?, 'manual')", campaignId, category, name);
    const bytes = Buffer.from(content);
    const sha = createHash("sha256").update(bytes).digest("hex");
    const relative = path.join("images", String(entityId), `${sha.slice(0, 32)}.png`);
    mkdirSync(path.join(dataDir, path.dirname(relative)), { recursive: true });
    writeFileSync(path.join(dataDir, relative), bytes);
    const imageId = insertId(
      "INSERT INTO image (entity_id, file_path, sha256, mime_type) VALUES (?, ?, ?, 'image/png')",
      entityId, relative, sha,
    );
    return { entityId, imageId };
  }

  beforeEach(() => {
    db = openDatabase(":memory:", migrationsDir);
    dataDir = mkdtempSync(path.join(tmpdir(), "cif-data-"));
    foundry = mkdtempSync(path.join(tmpdir(), "cif-foundry-"));
    exporter = new FoundryExportService(db, dataDir);
    campaignId = insertId("INSERT INTO campaign (name) VALUES ('Myridia')");
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(foundry, { recursive: true, force: true });
  });

  test("the export folder must be an existing absolute folder", () => {
    assert.throws(() => exporter.setFolder(campaignId, "relative/path"), /full path/);
    assert.throws(() => exporter.setFolder(campaignId, path.join(foundry, "missing")), /doesn't exist/);
    assert.throws(() => exporter.exportCampaign(campaignId), /Choose an export folder/);
    exporter.setFolder(campaignId, foundry);
    assert.equal(db.prepare("SELECT export_folder FROM campaign").pluck().get(), foundry);
    exporter.setFolder(campaignId, null);
    assert.equal(db.prepare("SELECT export_folder FROM campaign").pluck().get(), null);
  });

  test("exports by category and group, skips unchanged files, and reports Foundry paths", () => {
    exporter.setFolder(campaignId, foundry);
    const khorda = entryWithImage("Khorda Bloodfist", "portrait", "khorda");
    const winter = entryWithImage("Ravenscrest (winter)", "scene", "winter");
    const groupId = insertId("INSERT INTO entity_group (campaign_id, label, category) VALUES (?, 'Ravenscrest seasons', 'scene')", campaignId);
    db.prepare("UPDATE entity SET group_id = ?, group_source = 'manual' WHERE id = ?").run(groupId, winter.entityId);

    const first = exporter.exportCampaign(campaignId);
    assert.deepEqual([first.copied, first.unchanged, first.failed], [2, 0, []]);
    assert.equal(first.folder, path.join(foundry, "campaign-images", "myridia"));
    assert.equal(exporter.foundryPath(khorda.imageId), `campaign-images/myridia/portrait/khorda-bloodfist-${khorda.imageId}.png`);
    assert.equal(
      exporter.foundryPath(winter.imageId),
      `campaign-images/myridia/scene/ravenscrest-seasons/ravenscrest-winter-${winter.imageId}.png`,
    );
    assert.equal(readFileSync(path.join(foundry, exporter.foundryPath(khorda.imageId)!), "utf8"), "khorda");

    const again = exporter.exportCampaign(campaignId);
    assert.deepEqual([again.copied, again.unchanged], [0, 2]);
  });

  test("a renamed entry's file moves; an old copy edited outside the app is left alone", () => {
    exporter.setFolder(campaignId, foundry);
    const a = entryWithImage("Curtis", "portrait", "curtis");
    const b = entryWithImage("Uramaz", "portrait", "uramaz");
    exporter.exportCampaign(campaignId);
    const oldA = path.join(foundry, exporter.foundryPath(a.imageId)!);
    const oldB = path.join(foundry, exporter.foundryPath(b.imageId)!);
    writeFileSync(oldB, "edited in Foundry"); // someone changed this copy

    db.prepare("UPDATE entity SET name = 'Curtis Aberdee' WHERE id = ?").run(a.entityId);
    db.prepare("UPDATE entity SET name = 'Uramaz the Terrible' WHERE id = ?").run(b.entityId);
    exporter.exportCampaign(campaignId);

    assert.ok(!existsSync(oldA), "the untouched old copy is removed");
    assert.ok(existsSync(oldB), "the edited old copy is kept");
    assert.match(exporter.foundryPath(a.imageId)!, /curtis-aberdee-/);
  });

  test("exporting one entry only touches its images", () => {
    exporter.setFolder(campaignId, foundry);
    const a = entryWithImage("Khorda Bloodfist", "portrait", "a");
    const b = entryWithImage("Lucy", "portrait", "b");
    assert.equal(exporter.exportEntity(a.entityId).copied, 1);
    assert.equal(exporter.foundryPath(b.imageId), null);
  });

  test("campaign settings: rename, set the folder, and delete everything in a campaign", async () => {
    const app = buildApp(db, { logger: false, dataDir });
    insertId("INSERT INTO campaign (name) VALUES ('Other')");
    const renamed = await app.inject({ method: "PATCH", url: `/api/campaigns/${campaignId}`, payload: { name: "Myridia II", exportFolder: foundry } });
    assert.equal(renamed.statusCode, 200);
    assert.deepEqual([renamed.json().name, renamed.json().export_folder], ["Myridia II", foundry]);
    const frequency = await app.inject({ method: "PATCH", url: `/api/campaigns/${campaignId}`, payload: { autoSyncMinutes: 15 } });
    assert.equal(frequency.json().auto_sync_minutes, 15);
    const tooOften = await app.inject({ method: "PATCH", url: `/api/campaigns/${campaignId}`, payload: { autoSyncMinutes: 0 } });
    assert.equal(tooOften.statusCode, 400);
    const clash = await app.inject({ method: "PATCH", url: `/api/campaigns/${campaignId}`, payload: { name: "other" } });
    assert.deepEqual([clash.statusCode, clash.json().error], [409, 'A campaign named "other" already exists.']);

    entryWithImage("Khorda Bloodfist", "portrait", "a");
    const exported = await app.inject({ method: "POST", url: `/api/campaigns/${campaignId}/export` });
    assert.equal(exported.json().copied, 1);

    assert.equal((await app.inject({ method: "DELETE", url: `/api/campaigns/${campaignId}` })).statusCode, 204);
    assert.equal(db.prepare("SELECT COUNT(*) FROM entity").pluck().get(), 0);
    assert.equal(db.prepare("SELECT COUNT(*) FROM image").pluck().get(), 0);
    // Exported copies stay: Foundry scenes may still use them.
    assert.ok(existsSync(path.join(foundry, "campaign-images", "myridia-ii", "portrait")));
    await app.close();
  });
});
