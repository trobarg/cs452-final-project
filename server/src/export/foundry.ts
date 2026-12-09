import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { DB } from "../db.ts";
import { badRequest, conflict, notFound } from "../errors.ts";

/** Where Foundry keeps user data by default, per platform. Only used as a suggestion. */
export function defaultFoundryDataFolder(): string {
  const home = homedir();
  if (process.platform === "darwin") return path.join(home, "Library", "Application Support", "FoundryVTT", "Data");
  if (process.platform === "win32") return path.join(process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local"), "FoundryVTT", "Data");
  return path.join(home, ".local", "share", "FoundryVTT", "Data");
}

/** A safe folder or file name: "Khorda Bloodfist" -> "khorda-bloodfist". */
export function slugify(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return slug || "entry";
}

export interface ExportResult {
  folder: string;
  copied: number;
  unchanged: number;
  failed: { imageId: number; error: string }[];
}

interface ImageToExport {
  id: number;
  file_path: string;
  sha256: string;
  exported_path: string | null;
  entity_name: string;
  category: string;
  group_label: string | null;
}

const sha256Of = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

/**
 * Copies kept images into a folder Foundry can use (SPEC.md section 4, step 7):
 *   <export folder>/campaign-images/<campaign>/<category>/[<group>/]<entry>-<image id>.<ext>
 *
 * Exporting again is safe: files already there with the same content are
 * skipped. If an entry was renamed, its file moves, but the old copy is only
 * removed if it's still exactly what this app wrote. Images removed in the app
 * are never deleted from the export folder, since Foundry scenes may use them.
 */
export class FoundryExportService {
  private readonly db: DB;
  private readonly dataDir: string;

  constructor(db: DB, dataDir: string) {
    this.db = db;
    this.dataDir = dataDir;
  }

  /** The folder suggested in settings, if Foundry's default data folder exists on this machine. */
  suggestedFolder(): string | null {
    const folder = defaultFoundryDataFolder();
    return existsSync(folder) ? folder : null;
  }

  /** Validates and saves a campaign's export folder (or clears it with null). */
  setFolder(campaignId: number, folder: string | null): void {
    this.requireCampaign(campaignId);
    let value: string | null = null;
    if (folder !== null && folder.trim() !== "") {
      const expanded = folder.trim().replace(/^~(?=$|[/\\])/, homedir());
      if (!path.isAbsolute(expanded)) throw badRequest("Give the full path to the folder, e.g. /Users/you/FoundryData/Data.");
      if (!existsSync(expanded) || !statSync(expanded).isDirectory()) throw badRequest("That folder doesn't exist.");
      value = path.resolve(expanded);
    }
    this.db.prepare("UPDATE campaign SET export_folder = ? WHERE id = ?").run(value, campaignId);
  }

  /** The path Foundry would use for an exported image (relative to its Data folder), or null if not exported. */
  foundryPath(imageId: number): string | null {
    const row = this.db
      .prepare(
        `SELECT i.exported_path, c.export_folder FROM image i
           JOIN entity e ON e.id = i.entity_id JOIN campaign c ON c.id = e.campaign_id
          WHERE i.id = ?`,
      )
      .get(imageId) as { exported_path: string | null; export_folder: string | null } | undefined;
    if (!row?.exported_path || !row.export_folder) return null;
    return path.relative(row.export_folder, row.exported_path).split(path.sep).join("/");
  }

  exportCampaign(campaignId: number): ExportResult {
    return this.run(campaignId, "e.campaign_id = ?", [campaignId]);
  }

  exportEntity(entityId: number): ExportResult {
    const entity = this.db.prepare("SELECT campaign_id FROM entity WHERE id = ?").get(entityId) as { campaign_id: number } | undefined;
    if (!entity) throw notFound("That entry doesn't exist.");
    return this.run(entity.campaign_id, "e.id = ?", [entityId]);
  }

  private run(campaignId: number, where: string, params: unknown[]): ExportResult {
    const campaign = this.requireCampaign(campaignId);
    if (!campaign.export_folder) throw conflict("Choose an export folder for this campaign first (Campaign settings).");
    if (!existsSync(campaign.export_folder)) throw conflict(`The export folder ${campaign.export_folder} no longer exists.`);
    const root = path.join(campaign.export_folder, "campaign-images", slugify(campaign.name));

    const images = this.db
      .prepare(
        `SELECT i.id, i.file_path, i.sha256, i.exported_path, e.name AS entity_name, e.category, g.label AS group_label
           FROM image i JOIN entity e ON e.id = i.entity_id LEFT JOIN entity_group g ON g.id = e.group_id
          WHERE ${where} ORDER BY i.id`,
      )
      .all(...params) as ImageToExport[];

    const result: ExportResult = { folder: root, copied: 0, unchanged: 0, failed: [] };
    const record = this.db.prepare("UPDATE image SET exported_path = ? WHERE id = ?");

    for (const image of images) {
      try {
        const source = path.join(this.dataDir, image.file_path);
        const folder = path.join(root, image.category, ...(image.group_label ? [slugify(image.group_label)] : []));
        const target = path.join(folder, `${slugify(image.entity_name)}-${image.id}${path.extname(image.file_path)}`);
        // Names are slugged, but check anyway that nothing escapes the export folder.
        if (!path.resolve(target).startsWith(path.resolve(root) + path.sep)) throw new Error("Unsafe file name.");

        if (existsSync(target) && sha256Of(target) === image.sha256) {
          result.unchanged++;
        } else {
          mkdirSync(folder, { recursive: true });
          copyFileSync(source, target);
          result.copied++;
        }
        // The entry was renamed or regrouped since the last export: tidy up the
        // old copy, but only if it's untouched since this app wrote it.
        if (image.exported_path && image.exported_path !== target && existsSync(image.exported_path)) {
          if (sha256Of(image.exported_path) === image.sha256) rmSync(image.exported_path);
        }
        record.run(target, image.id);
      } catch (err) {
        result.failed.push({ imageId: image.id, error: (err as Error).message });
      }
    }
    return result;
  }

  private requireCampaign(campaignId: number) {
    const campaign = this.db.prepare("SELECT id, name, export_folder FROM campaign WHERE id = ?").get(campaignId) as
      | { id: number; name: string; export_folder: string | null }
      | undefined;
    if (!campaign) throw notFound("That campaign doesn't exist.");
    return campaign;
  }
}
