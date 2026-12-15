import { XIcon } from "./icons.tsx";

/**
 * A short message in the top-right corner that fades away by itself. Its
 * lifetime is the stylesheet's --toast-life (the theme block); hovering it
 * pauses the fade, and it leaves when its animation ends. Give it a new key
 * for each message so a repeat starts its time over.
 */
export function Toast(props: { message: string; onDone: () => void }) {
  return (
    <div className="toast" role="status" onAnimationEnd={props.onDone}>
      <span>{props.message}</span>
      <button className="toast__close" aria-label="Dismiss" title="Dismiss" onClick={props.onDone}>
        <XIcon />
      </button>
    </div>
  );
}
