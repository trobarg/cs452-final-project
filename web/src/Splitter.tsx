import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";

const STORAGE_KEY = "campaign-image-finder.list-width";
const DEFAULT_WIDTH = 360;
const MIN_LIST = 220;
const MIN_DETAIL = 360;
const KEY_STEP = 24;

function loadWidth(): number {
  try {
    const saved = Number(window.localStorage.getItem(STORAGE_KEY));
    return Number.isFinite(saved) && saved >= MIN_LIST ? saved : DEFAULT_WIDTH;
  } catch {
    return DEFAULT_WIDTH;
  }
}

function saveWidth(width: number): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, String(Math.round(width)));
  } catch {
    // Not saved; the width still applies until the page is reloaded.
  }
}

/**
 * Two side-by-side panes with a draggable divider between them. Drag the
 * divider (or focus it and use the arrow keys) to resize; double-click it to
 * reset. The width is remembered in this browser.
 */
export function SplitPanes(props: { left: ReactNode; right: ReactNode }) {
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(loadWidth);
  const [dragging, setDragging] = useState(false);

  const clamp = (value: number) => {
    const total = container.current?.getBoundingClientRect().width ?? window.innerWidth;
    return Math.round(Math.min(Math.max(value, MIN_LIST), Math.max(MIN_LIST, total - MIN_DETAIL)));
  };

  const update = (value: number, save: boolean) => {
    const next = clamp(value);
    setWidth(next);
    if (save) saveWidth(next);
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging || !container.current) return;
    update(e.clientX - container.current.getBoundingClientRect().left, false);
  };

  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    e.currentTarget.releasePointerCapture(e.pointerId);
    setDragging(false);
    saveWidth(width);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft") update(width - KEY_STEP, true);
    else if (e.key === "ArrowRight") update(width + KEY_STEP, true);
    else if (e.key === "Home") update(MIN_LIST, true);
    else if (e.key === "End") update(Number.POSITIVE_INFINITY, true);
    else return;
    e.preventDefault();
  };

  return (
    <main
      ref={container}
      className={`workspace${dragging ? " workspace--dragging" : ""}`}
      style={{ "--list-width": `${width}px` } as CSSProperties}
    >
      {props.left}
      <div
        className="splitter"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the list"
        aria-valuenow={width}
        aria-valuemin={MIN_LIST}
        tabIndex={0}
        title="Drag to resize. Double-click to reset."
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={() => update(DEFAULT_WIDTH, true)}
        onKeyDown={onKeyDown}
      />
      {props.right}
    </main>
  );
}
