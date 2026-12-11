// A labelled text field for a value such as the tempo or time signature: it
// shows the formatted value and commits a parsed one on Enter or blur.

import { useState, type ReactNode } from "react";

interface Props<T> {
  label: string;
  value: T;
  format: (v: T) => string;
  parse: (s: string) => T | null;
  onCommit: (v: T) => void;
  title?: string;
  /** Shown after the input, inside the label (e.g. a menu button). */
  after?: ReactNode;
}

export function NumberField<T>({ label, value, format, parse, onCommit, title, after }: Props<T>) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const v = parse(draft);
    if (v !== null) onCommit(v);
    setDraft(null);
  };
  return (
    <label className="field" title={title}>
      {label}
      <input
        type="text"
        value={draft ?? format(value)}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => e.target.select()}
        onBlur={commit}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "Escape") {
            setDraft(null);
            requestAnimationFrame(() => (e.target as HTMLInputElement).blur());
          }
        }}
      />
      {after}
    </label>
  );
}
