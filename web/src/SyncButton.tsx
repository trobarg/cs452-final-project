import { useEffect, useRef, useState } from "react";
import { ChevronDownIcon, SyncIcon } from "./icons.tsx";
import { plural } from "./docStatus.ts";

/**
 * Sync now, for the hot docs. While some doc is cold, it becomes a split
 * button whose menu can also sync every doc once, cold ones included (they stay cold).
 */
export function SyncButton(props: {
  syncing: boolean;
  /** Auto-synced docs. */
  hot: number;
  /** Docs with auto-sync paused. */
  cold: number;
  onSync: (includeCold: boolean) => void;
}) {
  const { syncing, hot, cold, onSync } = props;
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

  const run = (includeCold: boolean) => {
    setOpen(false);
    onSync(includeCold);
  };

  // With every doc cold, the only thing to sync is all of them.
  const allCold = hot === 0 && cold > 0;
  const main = (
    <button
      className="secondary with-icon"
      disabled={syncing || hot + cold === 0}
      title={
        hot + cold === 0
          ? "No docs yet. Add one in Docs."
          : allCold
            ? "Every doc is cold. This syncs them once, and they stay cold."
            : "Check the hot docs for edits now"
      }
      onClick={() => run(allCold)}
    >
      <SyncIcon spinning={syncing} /> {syncing ? "Syncing…" : "Sync now"}
    </button>
  );
  if (cold === 0 || allCold) return main;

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
            <span className="menu__label">Sync hot docs</span>
            <span className="menu__hint">
              {plural(hot, "doc")}, skipping the {cold} cold
            </span>
          </button>
          <button role="menuitem" className="menu__item" onClick={() => run(true)}>
            <span className="menu__label">Sync all docs, including cold</span>
            <span className="menu__hint">Brings all {plural(hot + cold, "doc")} up to date once; cold docs stay cold</span>
          </button>
        </div>
      )}
    </span>
  );
}
