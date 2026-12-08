import { useEffect, useState } from "react";
import { api, type Category, type EntitySearchResult } from "./api.ts";

/** A small search box for choosing another entry in the campaign (for merge and move). */
export function EntityPicker(props: {
  campaignId: number;
  /** Entries to leave out of the results, e.g. the one being edited. */
  excludeIds: number[];
  /** Only offer entries in this category, when set. */
  category?: Category;
  placeholder: string;
  onPick: (entity: EntitySearchResult) => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<EntitySearchResult[]>([]);

  useEffect(() => {
    if (!query.trim()) {
      setResults([]);
      return;
    }
    let cancelled = false;
    // Wait for a pause in typing before asking the server.
    const timer = window.setTimeout(() => {
      api
        .searchEntities(props.campaignId, query)
        .then((found) => !cancelled && setResults(found))
        .catch(() => !cancelled && setResults([]));
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, props.campaignId]);

  const shown = results.filter(
    (r) => !props.excludeIds.includes(r.id) && (props.category === undefined || r.category === props.category),
  );

  return (
    <div className="picker">
      <input
        type="search"
        aria-label={props.placeholder}
        placeholder={props.placeholder}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {query.trim() && (
        <ul className="picker__results">
          {shown.length === 0 && <li className="empty">No matching entries.</li>}
          {shown.map((r) => (
            <li key={r.id}>
              <button className="entity-row" onClick={() => props.onPick(r)}>
                <span className="entity-row__name">{r.name}</span>
                <span className="badge">{r.category}</span>
                {r.status === "dismissed" && <span className="badge">dismissed</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
