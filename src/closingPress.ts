// A press outside an open popover closes it and does nothing else: the editor
// under it doesn't add a note, flip a step or start a drag. Buttons and
// fields still take the press, so one click moves from a menu to a control.

const CONTROLS = "button, input, select, textarea, a, label, [role='button']";
/** As long as a double-click can take. */
const DOUBLE_MS = 500;

const stop = (e: Event) => {
  e.stopPropagation();
  e.preventDefault();
};

/** Called from a window capture listener with the press that closed a popover. */
export function swallowClosingPress(e: PointerEvent) {
  if (e.target instanceof Element && e.target.closest(CONTROLS)) return;
  e.stopPropagation();

  // What the browser sends later for the same press. The next press is its own,
  // but together they'd make a double-click.
  const single = ["click", "contextmenu"];
  const dropSingle = () => {
    for (const t of single) window.removeEventListener(t, stop, true);
    window.removeEventListener("pointerdown", dropSingle, true);
  };
  const ended = () => {
    window.removeEventListener("pointerup", ended, true);
    window.removeEventListener("pointercancel", ended, true);
    setTimeout(dropSingle);
    setTimeout(() => window.removeEventListener("dblclick", stop, true), DOUBLE_MS);
  };
  for (const t of single) window.addEventListener(t, stop, true);
  window.addEventListener("dblclick", stop, true);
  window.addEventListener("pointerdown", dropSingle, true);
  window.addEventListener("pointerup", ended, true);
  window.addEventListener("pointercancel", ended, true);
}
