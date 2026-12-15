/** A place in the drum step grid. */
export interface StepCell {
  row: number;
  step: number;
}

/**
 * The cells on a straight line from `a` to `b`, both included: a quick drag
 * reports only a few points, and every step between them counts as passed over.
 */
export function cellsBetween(a: StepCell, b: StepCell): StepCell[] {
  const n = Math.max(Math.abs(b.row - a.row), Math.abs(b.step - a.step));
  if (n === 0) return [a];
  return Array.from({ length: n + 1 }, (_, i) => ({
    row: Math.round(a.row + ((b.row - a.row) * i) / n),
    step: Math.round(a.step + ((b.step - a.step) * i) / n),
  }));
}
