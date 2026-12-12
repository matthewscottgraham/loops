// An in-app question with buttons, for iPhone and iPad. Their native alerts
// leave the web view deaf to the next tap or two once they close (the first
// touch after an alert never reaches the page), so questions are asked here.
// Resolves to the chosen button's value, or `cancel` on Escape or a tap
// outside.

export interface Choice<T> {
  label: string;
  value: T;
  /** The default (Return) button, drawn as primary. */
  primary?: boolean;
  /** Loses work: drawn in red. */
  danger?: boolean;
}

let seq = 0;

export function askChoice<T>(title: string, message: string, choices: Choice<T>[], cancel: T): Promise<T> {
  return new Promise((resolve) => {
    const id = `choice-${++seq}`;
    const overlay = document.createElement("div");
    overlay.className = "overlay";
    const box = document.createElement("div");
    box.className = "choice-dialog";
    box.setAttribute("role", "alertdialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-labelledby", `${id}-title`);
    box.setAttribute("aria-describedby", `${id}-message`);
    const h = document.createElement("h2");
    h.id = `${id}-title`;
    h.textContent = title;
    const p = document.createElement("p");
    p.id = `${id}-message`;
    p.textContent = message;
    const row = document.createElement("div");
    row.className = "name-dialog-buttons";
    box.append(h, p, row);
    overlay.append(box);

    const done = (value: T) => {
      overlay.remove();
      resolve(value);
    };
    let first: HTMLButtonElement | null = null;
    for (const c of choices) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = c.label;
      if (c.primary) b.className = "primary";
      else if (c.danger) b.className = "danger";
      b.addEventListener("click", () => done(c.value));
      row.append(b);
      if (c.primary || !first) first = b;
    }
    overlay.addEventListener("keydown", (e) => {
      e.stopPropagation(); // keep editor shortcuts out
      if (e.key === "Escape") done(cancel);
    });
    overlay.addEventListener("pointerdown", (e) => {
      if (e.target === overlay) done(cancel);
    });

    document.body.appendChild(overlay);
    first?.focus();
  });
}
