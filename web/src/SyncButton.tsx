import { useEffect, useRef, useState } from "react";
import { ChevronDownIcon, SyncIcon } from "./icons.tsx";
import { plural } from "./docStatus.ts";

/**
 * Sync now, for the active docs. While some doc is paused, it becomes a split
 * button whose menu can also sync every doc once, paused ones included (they stay paused).
 */
export function SyncButton(props: {
  syncing: boolean;
  /** Auto-synced docs. */
  active: number;
  /** Docs with auto-sync paused. */
  paused: number;
  onSync: (includePaused: boolean) => void;
}) {
  const { syncing, active, paused, onSync } = props;
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);

  // Close the menu on a click elsewhere or on Escape.
  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const run = (includePaused: boolean) => {
    setOpen(false);
    onSync(includePaused);
  };

  // With every doc paused, the only thing to sync is all of them.
  const allPaused = active === 0 && paused > 0;
  const main = (
    <button
      className="secondary with-icon toolbar-button"
      disabled={syncing || active + paused === 0}
      title={
        active + paused === 0
          ? "No docs yet. Add one in Docs."
          : allPaused
            ? "All docs currently paused. This syncs them once, and they stay paused."
            : "Check the active docs for edits now"
      }
      onClick={() => run(allPaused)}
    >
      <SyncIcon spinning={syncing} /> {syncing ? "Syncing…" : "Sync now"}
    </button>
  );
  if (paused === 0 || allPaused) return main;

  return (
    <span className="split-button" ref={ref}>
      {main}
      <button
        className="secondary icon-button"
        aria-label="More ways to sync"
        title="More ways to sync"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={syncing}
        onClick={() => setOpen((o) => !o)}
      >
        <ChevronDownIcon />
      </button>
      {open && (
        <div className="menu" role="menu">
          <button role="menuitem" className="menu__item" onClick={() => run(false)}>
            <span className="menu__label">Sync active docs</span>
            <span className="menu__hint">
              {plural(active, "doc")}, skipping the {paused} paused
            </span>
          </button>
          <button role="menuitem" className="menu__item" onClick={() => run(true)}>
            <span className="menu__label">Sync all docs, including paused</span>
            <span className="menu__hint">Brings all {plural(active + paused, "doc")} up to date once; paused docs stay paused</span>
          </button>
        </div>
      )}
    </span>
  );
}
