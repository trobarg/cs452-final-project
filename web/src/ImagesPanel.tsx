import { useEffect, useRef, useState } from "react";
import { api, type EntityImages, type ImageCandidate } from "./api.ts";
import { Lightbox, type LightboxItem } from "./Lightbox.tsx";

function host(url: string | null): string {
  if (!url) return "";
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** Kept images and image search for one entry. */
export function ImagesPanel(props: {
  entityId: number;
  /** The text in the description box, saved or not: searches are based on it. */
  description: string;
  /** Whether that text differs from the saved description. */
  unsaved: boolean;
  /** The doc's appearance notes, which searches fall back on when the box is empty. */
  notes: string;
  refreshKey: number;
  onChanged: () => void;
}) {
  const [data, setData] = useState<EntityImages | null>(null);
  const [searchIndex, setSearchIndex] = useState(0);
  const [queries, setQueries] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [working, setWorking] = useState<Set<number>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showRejected, setShowRejected] = useState(false);
  // Which grid the full-size preview is stepping through, and where.
  const [preview, setPreview] = useState<{ grid: "kept" | "results"; index: number } | null>(null);

  // The panel stays up when the list moves to another entry (EntityDetail), so
  // anything that finishes after that must not touch the new entry's view.
  const current = useRef(props.entityId);
  current.current = props.entityId;
  const shownFor = useRef<number | null>(null);
  const stillHere = (entityId: number) => current.current === entityId;

  /** Reloads this entry's images; null if the list has moved on meanwhile. */
  const load = async (entityId = props.entityId) => {
    const next = await api.entityImages(entityId);
    if (!stillHere(entityId)) return null;
    setData(next);
    return next;
  };

  useEffect(() => {
    let cancelled = false;
    api
      .entityImages(props.entityId)
      .then((next) => {
        if (cancelled) return;
        if (shownFor.current !== props.entityId) {
          // Another entry: clear what belonged to the previous one.
          shownFor.current = props.entityId;
          setError(null);
          setNotice(null);
          setShowRejected(false);
          setPreview(null);
          setWorking(new Set());
        }
        setData(next);
        setSearchIndex(0);
        setQueries(next.searches[0]?.queries ?? []);
      })
      .catch((err: Error) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [props.entityId, props.refreshKey]);

  async function search(typed?: string[]) {
    const entityId = props.entityId;
    setBusy(typed ? "Searching…" : "Writing search queries and searching…");
    setError(null);
    setNotice(null);
    try {
      const run = await api.imageSearch(entityId, props.description, typed);
      if (!(await load(entityId))) return;
      setSearchIndex(0);
      setQueries(run.queries);
      if (run.warnings?.length) setNotice(`Some sources had trouble: ${run.warnings.join(" ")}`);
      if (run.candidates.length === 0) setNotice("No images found. Try editing the queries or the description.");
    } catch (err) {
      if (stillHere(entityId)) setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function onCandidate(candidate: ImageCandidate, action: "keep" | "reject" | "undo") {
    const entityId = props.entityId;
    setWorking((w) => new Set(w).add(candidate.id));
    setError(null);
    setNotice(null);
    try {
      if (action === "keep") {
        const { usedPreview } = await api.keepCandidate(candidate.id);
        props.onChanged();
        if (usedPreview && stillHere(entityId)) {
          setNotice("That site blocked downloading the original, so the search engine's preview copy was kept instead.");
        }
      } else {
        await api.decideCandidate(candidate.id, action === "reject" ? "rejected" : "pending");
      }
      await load(entityId);
    } catch (err) {
      if (stillHere(entityId)) setError((err as Error).message);
    } finally {
      setWorking((w) => {
        const next = new Set(w);
        next.delete(candidate.id);
        return next;
      });
    }
  }

  async function removeImage(imageId: number) {
    const entityId = props.entityId;
    setError(null);
    try {
      await api.deleteImage(imageId);
      props.onChanged();
      const next = await load(entityId);
      if (!next) return;
      // Step back if the preview was showing the last kept image.
      setPreview((p) => (p?.grid === "kept" ? (next.images.length ? { grid: "kept", index: Math.min(p.index, next.images.length - 1) } : null) : p));
    } catch (err) {
      if (stillHere(entityId)) setError((err as Error).message);
    }
  }

  async function exportToFoundry() {
    setBusy("Exporting…");
    setError(null);
    setNotice(null);
    const entityId = props.entityId;
    try {
      const result = await api.exportEntity(entityId);
      if (!(await load(entityId))) return;
      setNotice(
        result.failed.length
          ? `Export problem: ${result.failed[0]!.error}`
          : `Exported to Foundry: ${result.copied} copied, ${result.unchanged} already up to date.`,
      );
    } catch (err) {
      if (stillHere(entityId)) setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function copyPath(foundryPath: string) {
    try {
      await navigator.clipboard.writeText(foundryPath);
      setNotice(`Copied: ${foundryPath}`);
    } catch {
      setNotice(`Foundry path: ${foundryPath}`);
    }
  }

  if (!data) return error ? <p className="banner banner--error">{error}</p> : null;

  const run = data.searches[searchIndex];
  const rejected = run?.candidates.filter((c) => c.decision === "rejected").length ?? 0;
  const shown = run?.candidates.filter((c) => showRejected || c.decision !== "rejected") ?? [];
  const editedQueries = queries.map((q) => q.trim()).filter(Boolean);
  const queriesChanged = run !== undefined && JSON.stringify(editedQueries) !== JSON.stringify(run.queries);

  const keptItems: LightboxItem[] = data.images.map((image) => ({
    key: `kept-${image.id}`,
    src: api.imageFileUrl(image.id),
    title: "Kept image",
    meta: image.width && image.height ? `${image.width}×${image.height}` : undefined,
  }));
  const resultItems: LightboxItem[] = shown.map((c) => ({
    key: `result-${c.id}`,
    src: c.image_url,
    fallbackSrc: c.thumbnail_url,
    title: c.title,
    pageUrl: c.page_url,
    meta: [host(c.page_url ?? c.image_url), c.width && c.height ? `${c.width}×${c.height}` : "", c.decision !== "pending" ? c.decision : ""]
      .filter(Boolean)
      .join(" · "),
  }));

  /** Keep / Not this / Undo buttons, shared by the grid tiles and the full-size preview. */
  const candidateActions = (c: ImageCandidate) =>
    c.decision === "kept" ? (
      <span className="badge badge--ok">kept</span>
    ) : c.decision === "rejected" ? (
      <button className="link-button" disabled={working.has(c.id)} onClick={() => onCandidate(c, "undo")}>
        Undo reject
      </button>
    ) : (
      <>
        <button disabled={working.has(c.id)} title="Download this image and keep it with the entry" onClick={() => onCandidate(c, "keep")}>
          {working.has(c.id) ? "Saving…" : "Keep"}
        </button>
        <button
          className="link-button"
          disabled={working.has(c.id)}
          title="Hide this result. Show rejected brings it back."
          onClick={() => onCandidate(c, "reject")}
        >
          Not this
        </button>
      </>
    );

  return (
    <div className="images">
      <h3>Images ({data.images.length})</h3>
      {error && (
        <p className="banner banner--error" role="alert">
          {error}
        </p>
      )}
      {notice && <p className="banner">{notice}</p>}

      {data.images.length > 0 && (
        <ul className="image-grid">
          {data.images.map((image, index) => (
            <li key={image.id} className="image-tile image-tile--kept">
              <button className="image-tile__open" title="View full size" onClick={() => setPreview({ grid: "kept", index })}>
                <img src={api.imageFileUrl(image.id)} alt="Kept image" loading="lazy" />
              </button>
              <div className="image-tile__bar">
                <span className="image-tile__size">{image.width && image.height ? `${image.width}×${image.height}` : "kept"}</span>
                <button className="link-button" onClick={() => removeImage(image.id)}>
                  Remove
                </button>
              </div>
              {image.foundry_path && (
                <button
                  className="image-tile__foundry"
                  title={`In Foundry as ${image.foundry_path}. Click to copy the path.`}
                  onClick={() => copyPath(image.foundry_path!)}
                >
                  In Foundry · copy path
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {data.images.length > 0 && (
        <div className="detail-actions">
          <button
            className="secondary"
            disabled={!!busy}
            title="Copy this entry's kept images into the campaign's Foundry folder (set in campaign settings)"
            onClick={exportToFoundry}
          >
            {data.images.some((i) => !i.foundry_path) ? "Export to Foundry" : "Export again"}
          </button>
        </div>
      )}

      <div className="detail-actions">
        <button
          disabled={!!busy}
          title="Claude writes a few image search queries from the description, then the app searches the web with them"
          onClick={() => search()}
        >
          {busy ?? (data.searches.length ? "New search from the description" : "Find images")}
        </button>
        {!props.description.trim() && !props.notes ? (
          <span className="hint">No description yet: queries will come from the name and the doc's mentions.</span>
        ) : props.unsaved && props.description.trim() ? (
          <span className="hint">Searches use the text in the box, even though it isn't saved.</span>
        ) : null}
      </div>

      {run && (
        <div className="search-run">
          <div className="search-run__header">
            {data.searches.length > 1 ? (
              <select
                aria-label="Which search to show"
                value={searchIndex}
                onChange={(e) => {
                  const index = Number(e.target.value);
                  setSearchIndex(index);
                  setQueries(data.searches[index]!.queries);
                }}
              >
                {data.searches.map((s, i) => (
                  <option key={s.id} value={i}>
                    {i === 0 ? "Latest search" : `Earlier search ${i}`} ·{" "}
                    {new Date(s.created_at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
                  </option>
                ))}
              </select>
            ) : (
              <span className="detail-label">Latest search</span>
            )}
            {rejected > 0 && (
              <label className="hint">
                <input type="checkbox" checked={showRejected} onChange={(e) => setShowRejected(e.target.checked)} /> Show {rejected} rejected
              </label>
            )}
          </div>
          {run.description_snapshot && (
            <p className="hint" title="The description this search was based on">
              Based on: {run.description_snapshot}
            </p>
          )}
          <div className="queries">
            {queries.map((q, i) => (
              <input
                key={i}
                aria-label={`Search query ${i + 1}`}
                value={q}
                maxLength={200}
                onChange={(e) => setQueries((list) => list.map((old, j) => (j === i ? e.target.value : old)))}
                onKeyDown={(e) => e.key === "Enter" && queriesChanged && editedQueries.length && search(editedQueries)}
              />
            ))}
            {queries.length < 5 && (
              <button className="link-button" onClick={() => setQueries((list) => [...list, ""])}>
                + Add a query
              </button>
            )}
            {queriesChanged && editedQueries.length > 0 && (
              <button className="secondary" disabled={!!busy} onClick={() => search(editedQueries)}>
                Search with these queries
              </button>
            )}
          </div>

          {shown.length === 0 ? (
            <p className="empty">No results to show.</p>
          ) : (
            <ul className="image-grid">
              {shown.map((c, index) => (
                <li key={c.id} className={`image-tile image-tile--${c.decision}`}>
                  <button className="image-tile__open" title="View full size" onClick={() => setPreview({ grid: "results", index })}>
                    {/* Thumbnails load straight from the search engine; nothing is stored until you keep one. */}
                    <img src={c.thumbnail_url ?? c.image_url} alt={c.title ?? ""} loading="lazy" referrerPolicy="no-referrer" />
                  </button>
                  {/* A long site name is cut short, but the size always shows in full. */}
                  <div className="image-tile__meta">
                    <span className="image-tile__source">
                      {c.page_url ? (
                        <a href={c.page_url} target="_blank" rel="noreferrer" title={c.title ?? "Open the page this image came from"}>
                          {host(c.page_url)} ↗
                        </a>
                      ) : (
                        host(c.image_url)
                      )}
                    </span>
                    {c.width && c.height ? <span className="image-tile__size">· {c.width}×{c.height}</span> : null}
                  </div>
                  <div className="image-tile__bar">{candidateActions(c)}</div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {preview && (
        <Lightbox
          items={preview.grid === "kept" ? keptItems : resultItems}
          index={preview.index}
          onIndexChange={(index) => setPreview({ ...preview, index })}
          onClose={() => setPreview(null)}
          actions={(item) => {
            if (preview.grid === "kept") {
              const image = data.images[preview.index];
              return image ? (
                <button className="secondary danger" onClick={() => removeImage(image.id)}>
                  Remove
                </button>
              ) : null;
            }
            const candidate = shown.find((c) => `result-${c.id}` === item.key);
            return candidate ? candidateActions(candidate) : null;
          }}
        />
      )}
    </div>
  );
}
