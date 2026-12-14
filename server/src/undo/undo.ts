import type { DB } from "../db.ts";

/** How many actions each campaign keeps for undo; older ones are dropped. */
export const UNDO_HISTORY_LIMIT = 100;

/** The tables the capture triggers watch (005_undo.sql), with their primary key columns. */
const TRACKED: Record<string, string[]> = {
  entity: ["id"],
  entity_alias: ["entity_id", "normalized"],
  mention: ["id"],
  entity_group: ["id"],
  scene_battlemap_link: ["id"],
  suggestion_rejection: ["kind", "first_entity_id", "second_entity_id"],
  image_candidate: ["id"],
  image: ["id"],
};

type Row = Record<string, unknown>;

/** One row an action touched: how it was before the action and after it (null: absent). */
interface Touched {
  table: string;
  key: unknown[];
  before: Row | null;
  after: Row | null;
  /** When the action first and last changed the row, as positions in its log. */
  first: number;
  last: number;
}

export interface UndoResult {
  /**
   * done: undone or redone. nothing: the list was empty. stale: the rows have
   * changed since (usually by a sync), so the action was dropped instead.
   */
  status: "done" | "nothing" | "stale";
  label: string | null;
  /** What's next on each list, for tooltips. */
  canUndo: string | null;
  canRedo: string | null;
}

const sameRow = (a: Row | null, b: Row | null): boolean => {
  if (a === null || b === null) return a === b;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k]);
};

/**
 * Undo and redo for edits made in the app. An action runs inside `record`,
 * which switches on the capture triggers for its transaction; undo and redo
 * then put the touched rows back, after checking nothing else changed them.
 */
export class UndoService {
  private readonly db: DB;
  private readonly columns = new Map<string, string[]>();

  constructor(db: DB) {
    this.db = db;
    for (const table of Object.keys(TRACKED)) {
      this.columns.set(
        table,
        (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name),
      );
    }
  }

  /**
   * Runs `action` as one undoable step for the campaign, in one transaction.
   * The label can depend on the action's result (e.g. how many entries changed).
   * An action that changes nothing isn't added to the history. A new action
   * clears the redo list, as in any editor.
   */
  record<T>(campaignId: number, label: string | ((result: T) => string), action: () => T): T {
    return this.db.transaction(() => {
      const actionId = Number(
        this.db.prepare("INSERT INTO undo_action (campaign_id, label) VALUES (?, '…')").run(campaignId).lastInsertRowid,
      );
      this.db.prepare("UPDATE undo_state SET capture_action_id = ?").run(actionId);
      let result: T;
      try {
        result = action();
      } finally {
        this.db.prepare("UPDATE undo_state SET capture_action_id = NULL").run();
      }
      // Updates that wrote the same values back still fire the triggers, so
      // compare each row's first and last state to see if anything changed.
      const changed = this.touchedRows(actionId).some((row) => !sameRow(row.before, row.after));
      if (!changed) {
        this.db.prepare("DELETE FROM undo_action WHERE id = ?").run(actionId);
        return result;
      }
      this.db
        .prepare("UPDATE undo_action SET label = ? WHERE id = ?")
        .run(typeof label === "function" ? label(result) : label, actionId);
      this.db.prepare("DELETE FROM undo_action WHERE campaign_id = ? AND undone = 1").run(campaignId);
      this.db
        .prepare(
          `DELETE FROM undo_action WHERE campaign_id = ? AND id NOT IN
             (SELECT id FROM undo_action WHERE campaign_id = ? ORDER BY id DESC LIMIT ?)`,
        )
        .run(campaignId, campaignId, UNDO_HISTORY_LIMIT);
      return result;
    })();
  }

  /** Undoes the campaign's latest action that's still done. */
  undo(campaignId: number): UndoResult {
    const action = this.db
      .prepare("SELECT id, label FROM undo_action WHERE campaign_id = ? AND undone = 0 ORDER BY id DESC LIMIT 1")
      .get(campaignId) as { id: number; label: string } | undefined;
    if (!action) return this.result(campaignId, "nothing", null);
    const applied = this.apply(action.id, "undo");
    if (!applied) {
      // Its rows have changed since, so it can't be undone safely: drop it.
      this.db.prepare("DELETE FROM undo_action WHERE id = ?").run(action.id);
      return this.result(campaignId, "stale", action.label);
    }
    return this.result(campaignId, "done", action.label);
  }

  /** Redoes the action undone most recently. */
  redo(campaignId: number): UndoResult {
    const action = this.db
      .prepare("SELECT id, label FROM undo_action WHERE campaign_id = ? AND undone = 1 ORDER BY id LIMIT 1")
      .get(campaignId) as { id: number; label: string } | undefined;
    if (!action) return this.result(campaignId, "nothing", null);
    const applied = this.apply(action.id, "redo");
    if (!applied) {
      // Later undone actions build on this one, so the whole redo list goes.
      this.db.prepare("DELETE FROM undo_action WHERE campaign_id = ? AND undone = 1").run(campaignId);
      return this.result(campaignId, "stale", action.label);
    }
    return this.result(campaignId, "done", action.label);
  }

