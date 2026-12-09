import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";

/**
 * How long to wait before removing a closing dialog: the stylesheet's
 * --backdrop-out, so the timings are only ever set in one place (styles.css).
 */
function closeDelayMs(): number {
  const value = getComputedStyle(document.documentElement).getPropertyValue("--backdrop-out").trim();
  const amount = Number.parseFloat(value);
  if (!Number.isFinite(amount)) return 200;
  return value.endsWith("ms") ? amount : amount * 1000;
}

const CloseContext = createContext<() => void>(() => {});

/** Inside a Modal: closes it with its animation (use for Close and Cancel buttons). */
export function useModalClose(): () => void {
  return useContext(CloseContext);
}

/**
 * A dialog over the page. It rises slightly into place when it opens, and
 * sinks and fades when it's closed by its Close button, by clicking outside
 * it, or with Escape. With reduced motion turned on, it just appears and
 * disappears.
 */
export function Modal(props: { label: string; onClose: () => void; children: ReactNode }) {
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);

  const close = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      props.onClose();
      return;
    }
    setClosing(true);
    window.setTimeout(props.onClose, closeDelayMs());
  }, [props.onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);

  return (
    <CloseContext.Provider value={close}>
      <div className={`modal-backdrop${closing ? " is-closing" : ""}`} onClick={(e) => e.target === e.currentTarget && close()}>
        <div className="modal" role="dialog" aria-modal="true" aria-label={props.label}>
          {props.children}
        </div>
      </div>
    </CloseContext.Provider>
  );
}

/** The standard dialog header: a title and a Close button. */
export function ModalHeader(props: { title: ReactNode }) {
  const close = useModalClose();
  return (
    <header className="modal__header">
      <h2>{props.title}</h2>
      <button className="secondary" onClick={close}>
        Close
      </button>
    </header>
  );
}
