import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { swallowClosingPress } from "../closingPress";

interface Props {
  /** Screen point (e.g. from a click or an element's rect) to open at. */
  at: { x: number; y: number };
  onClose: () => void;
  children: ReactNode;
  className?: string;
  /** The button that toggles this popover: presses on it are left to its own click, so a second click closes. */
  anchor?: HTMLElement | null;
}

/** Floating panel that closes on an outside press (which then does nothing else, closingPress.ts) or Escape, and stays on screen. */
export function Popover({ at, onClose, children, className = "", anchor }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState(at);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({
      x: Math.max(4, Math.min(at.x, window.innerWidth - r.width - 4)),
      y: Math.max(4, Math.min(at.y, window.innerHeight - r.height - 4)),
    });
  }, [at.x, at.y]);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (anchor?.contains(target)) return;
      if (!ref.current || ref.current.contains(target)) return;
      swallowClosingPress(e);
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    // Defer so the click that opened us doesn't close us.
    const t = setTimeout(() => window.addEventListener("pointerdown", onDown, true));
    window.addEventListener("keydown", onKey, true);
    return () => {
      clearTimeout(t);
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [onClose, anchor]);

  return createPortal(
    <div ref={ref} className={`popover ${className}`} style={{ left: pos.x, top: pos.y }} onContextMenu={(e) => e.preventDefault()}>
      {children}
    </div>,
    document.body,
  );
}

export interface MenuItem {
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  title?: string;
  danger?: boolean;
  /** Key equivalent, shown right-aligned as in a native menu. */
  shortcut?: string;
  /** For one-of-several choices: ticked when true. */
  checked?: boolean;
  /** A small button at the row's end that acts without closing the menu (the song picker's preview). */
  aside?: { label: string; icon: ReactNode; pressed: boolean; onSelect: () => void };
}

export function Menu({ items, onClose }: { items: (MenuItem | "separator")[]; onClose: () => void }) {
  return (
    <div className="menu" role="menu">
      {items.map((item, i) =>
        item === "separator" ? (
          <div key={i} className="menu-separator" />
        ) : (
          <MenuRow key={i} item={item} onClose={onClose} />
        ),
      )}
    </div>
  );
}

function MenuRow({ item, onClose }: { item: MenuItem; onClose: () => void }) {
  const button = (
    <button
      role={item.checked === undefined ? "menuitem" : "menuitemradio"}
      aria-checked={item.checked}
      className={`menu-item ${item.danger ? "danger" : ""} ${item.checked === undefined ? "" : "checkable"}`}
      disabled={item.disabled}
      title={item.title}
      onClick={() => {
        onClose();
        item.onSelect();
      }}
    >
      {item.checked !== undefined && (
        <span className="menu-check" aria-hidden="true">
          {item.checked ? "✓" : ""}
        </span>
      )}
      <span>{item.label}</span>
      {item.shortcut && <span className="shortcut">{item.shortcut}</span>}
    </button>
  );
  if (!item.aside) return button;
  const { aside } = item;
  return (
    <div className="menu-row">
      {button}
      <button className={`icon ghost menu-aside ${aside.pressed ? "on" : ""}`} aria-label={aside.label} title={aside.label} aria-pressed={aside.pressed} onClick={aside.onSelect}>
        {aside.icon}
      </button>
    </div>
  );
}