  /** What undo and redo would do next, for tooltips. */
  status(campaignId: number): { canUndo: string | null; canRedo: string | null } {
    const next = (undone: 0 | 1, order: "ASC" | "DESC") =>
      (this.db
        .prepare(`SELECT label FROM undo_action WHERE campaign_id = ? AND undone = ? ORDER BY id ${order} LIMIT 1`)
        .pluck()
        .get(campaignId, undone) as string | undefined) ?? null;
    return { canUndo: next(0, "DESC"), canRedo: next(1, "ASC") };
  }

  private result(campaignId: number, status: UndoResult["status"], label: string | null): UndoResult {
    return { status, label, ...this.status(campaignId) };
  }

  /**
   * Puts every row the action touched back to its state before the action
   * (undo) or after it (redo), in one transaction. Returns false, changing
   * nothing, if any of those rows no longer matches the state the action left
   * (undo) or found (redo).
   */
  private apply(actionId: number, direction: "undo" | "redo"): boolean {
    const touched = this.touchedRows(actionId);
    return this.db.transaction(() => {
      for (const row of touched) {
        const expected = direction === "undo" ? row.after : row.before;
        if (!sameRow(this.current(row.table, row.key), expected)) return false;
      }
      // Undo walks the action backward and redo walks it forward, so rows come
      // back in an order the schema accepts (an entry before the mentions that
      // point at it). Foreign keys are still only checked at commit.
      this.db.pragma("defer_foreign_keys = ON");
      this.db.prepare("UPDATE undo_state SET replaying = 1").run();
      const ordered =
        direction === "undo" ? [...touched].sort((a, b) => b.last - a.last) : [...touched].sort((a, b) => a.first - b.first);
      for (const row of ordered) {
        const wanted = direction === "undo" ? row.before : row.after;
        if (wanted) this.write(row.table, row.key, wanted);
        else if (this.current(row.table, row.key)) this.remove(row.table, row.key);
      }
      this.db.prepare("UPDATE undo_state SET replaying = 0").run();
      this.db.prepare("UPDATE undo_action SET undone = ? WHERE id = ?").run(direction === "undo" ? 1 : 0, actionId);
      return true;
    })();
  }

  /** Each row the action touched once, with its state before the first change and after the last. */
  private touchedRows(actionId: number): Touched[] {
    const changes = this.db
      .prepare("SELECT table_name, row_key, before, after FROM undo_change WHERE action_id = ? ORDER BY id")
      .all(actionId) as { table_name: string; row_key: string; before: string | null; after: string | null }[];
    const rows = new Map<string, Touched>();
    changes.forEach((c, index) => {
      const id = `${c.table_name} ${c.row_key}`;
      const after = c.after === null ? null : (JSON.parse(c.after) as Row);
      const seen = rows.get(id);
      if (seen) {
        seen.after = after;
        seen.last = index;
      } else {
        rows.set(id, {
          table: c.table_name,
          key: JSON.parse(c.row_key) as unknown[],
          before: c.before === null ? null : (JSON.parse(c.before) as Row),
          after,
          first: index,
          last: index,
        });
      }
    });
    return [...rows.values()];
  }

  private where(table: string): string {
    return TRACKED[table]!.map((k) => `${k} = ?`).join(" AND ");
  }

  private current(table: string, key: unknown[]): Row | null {
    const cols = this.columns.get(table)!;
    const json = this.db
      .prepare(`SELECT json_object(${cols.map((c) => `'${c}', ${c}`).join(", ")}) FROM ${table} WHERE ${this.where(table)}`)
      .pluck()
      .get(...key) as string | undefined;
    return json === undefined ? null : (JSON.parse(json) as Row);
  }

  private write(table: string, key: unknown[], row: Row): void {
    const cols = this.columns.get(table)!;
    const values = cols.map((c) => row[c] ?? null);
    if (this.current(table, key)) {
      this.db.prepare(`UPDATE ${table} SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE ${this.where(table)}`).run(...values, ...key);
    } else {
      this.db.prepare(`INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).run(...values);
    }
  }

  private remove(table: string, key: unknown[]): void {
    this.db.prepare(`DELETE FROM ${table} WHERE ${this.where(table)}`).run(...key);
  }

  // --- what an action is about, for its campaign and label -------------------

  entity(entityId: number): { campaign_id: number; name: string; status: string } | undefined {
    return this.db.prepare("SELECT campaign_id, name, status FROM entity WHERE id = ?").get(entityId) as
      | { campaign_id: number; name: string; status: string }
      | undefined;
  }

  group(groupId: number): { campaign_id: number; label: string } | undefined {
    return this.db.prepare("SELECT campaign_id, label FROM entity_group WHERE id = ?").get(groupId) as
      | { campaign_id: number; label: string }
      | undefined;
  }

  linkCampaign(linkId: number): number | undefined {
    return this.db.prepare("SELECT campaign_id FROM scene_battlemap_link WHERE id = ?").pluck().get(linkId) as number | undefined;
  }

  candidateEntity(candidateId: number): { campaign_id: number; name: string } | undefined {
    return this.db
      .prepare(
        `SELECT e.campaign_id, e.name FROM image_candidate c
           JOIN image_request r ON r.id = c.request_id JOIN entity e ON e.id = r.entity_id
          WHERE c.id = ?`,
      )
      .get(candidateId) as { campaign_id: number; name: string } | undefined;
  }
}
