import { useEffect, useRef } from "react";

interface Props {
  value: string;
  onCommit: (value: string) => void;
  onCancel: () => void;
  style?: React.CSSProperties;
  width?: number;
}

/** Small text input that commits on Enter/blur and cancels on Escape. */
export function InlineEdit({ value, onCommit, onCancel, style, width = 56 }: Props) {
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);

  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);

  const finish = (commit: boolean) => {
    if (done.current) return;
    done.current = true;
    if (commit) onCommit(ref.current?.value ?? "");
    else onCancel();
  };

  return (
    <input
      ref={ref}
      className="inline-edit"
      defaultValue={value}
      style={{ width, ...style }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") finish(true);
        if (e.key === "Escape") finish(false);
      }}
      onBlur={() => finish(true)}
      onPointerDown={(e) => e.stopPropagation()}
    />
  );
}

/** Parse "7/8" style time signatures. */
export function parseMeter(text: string): { num: number; den: number } | null {
  const m = text.trim().match(/^(\d+)\s*\/\s*(\d+)$/);
  return m ? { num: Number(m[1]), den: Number(m[2]) } : null;
}
