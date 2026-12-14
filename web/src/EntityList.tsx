import { useEffect, useMemo, useRef, useState } from "react";
import {
  api,
  type Category,
  type EntityList as EntityListData,
  type EntityListItem,
  type EntityView,
  type GroupInfo,
  type SearchMatch,
} from "./api.ts";
import { Highlight } from "./Highlight.tsx";
import { GroupIcon, ReviewedIcon, SearchIcon } from "./icons.tsx";
import { ImportDescriptions } from "./ImportDescriptions.tsx";
import { shortcutBlocked } from "./keys.ts";
import type { BatchStatus } from "./api.ts";

type SortMode = "mentions" | "name" | "appearance" | "recent";

const SORT_LABELS: Record<SortMode, string> = {
  mentions: "Most mentioned",
  name: "Name",
  appearance: "First appearance in the doc",
  recent: "Recently added",
};

const VIEW_LABELS: Record<EntityView, string> = {
  default: "Current",
  orphaned: "Orphaned",
  dismissed: "Dismissed",
  all: "All",
};

/** How a search result says where it matched. */
const MATCH_LABELS: Record<SearchMatch["field"], string> = {
  name: "Name",
  alias: "Also called",
  description: "Description",
  notes: "From the doc",
  version: "Version",
  link: "Linked",
  mention: "Mention",
};

/** Search results list the most direct kind of match first. */
const MATCH_RANK: Record<SearchMatch["field"], number> = {
  name: 0,
  alias: 1,
  description: 2,
  notes: 3,
  version: 4,
  link: 5,
  mention: 6,
};

const matchRank = (entity: EntityListItem) => (entity.match ? MATCH_RANK[entity.match.field] : 0);

/** What the detail pane is showing: one entry, or a group of versions. */
export type Selection = { kind: "entity" | "group"; id: number };

/** A row at the top level of the list: one entity, or a group with its visible members. */
type Row = { kind: "entity"; entity: EntityListItem } | { kind: "group"; group: GroupInfo; members: EntityListItem[] };

const SORT_STORAGE_KEY = "campaign-image-finder.sort";

/** The attribute that lets the keyboard find a row on the page, e.g. data-nav="entity-12". */
const navKey = (s: Selection) => `${s.kind}-${s.id}`;

/**
 * The sort chosen for each tab, kept in this browser so it survives reloads.
 * Storage can be unavailable (private windows, blocked site data), so every
 * access is guarded and a missing value falls back to "Most mentioned".
 */
function loadSorts(): Partial<Record<Category, SortMode>> {
  try {
    const saved = JSON.parse(window.localStorage.getItem(SORT_STORAGE_KEY) ?? "{}") as Record<string, string>;
    return Object.fromEntries(Object.entries(saved).filter(([, mode]) => mode in SORT_LABELS)) as Partial<Record<Category, SortMode>>;
  } catch {
    return {};
  }
}

function saveSorts(sorts: Partial<Record<Category, SortMode>>): void {
  try {
    window.localStorage.setItem(SORT_STORAGE_KEY, JSON.stringify(sorts));
  } catch {
    // Not saved; the choice still applies until the page is reloaded.
  }
}

function compare(mode: SortMode, a: EntityListItem, b: EntityListItem): number {
  switch (mode) {
    case "mentions":
      return b.live_mention_count - a.live_mention_count || a.name.localeCompare(b.name);
    case "appearance":
      // Entries with no live mention (manual or orphaned) go last.
      return (a.first_appearance ?? "~").localeCompare(b.first_appearance ?? "~") || a.name.localeCompare(b.name);
    case "recent":
      return b.created_at.localeCompare(a.created_at) || b.id - a.id;
    default:
      return a.name.localeCompare(b.name);
  }
}

