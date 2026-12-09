import { useEffect, useState, type ReactNode } from "react";

export interface LightboxItem {
  key: string;
  /** The full-size image to show. */
  src: string;
  /** A smaller copy to fall back to if the full-size one won't load (some sites block it). */
  fallbackSrc?: string | null;
  title?: string | null;
  /** The page the image came from. */
  pageUrl?: string | null;
  meta?: string;
}

/** A full-window image viewer with previous/next, a link to the source page, and actions. */
export function Lightbox(props: {
  items: LightboxItem[];
  index: number;
  onIndexChange: (index: number) => void;
  onClose: () => void;
  /** Buttons for the current image (keep, reject, remove…). */
  actions?: (item: LightboxItem) => ReactNode;
}) {
  const item = props.items[props.index];
  const [usingFallback, setUsingFallback] = useState(false);
  const [loaded, setLoaded] = useState(false);

  // Each image starts with its full-size version.
  useEffect(() => {
    setUsingFallback(false);
    setLoaded(false);
  }, [item?.key]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") props.onClose();
      if (e.key === "ArrowRight" && props.index < props.items.length - 1) props.onIndexChange(props.index + 1);
      if (e.key === "ArrowLeft" && props.index > 0) props.onIndexChange(props.index - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props.index, props.items.length]);

  if (!item) return null;
  const src = usingFallback && item.fallbackSrc ? item.fallbackSrc : item.src;

  return (
    <div className="lightbox" role="dialog" aria-modal="true" aria-label={item.title ?? "Image preview"} onClick={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="lightbox__frame" onClick={(e) => e.target === e.currentTarget && props.onClose()}>
        <button
          className="lightbox__nav lightbox__nav--prev"
          aria-label="Previous image"
          disabled={props.index === 0}
          onClick={() => props.onIndexChange(props.index - 1)}
        >
          ‹
        </button>
        {!loaded && <p className="lightbox__loading">Loading…</p>}
        <img
          key={src}
          src={src}
          alt={item.title ?? ""}
          referrerPolicy="no-referrer"
          style={loaded ? undefined : { visibility: "hidden" }}
          onLoad={() => setLoaded(true)}
          onError={() => {
            if (!usingFallback && item.fallbackSrc) setUsingFallback(true);
            else setLoaded(true);
          }}
        />
        <button
          className="lightbox__nav lightbox__nav--next"
          aria-label="Next image"
          disabled={props.index >= props.items.length - 1}
          onClick={() => props.onIndexChange(props.index + 1)}
        >
          ›
        </button>
      </div>
      <div className="lightbox__bar">
        <div className="lightbox__info">
          <div className="lightbox__title">{item.title || "Untitled image"}</div>
          <div className="lightbox__meta">
            {props.index + 1} of {props.items.length}
            {item.meta ? ` · ${item.meta}` : ""}
            {usingFallback ? " · the site wouldn't load the original here, so this is the search engine's preview" : ""}
          </div>
        </div>
        <div className="lightbox__actions">
          {props.actions?.(item)}
          {item.pageUrl && (
            <a className="button-link" href={item.pageUrl} target="_blank" rel="noreferrer">
              Open source page ↗
            </a>
          )}
          <button className="secondary" onClick={props.onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
