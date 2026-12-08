import { useEffect, useMemo, useState } from "react";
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

/** A row at the top level of the list: one entity, or a group with its visible members. */
type Row = { kind: "entity"; entity: EntityListItem } | { kind: "group"; group: GroupInfo; members: EntityListItem[] };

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
  selectedId: number | null;
  refreshKey: number;
  /** What's typed in the search box. Kept by the parent so it carries across tabs. */
  search: string;
  /** The search text actually sent to the server (settled after a pause in typing). */
  query: string;
  onSearchChange: (text: string) => void;
  onSelect: (entityId: number) => void;
  onError: (message: string) => void;
}) {
  const [view, setView] = useState<EntityView>("default");
  const [sort, setSort] = useState<SortMode>("mentions");
  const [data, setData] = useState<EntityListData | null>(null);
  const [collapsed, setCollapsed] = useState<Set<number>>(new Set());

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
    // A group sorts by its best member, or by its label when sorting by name.
    const lead = (row: Row): EntityListItem =>
      row.kind === "entity" ? row.entity : sort === "name" ? { ...row.members[0]!, name: row.group.label } : row.members[0]!;
    return result.sort((a, b) => order(lead(a), lead(b)));
  }, [data, sort]);

  const toggle = (groupId: number) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });

  const searching = props.query.trim().length >= 2;

  const renderEntity = (entity: EntityListItem, nested = false) => (
    <li key={entity.id}>
      <button
        className={`entity-row${nested ? " entity-row--nested" : ""}${entity.id === props.selectedId ? " entity-row--selected" : ""}`}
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
    <section className="entity-list" aria-label={props.categoryLabel}>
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
          <input
            type="search"
            placeholder="Search names, descriptions, mentions…"
            aria-label="Search names, descriptions, links and mentions in every tab"
            value={props.search}
            onChange={(e) => props.onSearchChange(e.target.value)}
          />
          <select aria-label="Sort by" value={sort} onChange={(e) => setSort(e.target.value as SortMode)}>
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
      </div>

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
              <button className="group__header" aria-expanded={!collapsed.has(row.group.id)} onClick={() => toggle(row.group.id)}>
                <span aria-hidden="true">{collapsed.has(row.group.id) ? "▸" : "▾"}</span>
                <span className="entity-row__name">{row.group.label}</span>
                {row.group.origin === "suggested" && (
                  <span className="badge" title="Grouped automatically by sync">
                    suggested
                  </span>
                )}
                <span className="entity-row__count">{row.members.length}</span>
              </button>
              {!collapsed.has(row.group.id) && <ul className="entity-rows">{row.members.map((m) => renderEntity(m, true))}</ul>}
            </li>
          ),
        )}
      </ul>
    </section>
  );
}
