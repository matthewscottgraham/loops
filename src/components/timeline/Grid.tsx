// Bar and beat lines behind every lane.

import { memo } from "react";
import { beatTicks, type barLines } from "../../model/time";

export const Grid = memo(function Grid({ bars, k, ppq }: { bars: ReturnType<typeof barLines>; k: number; ppq: number }) {
  return (
    <div className="grid" style={{ left: "var(--header-w)" }}>
      {bars.map((b, i) => {
        const next = bars[i + 1];
        const bt = beatTicks(ppq, b.meter.den);
        const showBeats = bt * k >= 10 && next;
        return (
          <div key={b.bar}>
            <div className="bar-line" style={{ left: b.tick * k }} />
            {showBeats &&
              [...Array(b.meter.num - 1).keys()].map((j) => (
                <div key={j} className="beat-line" style={{ left: (b.tick + (j + 1) * bt) * k }} />
              ))}
          </div>
        );
      })}
    </div>
  );
});