export function EntityList(props: {
  campaignId: number;
  category: Category;
  categoryLabel: string;
  selected: Selection | null;
  refreshKey: number;
  /** What's typed in the search box. Kept by the parent so it carries across tabs. */
  search: string;
  /** The search text actually sent to the server (settled after a pause in typing). */
  query: string;
  onSearchChange: (text: string) => void;
  onSelect: (entityId: number) => void;
  onSelectGroup: (groupId: number) => void;
  /** Shows the campaign overview, which the arrow keys treat as sitting above the first row. */
  onShowOverview: () => void;
  onError: (message: string) => void;
  /** Called after something in the campaign changes (e.g. an import), so other views refresh. */
  onChanged: () => void;
}) {
  const [importing, setImporting] = useState(false);
  const [view, setView] = useState<EntityView>("default");
  // Each tab keeps its own sort order.
  const [sorts, setSorts] = useState<Partial<Record<Category, SortMode>>>(loadSorts);
  const sort: SortMode = sorts[props.category] ?? "mentions";
  const setSort = (mode: SortMode) =>
    setSorts((current) => {
      const next = { ...current, [props.category]: mode };
      saveSorts(next);
      return next;
    });
  const [data, setData] = useState<EntityListData | null>(null);
  const [collapsed, setCollapsed] = useState<Set<number>>(new Set());
  const [batch, setBatch] = useState<BatchStatus | null>(null);

  // While a batch search runs, check on it every couple of seconds.
  useEffect(() => {
    if (!batch?.running) return;
    const timer = window.setInterval(() => {
      api
        .batchStatus(batch.id)
        .then(setBatch)
        .catch(() => setBatch(null));
    }, 2000);
    return () => window.clearInterval(timer);
  }, [batch?.id, batch?.running]);

  /** Entries in this view (and search) with no images yet, which a batch search would cover. */
  const needingImages = (data?.entities ?? []).filter((e) => e.image_count === 0 && e.status !== "dismissed");

  async function startBatch() {
    const n = needingImages.length;
    const ok = window.confirm(
      `Search for images for ${n} ${props.categoryLabel.toLowerCase()} that don't have any yet?\n\n` +
        `This makes up to ${n} small Claude calls (roughly a cent each) to write queries, and up to ${n * 3} Brave searches ` +
        `(about ${Math.ceil((n * 3) / 10)}% of the free monthly credit). Entries with no description and no notes from the doc are skipped. ` +
        `Results wait on each entry for you to review.`,
    );
    if (!ok) return;
    try {
      setBatch(await api.startBatchSearch(props.campaignId, needingImages.map((e) => e.id)));
    } catch (err) {
      props.onError((err as Error).message);
    }
  }

  useEffect(() => {
    let cancelled = false;
    api
      .listEntities(props.campaignId, props.category, view, props.query)
      .then((list) => !cancelled && setData(list))
      .catch((err: Error) => !cancelled && props.onError(err.message));
    return () => {
      cancelled = true;
    };
  }, [props.campaignId, props.category, view, props.query, props.refreshKey]);

  const searching = props.query.trim().length >= 2;

  const rows = useMemo<Row[]>(() => {
    if (!data) return [];
    const groups = new Map(data.groups.map((g) => [g.id, g]));
    const byGroup = new Map<number, EntityListItem[]>();
    const result: Row[] = [];
    for (const entity of data.entities) {
      if (entity.group_id !== null && groups.has(entity.group_id)) {
        const members = byGroup.get(entity.group_id) ?? [];
        members.push(entity);
        byGroup.set(entity.group_id, members);
      } else {
        result.push({ kind: "entity", entity });
      }
    }
    // While searching, the kind of match comes first and the chosen sort breaks ties.
    const order = (a: EntityListItem, b: EntityListItem) => matchRank(a) - matchRank(b) || compare(sort, a, b);
    for (const [groupId, members] of byGroup) {
      members.sort(order);
      result.push({ kind: "group", group: groups.get(groupId)!, members });
    }
    // Groups with nothing to show here (empty, or all versions hidden) still
    // appear in the Current view, so they can be opened and filled.
    if (view === "default" && !searching) {
      for (const group of data.groups) {
        if (!byGroup.has(group.id)) result.push({ kind: "group", group, members: [] });
      }
    }
    // A group sorts by its best member, or by its label when sorting by name.
    const placeholder = (group: GroupInfo): EntityListItem => ({
      id: -group.id, category: group.category, name: group.label, status: "active", origin: "manual", group_id: group.id,
      group_source: "manual", possible_duplicate_of: null, has_description: 0, live_mention_count: -1, is_orphaned: 0,
      first_appearance: null, image_count: 0, created_at: "", alias_text: null,
    });
    const lead = (row: Row): EntityListItem => {
      if (row.kind === "entity") return row.entity;
      const first = row.members[0] ?? placeholder(row.group);
      return sort === "name" ? { ...first, name: row.group.label } : first;
    };
    return result.sort((a, b) => order(lead(a), lead(b)));
  }, [data, sort, view, searching]);

  /** New entries in this view (and search), which the quick "Mark reviewed" button covers. */
  const unreviewed = (data?.entities ?? []).filter((e) => e.status === "new");

  async function markAllReviewed() {
    const n = unreviewed.length;
    const what = `${n} new ${searching ? "matching " : ""}${props.categoryLabel.toLowerCase()}`;
    if (!window.confirm(`Mark ${what} reviewed? The "new" badges go away; nothing else about them changes.`)) return;
    try {
      await api.markReviewed(props.campaignId, unreviewed.map((e) => e.id));
      props.onChanged();
    } catch (err) {
      props.onError((err as Error).message);
    }
  }

  // Every row the arrow keys can land on, top to bottom: entries, group
  // headers, and the versions of groups that are expanded.
  const nav = useMemo<Selection[]>(
    () =>
      rows.flatMap((row): Selection[] =>
        row.kind === "entity"
          ? [{ kind: "entity", id: row.entity.id }]
          : [
              { kind: "group", id: row.group.id },
              ...(collapsed.has(row.group.id) ? [] : row.members.map((m): Selection => ({ kind: "entity", id: m.id }))),
            ],
      ),
    [rows, collapsed],
  );

  // Up and Down step through the list and open each row. The campaign overview
  // sits in the loop between the last row and the first: Down from the last row
  // and Up from the first go to it, and from it Down opens the first row and Up
  // the last. (Left and Right switch tabs; see App.tsx.)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== "ArrowUp" && e.key !== "ArrowDown") || shortcutBlocked(e) || nav.length === 0) return;
      const current = props.selected;
      const index = current ? nav.findIndex((s) => s.kind === current.kind && s.id === current.id) : -1;
      const toOverview = e.key === "ArrowDown" ? index === nav.length - 1 : index === 0;
      if (toOverview) {
        e.preventDefault();
        props.onShowOverview();
        (document.activeElement as HTMLElement | null)?.blur();
        return;
      }
      const next: Selection | undefined =
        e.key === "ArrowDown" ? nav[index + 1] : nav[index < 0 ? nav.length - 1 : index - 1];
      if (!next) return;
      e.preventDefault();
      if (next.kind === "entity") props.onSelect(next.id);
      else props.onSelectGroup(next.id);
      // Move focus along, so Enter or Space acts on the row now shown.
      document.querySelector<HTMLElement>(`[data-nav="${navKey(next)}"]`)?.focus({ preventScroll: true });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Keep the open row in view whenever a different one is chosen (not on every
  // refresh, so a list scrolled by hand stays put during auto-sync). The tools
  // pinned at the top of the list cover its first rows, so the list scrolls as
  // if its top edge were just below them; their height changes (a batch
  // search's progress, a search's match count), so it's measured each time.
  const listRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const list = listRef.current;
    const row = props.selected && list?.querySelector(`[data-nav="${navKey(props.selected)}"]`);
    if (!list || !row) return;
    const pinned = list.querySelector<HTMLElement>(".list-controls")?.offsetHeight ?? 0;
    list.style.scrollPaddingTop = `${pinned}px`;
    row.scrollIntoView({ block: "nearest" });
  }, [props.selected?.kind, props.selected?.id]);

  const toggle = (groupId: number) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });

  const renderEntity = (entity: EntityListItem, nested = false) => (
    <li key={entity.id}>
      <button
        data-nav={navKey({ kind: "entity", id: entity.id })}
        className={`entity-row${nested ? " entity-row--nested" : ""}${props.selected?.kind === "entity" && props.selected.id === entity.id ? " entity-row--selected" : ""}`}
        onClick={() => props.onSelect(entity.id)}
      >
        <span className="entity-row__name">
          <Highlight text={entity.name} query={searching ? props.query : ""} />
        </span>
        {entity.status === "new" && <span className="badge badge--new">new</span>}
        {entity.status === "dismissed" && <span className="badge">dismissed</span>}
        {entity.is_orphaned === 1 && <span className="badge badge--warn">orphaned</span>}
        {entity.possible_duplicate_of !== null && (
          <span className="badge badge--warn" title="Possible duplicate">
            dup?
          </span>
        )}
        {entity.has_description === 1 && (
          <span className="badge badge--ok" title="Has a description">
            desc
          </span>
        )}
        {entity.image_count > 0 && (
          <span className="badge badge--ok" title="Images kept">
            {entity.image_count} img
          </span>
        )}
        <span className="entity-row__count" title="Mentions in the docs">
          {entity.live_mention_count}
        </span>
        {/* Where the search found its text, when it wasn't the name itself. */}
        {entity.match && entity.match.field !== "name" && (
          <span className="entity-row__match">
            <span className="entity-row__match-label">{MATCH_LABELS[entity.match.field]}:</span>{" "}
            <Highlight text={entity.match.snippet} query={props.query} />
          </span>
        )}
      </button>
    </li>
  );

  return (
    <section className="entity-list" aria-label={props.categoryLabel} ref={listRef}>
      <div className="list-controls">
        <div className="view-switch" role="tablist" aria-label="View">
          {(Object.keys(VIEW_LABELS) as EntityView[]).map((v) => (
            <button
              key={v}
              role="tab"
              aria-selected={view === v}
              className={view === v ? "chip chip--active" : "chip"}
              onClick={() => setView(v)}
            >
              {VIEW_LABELS[v]} {data ? `(${data.viewCounts[v]})` : ""}
            </button>
          ))}
        </div>
        <div className="list-controls__row">
          {/* The icon stays when the list is too narrow for the placeholder text (see styles.css). */}
          <span className="search-field">
            <SearchIcon />
            <input
              type="search"
              placeholder="Search names, descriptions, mentions…"
              aria-label="Search names, descriptions, links and mentions in every tab"
              value={props.search}
              onChange={(e) => props.onSearchChange(e.target.value)}
            />
          </span>
          <select className="sort-select" aria-label="Sort by" value={sort} onChange={(e) => setSort(e.target.value as SortMode)}>
            {(Object.keys(SORT_LABELS) as SortMode[]).map((mode) => (
              <option key={mode} value={mode}>
                {SORT_LABELS[mode]}
              </option>
            ))}
          </select>
        </div>
        {searching && data && (
          <p className="hint">
            {data.entities.length} of {data.viewCounts[view]} {props.categoryLabel.toLowerCase()} match “{props.query.trim()}”.
          </p>
        )}
        {batch?.running ? (
          <p className="banner" aria-live="polite">
            Searching for images: {batch.done + batch.failed + batch.skipped} of {batch.total}
            {batch.current ? ` (now: ${batch.current})` : ""}
          </p>
        ) : batch ? (
          <p className="banner banner--ok" aria-live="polite">
            Image search finished: {batch.done} searched
            {batch.skipped ? `, ${batch.skipped} skipped (no description or notes)` : ""}
            {batch.failed ? `, ${batch.failed} failed (${batch.errors.slice(0, 2).join("; ")})` : ""}. Open an entry to review its results.{" "}
            <button className="link-button" onClick={() => setBatch(null)}>
              Dismiss
            </button>
          </p>
        ) : (
          needingImages.length > 1 && (
            <button className="secondary batch-button" onClick={startBatch}>
              Find images for {needingImages.length} {searching ? "matching " : ""}without images
            </button>
          )
        )}
        {unreviewed.length > 1 && (
          <button
            className="secondary action action--ok batch-button"
            title="Clear the new badges in this list at once. One entry at a time: open it and press R."
            onClick={markAllReviewed}
          >
            <ReviewedIcon /> Mark {unreviewed.length} new {searching ? "matching " : ""}as reviewed
          </button>
        )}
        {data && data.entities.length > 0 && (
          <div className="csv-tools">
            <span className="detail-label">Descriptions:</span>
            <a
              className="link-button"
              href={api.descriptionsCsvUrl(props.campaignId, props.category, view, searching ? props.query : "")}
              download
              title={`Download the ${data.entities.length} ${props.categoryLabel.toLowerCase()} shown here as a CSV to fill in`}
            >
              Export CSV
            </a>
            <button className="link-button" onClick={() => setImporting(true)}>
              Import CSV
            </button>
          </div>
        )}
      </div>
      {importing && (
        <ImportDescriptions campaignId={props.campaignId} onClose={() => setImporting(false)} onImported={props.onChanged} />
      )}

      {data && rows.length === 0 && (
        <p className="empty">
          {searching
            ? `No ${props.categoryLabel.toLowerCase()} match. The numbers on the other tabs show where there are matches.`
            : view === "default"
              ? `No ${props.categoryLabel.toLowerCase()} yet. Add a doc and sync it to get started.`
              : `No ${VIEW_LABELS[view].toLowerCase()} ${props.categoryLabel.toLowerCase()}.`}
        </p>
      )}

      <ul className="entity-rows">
        {rows.map((row) =>
          row.kind === "entity" ? (
            renderEntity(row.entity)
          ) : (
            <li key={`group-${row.group.id}`} className="group">
              <div
                className={`group__header${props.selected?.kind === "group" && props.selected.id === row.group.id ? " entity-row--selected" : ""}`}
              >
                {/* The name lines up with ungrouped entries; badges sit where an entry's badges do, and the
                    toggle takes the mention-count column so a group's number can't be read as mentions. */}
                <button
                  className="group__open"
                  data-nav={navKey({ kind: "group", id: row.group.id })}
                  title="Open this group"
                  onClick={() => props.onSelectGroup(row.group.id)}
                >
                  <span className="entity-row__name">{row.group.label}</span>
                  <span className="group-count" title={`${row.members.length} version${row.members.length === 1 ? "" : "s"} shown here`}>
                    <GroupIcon />
                    {row.members.length}
                  </span>
                  {row.group.origin === "suggested" && (
                    <span className="badge" title="Grouped automatically by sync">
                      suggested
                    </span>
                  )}
                </button>
                <button
                  className="group__toggle"
                  aria-expanded={!collapsed.has(row.group.id)}
                  aria-label={collapsed.has(row.group.id) ? "Show versions" : "Hide versions"}
                  onClick={() => toggle(row.group.id)}
                >
                  {collapsed.has(row.group.id) ? "▸" : "▾"}
                </button>
              </div>
              {!collapsed.has(row.group.id) && <ul className="entity-rows">{row.members.map((m) => renderEntity(m, true))}</ul>}
            </li>
          ),
        )}
      </ul>
    </section>
  );
}
