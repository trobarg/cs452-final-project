import { useEffect, useState } from "react";
import { api, type BatchStatus, type CampaignOverview, type Category, type EntityRef } from "./api.ts";

const CATEGORY_LABELS: Record<Category, string> = {
  portrait: "Portraits",
  creature: "Creatures",
  scene: "Scenes",
  battlemap: "Battlemaps",
  item: "Items",
};

const CATEGORY_SINGULAR: Record<Category, string> = {
  portrait: "portrait",
  creature: "creature",
  scene: "scene",
  battlemap: "battlemap",
  item: "item",
};

function when(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "never";
}

/** An entry's name as a plain accent-colored link. */
function EntryLink(props: { entry: EntityRef; onOpen: (entry: EntityRef) => void }) {
  return (
    <button className="text-link" onClick={() => props.onOpen(props.entry)}>
      {props.entry.name}
    </button>
  );
}

/** Entries as aligned rows (name, then category), shortened with a "show all" toggle. */
function EntryRows(props: { entries: EntityRef[]; onOpen: (entry: EntityRef) => void; limit?: number }) {
  const [all, setAll] = useState(false);
  const limit = props.limit ?? 6;
  const shown = all ? props.entries : props.entries.slice(0, limit);
  return (
    <>
      <ul className="row-list">
        {shown.map((e) => (
          <li key={e.id}>
            <EntryLink entry={e} onOpen={props.onOpen} />
            <span className="row-list__meta">{CATEGORY_SINGULAR[e.category]}</span>
          </li>
        ))}
      </ul>
      {props.entries.length > limit && (
        <button className="link-button" onClick={() => setAll((a) => !a)}>
          {all ? "Show fewer" : `Show all ${props.entries.length}`}
        </button>
      )}
    </>
  );
}

