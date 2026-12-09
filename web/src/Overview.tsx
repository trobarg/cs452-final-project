import { useEffect, useState } from "react";
import { api, type BatchStatus, type CampaignOverview, type Category, type EntityRef } from "./api.ts";

const CATEGORY_LABELS: Record<Category, string> = {
  portrait: "Portraits",
  creature: "Creatures",
  scene: "Scenes",
  battlemap: "Battlemaps",
  item: "Items",
};

function when(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "never";
}

/** A short list of entries with a "show all" toggle. */
function EntryList(props: { entries: EntityRef[]; onOpen: (entry: EntityRef) => void; limit?: number }) {
  const [all, setAll] = useState(false);
  const limit = props.limit ?? 8;
  const shown = all ? props.entries : props.entries.slice(0, limit);
  return (
    <>
      <ul className="overview-list">
        {shown.map((e) => (
          <li key={e.id}>
            <button className="link-button" onClick={() => props.onOpen(e)}>
              {e.name}
            </button>{" "}
            <span className="badge">{e.category}</span>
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

/** The campaign at a glance, shown when no entry or group is open. */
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
      api.batchStatus(batch.id).then((next) => {
        setBatch(next);
        if (!next.running) props.onChanged();
      }).catch(() => setBatch(null));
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
  const ready = data.attention.readyForImages;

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
                <button className="link-button" onClick={() => props.onOpenTab(p.category)}>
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
      <div className="overview-grid">
        <div className="overview-card">
          <div className="overview-card__title">Not reviewed yet</div>
          <p className="overview-card__number">{data.attention.unreviewed}</p>
          <p className="hint">New entries from sync. Open one to review it; editing anything marks it reviewed.</p>
        </div>

        <div className="overview-card">
          <div className="overview-card__title">Possible duplicates ({data.attention.duplicates.length})</div>
          {data.attention.duplicates.length === 0 ? (
            <p className="hint">None.</p>
          ) : (
            <ul className="overview-list">
              {data.attention.duplicates.map((d) => (
                <li key={d.id}>
                  <button className="link-button" onClick={() => open(d)}>
                    {d.name}
                  </button>{" "}
                  might be{" "}
                  <button className="link-button" onClick={() => open(d.other)}>
                    {d.other.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="overview-card">
          <div className="overview-card__title">Ready for images ({ready.length})</div>
          {ready.length === 0 ? (
            <p className="hint">Entries with a description or doc notes and no images appear here.</p>
          ) : batch?.running ? (
            <p className="banner" aria-live="polite">
              Searching: {batch.done + batch.failed + batch.skipped} of {batch.total}
              {batch.current ? ` (now: ${batch.current})` : ""}
            </p>
          ) : (
            <>
              {batch && (
                <p className="banner banner--ok" aria-live="polite">
                  Finished: {batch.done} searched{batch.failed ? `, ${batch.failed} failed` : ""}. Open an entry to review its results.
                </p>
              )}
              <button className="secondary" onClick={searchReady}>
                Find images for all {ready.length}
              </button>
              <EntryList entries={ready} onOpen={open} limit={5} />
            </>
          )}
        </div>

        <div className="overview-card">
          <div className="overview-card__title">Orphaned ({data.attention.orphaned.length})</div>
          {data.attention.orphaned.length === 0 ? (
            <p className="hint">None: every entry from the docs is still mentioned there.</p>
          ) : (
            <>
              <p className="hint">No longer mentioned in the docs. Keep, dismiss or delete them.</p>
              <EntryList entries={data.attention.orphaned} onOpen={open} limit={5} />
            </>
          )}
        </div>
      </div>

      <h3>Docs</h3>
      {data.docs.length === 0 ? (
        <p className="empty">
          No docs yet.{" "}
          <button className="link-button" onClick={props.onOpenDocs}>
            Add one
          </button>{" "}
          to get started.
        </p>
      ) : (
        <ul className="overview-list">
          {data.docs.map((d) => (
            <li key={d.id}>
              <button className="link-button" onClick={props.onOpenDocs}>
                {d.title ?? "Untitled doc"}
              </button>{" "}
              {d.state !== "active" && <span className={d.state === "unavailable" ? "badge badge--warn" : "badge"}>{d.state}</span>}{" "}
              <span className="hint">
                last synced {when(d.last_synced_at)}
                {d.pending ? ` · ${d.pending} paragraphs waiting to be read` : ""}
              </span>
              {d.last_error && <div className="doc__error">{d.last_error}</div>}
            </li>
          ))}
        </ul>
      )}

      <h3>Recently found</h3>
      {data.recent.length === 0 ? (
        <p className="empty">Nothing yet.</p>
      ) : (
        <ul className="overview-list overview-list--columns">
          {data.recent.map((r) => (
            <li key={r.id}>
              <button className="link-button" onClick={() => open(r)}>
                {r.name}
              </button>{" "}
              <span className="badge">{r.category}</span> <span className="hint">{when(r.created_at)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
