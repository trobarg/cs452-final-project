// Page-wide keyboard shortcuts (arrow keys in the entry list, R to mark
// reviewed) must not fire while typing, while a dialog is open, or when a
// focused control uses the key itself.

/** Whether a page-wide shortcut should ignore this key press. */
export function shortcutBlocked(e: KeyboardEvent): boolean {
  if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return true;
  // A dialog or the image preview has its own keys.
  if (document.querySelector('[aria-modal="true"], [role="menu"]')) return true;
  const target = e.target as HTMLElement | null;
  if (!target) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === "TEXTAREA") return true;
  // A menu keeps its arrow keys, unless it was last used with the mouse (see below).
  if (tag === "SELECT") return !target.hasAttribute("data-pointer-focus");
  if (tag === "INPUT" && (target as HTMLInputElement).type !== "checkbox") return true;
  // The pane divider moves with the arrow keys.
  return target.getAttribute("role") === "separator";
}

/**
 * A menu (a <select>) used with the mouse shouldn't stay outlined afterward, or
 * hold on to the arrow keys the entry list and tabs use:
 * - a mouse press marks it with data-pointer-focus, which hides its outline
 *   (styles.css) and lets the page's arrow-key shortcuts through;
 * - choosing a new option with the mouse lets go of focus altogether. (Choosing
 *   the option it already had fires no event, which is why the mark is needed.)
 * Opening it from the keyboard (Space, Enter) or leaving it clears the mark,
 * so keyboard use keeps the outline and the menu's own keys.
 */
export function releaseMenusAfterMouseUse(): void {
  const MARK = "data-pointer-focus";
  document.addEventListener("pointerdown", (e) => {
    if (e.target instanceof HTMLSelectElement) e.target.setAttribute(MARK, "");
  });
  document.addEventListener("change", (e) => {
    if (e.target instanceof HTMLSelectElement && e.target.hasAttribute(MARK)) e.target.blur();
  });
  document.addEventListener("keydown", (e) => {
    if (e.target instanceof HTMLSelectElement && (e.key === " " || e.key === "Enter")) e.target.removeAttribute(MARK);
  });
  document.addEventListener("focusout", (e) => {
    if (e.target instanceof HTMLSelectElement) e.target.removeAttribute(MARK);
  });
}
