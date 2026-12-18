// A small "name this" dialog for iOS, which has no save dialog to type a file
// name into. Resolves to the trimmed name, or null if cancelled.

import { t } from "../i18n";

export function askName(title: string, initial: string, action = t("Save")): Promise<string | null> {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "overlay";
    overlay.innerHTML = `
      <form class="name-dialog" role="dialog" aria-modal="true">
        <h2></h2>
        <input type="text" autocomplete="off" autocapitalize="words" spellcheck="false" />
        <div class="name-dialog-buttons">
          <button type="button" class="cancel"></button>
          <button type="submit" class="primary"></button>
        </div>
      </form>`;
    const form = overlay.querySelector("form")!;
    const input = overlay.querySelector("input")!;
    const ok = overlay.querySelector<HTMLButtonElement>("button.primary")!;
    overlay.querySelector("h2")!.textContent = title;
    ok.textContent = action;
    overlay.querySelector("button.cancel")!.textContent = t("Cancel");
    input.value = initial;

    const done = (value: string | null) => {
      overlay.remove();
      resolve(value);
    };
    const update = () => (ok.disabled = !input.value.trim());
    input.addEventListener("input", update);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (input.value.trim()) done(input.value.trim());
    });
    overlay.querySelector("button.cancel")!.addEventListener("click", () => done(null));
    overlay.addEventListener("keydown", (e) => {
      e.stopPropagation(); // keep editor shortcuts out while typing
      if (e.key === "Escape") done(null);
    });
    overlay.addEventListener("pointerdown", (e) => {
      if (e.target === overlay) done(null);
    });

    document.body.appendChild(overlay);
    update();
    input.focus();
    input.select();
  });
}