/** The campaign at a glance: the default view when no entry or group is open. */
export function Overview(props: {
  campaignId: number;
  campaignName: string;
  refreshKey: number;
  onOpenEntity: (entityId: number, category: Category) => void;
  onOpenTab: (category: Category) => void;
  onOpenDocs: () => void;
  onChanged: () => void;
}) {
  const [data, setData] = useState<CampaignOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [batch, setBatch] = useState<BatchStatus | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .overview(props.campaignId)
      .then((next) => !cancelled && setData(next))
      .catch((err: Error) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [props.campaignId, props.refreshKey]);

  // Follow a batch search started from here until it finishes.
  useEffect(() => {
    if (!batch?.running) return;
    const timer = window.setInterval(() => {
      api
        .batchStatus(batch.id)
        .then((next) => {
          setBatch(next);
          if (!next.running) props.onChanged();
        })
        .catch(() => setBatch(null));
    }, 2000);
    return () => window.clearInterval(timer);
  }, [batch?.id, batch?.running]);

  if (!data) {
    return <section className="entity-detail">{error ? <p className="banner banner--error">{error}</p> : <p className="empty">Loading…</p>}</section>;
  }

  const open = (e: EntityRef) => props.onOpenEntity(e.id, e.category);
  const totals = data.progress.reduce(
    (t, p) => ({ total: t.total + p.total, described: t.described + p.described, withImages: t.withImages + p.withImages }),
    { total: 0, described: 0, withImages: 0 },
  );
  const { unreviewed, duplicates, orphaned, readyForImages: ready } = data.attention;

  async function searchReady() {
    const n = ready.length;
    const ok = window.confirm(
      `Search for images for ${n} entries that have a description or doc notes but no images yet?\n\n` +
        `This makes up to ${n} small Claude calls (roughly a cent each) and up to ${n * 3} Brave searches ` +
        `(about ${Math.ceil((n * 3) / 10)}% of the free monthly credit). Results wait on each entry for you to review.`,
    );
    if (!ok) return;
    try {
      setBatch(await api.startBatchSearch(props.campaignId, ready.map((e) => e.id)));
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <section className="entity-detail overview" aria-label="Campaign overview">
      <h2>{props.campaignName}</h2>
      <p className="hint">
        {totals.total} entries · {totals.described} described · {totals.withImages} with images
      </p>
      <p className="overview-prompt">
        Select an entry or group in the list to open it here. Each tab remembers what you last opened, and the title at the
        top always brings you back to this overview.
      </p>
      {error && <p className="banner banner--error">{error}</p>}

      <h3>Progress</h3>
      <table className="progress-table">
        <thead>
          <tr>
            <th scope="col">Tab</th>
            <th scope="col">Entries</th>
            <th scope="col">Reviewed</th>
            <th scope="col">Described</th>
            <th scope="col">With images</th>
            <th scope="col">In Foundry</th>
          </tr>
        </thead>
        <tbody>
          {data.progress.map((p) => (
            <tr key={p.category}>
              <th scope="row">
                <button className="text-link" onClick={() => props.onOpenTab(p.category)}>
                  {CATEGORY_LABELS[p.category]}
                </button>
              </th>
              <td>{p.total}</td>
              {[p.reviewed, p.described, p.withImages, p.exported].map((n, i) => (
                <td key={i}>
                  <span className="progress-cell">
                    {n}
                    <span className="progress-bar" aria-hidden="true">
                      <span style={{ width: `${p.total ? Math.round((n / p.total) * 100) : 0}%` }} />
                    </span>
                  </span>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>

      <h3>Needs attention</h3>
      {/* At a glance first; the lists below only appear for things that have entries. */}
      <div className="stat-strip">
        <div className="stat">
          <span className="stat__number">{unreviewed}</span>
          <span className="stat__label">not reviewed</span>
        </div>
        <div className={duplicates.length ? "stat stat--warn" : "stat"}>
          <span className="stat__number">{duplicates.length}</span>
          <span className="stat__label">possible duplicate{duplicates.length === 1 ? "" : "s"}</span>
        </div>
        <div className="stat">
          <span className="stat__number">{ready.length}</span>
          <span className="stat__label">ready for images</span>
        </div>
        <div className={orphaned.length ? "stat stat--warn" : "stat"}>
          <span className="stat__number">{orphaned.length}</span>
          <span className="stat__label">orphaned</span>
        </div>
      </div>

      {duplicates.length > 0 && (
        <div className="attention-section">
          <h4>Possible duplicates</h4>
          <ul className="row-list">
            {duplicates.map((d) => (
              <li key={d.id}>
                <span className="row-list__main">
                  <EntryLink entry={d} onOpen={open} />
                  <span className="row-list__meta">might be</span>
                  <EntryLink entry={d.other} onOpen={open} />
                </span>
                <span className="row-list__meta">{CATEGORY_SINGULAR[d.category]}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {ready.length > 0 && (
        <div className="attention-section">
          <div className="attention-section__header">
            <h4>Ready for images</h4>
            {!batch?.running && (
              <button className="secondary" onClick={searchReady}>
                Find images for all {ready.length}
              </button>
            )}
          </div>
          <p className="hint">Entries with a description or notes from the doc, and no images yet.</p>
          {batch?.running && (
            <p className="banner" aria-live="polite">
              Searching: {batch.done + batch.failed + batch.skipped} of {batch.total}
              {batch.current ? ` (now: ${batch.current})` : ""}
            </p>
          )}
          {batch && !batch.running && (
            <p className="banner banner--ok" aria-live="polite">
              Finished: {batch.done} searched{batch.failed ? `, ${batch.failed} failed` : ""}. Open an entry to review its results.
            </p>
          )}
          <EntryRows entries={ready} onOpen={open} />
        </div>
      )}

      {orphaned.length > 0 && (
        <div className="attention-section">
          <h4>Orphaned</h4>
          <p className="hint">No longer mentioned in the docs. Keep, dismiss or delete them.</p>
          <EntryRows entries={orphaned} onOpen={open} />
        </div>
      )}

      <h3>Docs</h3>
      {data.docs.length === 0 ? (
        <p className="empty">
          No docs yet.{" "}
          <button className="text-link" onClick={props.onOpenDocs}>
            Add one
          </button>{" "}
          to get started.
        </p>
      ) : (
        <ul className="row-list">
          {data.docs.map((d) => (
            <li key={d.id}>
              <span className="row-list__main">
                <button className="text-link" onClick={props.onOpenDocs}>
                  {d.title ?? "Untitled doc"}
                </button>
                {d.state !== "active" && <span className={d.state === "unavailable" ? "badge badge--warn" : "badge"}>{d.state}</span>}
                {d.pending > 0 && <span className="row-list__meta">{d.pending} paragraphs waiting to be read</span>}
              </span>
              <span className="row-list__meta">synced {when(d.last_synced_at)}</span>
              {d.last_error && <span className="doc__error row-list__full">{d.last_error}</span>}
            </li>
          ))}
        </ul>
      )}

      <h3>Recently found</h3>
      {data.recent.length === 0 ? (
        <p className="empty">Nothing yet.</p>
      ) : (
        <table className="recent-table">
          <tbody>
            {data.recent.map((r) => (
              <tr key={r.id}>
                <td>
                  <EntryLink entry={r} onOpen={open} />
                </td>
                <td className="row-list__meta">{CATEGORY_SINGULAR[r.category]}</td>
                <td className="row-list__meta recent-table__when">{when(r.created_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
