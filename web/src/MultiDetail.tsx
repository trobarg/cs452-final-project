import { useEffect, useState } from "react";
import { api, type EntitySummary } from "./api.ts";
import { DismissIcon, RestoreIcon, ReviewedIcon, SearchIcon } from "./icons.tsx";

const entries = (n: number) => `${n} ${n === 1 ? "entry" : "entries"}`;

/**
 * Several entries picked together in the list (drag, Shift-click or
 * Cmd-click): a short summary of each, like a group's versions, and actions
 * for all of them at once. Each action is one undo step.
 */
export function MultiDetail(props: {
  campaignId: number;
  entityIds: number[];
  refreshKey: number;
  /** A batch image search is running, so another can't start. */
  batchRunning: boolean;
  onChanged: () => void;
  /** Opens one entry on its own (and ends the selection). */
  onOpen: (entityId: number) => void;
  onClear: () => void;
  onFindImages: (entityIds: number[], what: string) => void;
}) {
  const [items, setItems] = useState<EntitySummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ids = props.entityIds.join(",");

  // The previous summaries stay up while a changed selection loads, so growing
  // a selection doesn't flash.
  useEffect(() => {
    let cancelled = false;
    api
      .entitySummaries(props.campaignId, props.entityIds)
      .then((next) => !cancelled && setItems(next))
      .catch((err: Error) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [props.campaignId, ids, props.refreshKey]);

  if (!items) {
    return <section className="entity-detail">{error ? <p className="banner banner--error">{error}</p> : <p className="empty">Loading…</p>}</section>;
  }

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      props.onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const fresh = items.filter((i) => i.status === "new").map((i) => i.id);
  const dismissed = items.filter((i) => i.status === "dismissed").map((i) => i.id);
  const shown = items.filter((i) => i.status !== "dismissed").map((i) => i.id);

  return (
    <section className="entity-detail" aria-label="Selected entries">
      <h2>{entries(items.length)} selected</h2>
      <p className="hint">
        Drag or Shift-click in the list to select a range, and Cmd-click to add or remove one.{" "}
        <button className="link-button" onClick={props.onClear}>
          Clear selection
        </button>
      </p>
      {error && (
        <p className="banner banner--error" role="alert">
          {error}
        </p>
      )}

      <div className="detail-actions multi-actions">
        {fresh.length > 0 && (
          <button
            className="secondary action action--ok"
            disabled={busy}
            title="Clear the new badges of the selected entries"
            onClick={() => run(() => api.markReviewed(props.campaignId, fresh))}
          >
            <ReviewedIcon /> Mark {fresh.length} reviewed
          </button>
        )}
        {shown.length > 0 && (
          <button
            className="secondary action"
            disabled={busy || props.batchRunning}
            title={props.batchRunning ? "A batch search is already running" : "Search for images for each selected entry"}
            onClick={() => props.onFindImages(shown, `${entries(shown.length)} selected`)}
          >
            <SearchIcon /> Find images for {shown.length}
          </button>
        )}
        {shown.length > 0 && (
          <button
            className="secondary action action--faint-danger"
            disabled={busy}
            title="Hide the selected entries. New mentions still attach to them, so they won't come back."
            onClick={() => run(() => api.setStatusMany(props.campaignId, shown, "dismiss"))}
          >
            <DismissIcon /> Dismiss {shown.length}
          </button>
        )}
        {dismissed.length > 0 && (
          <button
            className="secondary action"
            disabled={busy}
            title="Bring the dismissed entries among these back into the list"
            onClick={() => run(() => api.setStatusMany(props.campaignId, dismissed, "restore"))}
          >
            <RestoreIcon /> Restore {dismissed.length}
          </button>
        )}
      </div>

      <ul className="multi-list">
        {items.map((item) => (
          <li key={item.id} className="multi-card">
            <div className="multi-card__head">
              <button className="text-link multi-card__name" title="Open this entry on its own" onClick={() => props.onOpen(item.id)}>
                {item.name}
              </button>
              {item.status === "new" && <span className="badge badge--new">new</span>}
              {item.status === "dismissed" && <span className="badge">dismissed</span>}
              {item.is_orphaned === 1 && <span className="badge badge--warn">orphaned</span>}
              {item.possible_duplicate_of !== null && (
                <span className="badge badge--warn" title="Possible duplicate">
                  dup?
                </span>
              )}
              <span className="entity-row__count" title="Mentions in the docs">
                {item.live_mention_count}
              </span>
            </div>
            {item.draft !== null ? (
              <p className="multi-card__text">
                <span className="badge badge--draft" title="Not saved yet">
                  draft
                </span>{" "}
                {item.draft}
              </p>
            ) : item.description ? (
              <p className="multi-card__text">{item.description}</p>
            ) : (
              <p className="hint multi-card__text">
                No description yet{item.notes.length > 0 ? `. From the doc: ${item.notes.join("; ")}` : "."}
              </p>
            )}
            {item.image_ids.length > 0 && (
              <div className="multi-card__images">
                {item.image_ids.map((id) => (
                  <img key={id} src={api.imageFileUrl(id)} alt="" loading="lazy" />
                ))}
                {item.image_count > item.image_ids.length && <span className="hint">+{item.image_count - item.image_ids.length}</span>}
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
