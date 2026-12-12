import { useEffect, useMemo, useRef } from "react";
import type { PresetInfo } from "../engine/types";
import { GM_DRUM_KITS, GM_FAMILIES, GM_PROGRAMS } from "../model/gm";
import type { Track } from "../model/types";
import { useTransport } from "../state/transport";

/** Melodic instruments (bank 0) and drum kits (bank 128), from the SoundFont when loaded. */
export function useInstrumentLists() {
  const presets = useTransport((s) => s.presets);
  return useMemo(() => {
    const melodic: PresetInfo[] = presets.filter((p) => p.bank === 0);
    const kits: PresetInfo[] = presets.filter((p) => p.bank === 128);
    return {
      melodic: melodic.length ? melodic : GM_PROGRAMS.map((name, program) => ({ bank: 0, program, name })),
      kits: kits.length ? kits : GM_DRUM_KITS.map((k) => ({ bank: 128, ...k })),
    };
  }, [presets]);
}

export function instrumentName(track: Pick<Track, "isDrum" | "program">, lists: ReturnType<typeof useInstrumentLists>): string {
  const list = track.isDrum ? lists.kits : lists.melodic;
  const found = list.find((p) => p.program === track.program);
  if (found) return found.name;
  return track.isDrum ? `Kit ${track.program + 1}` : (GM_PROGRAMS[track.program] ?? `Program ${track.program + 1}`);
}

interface Props {
  /** The track being changed; for a new track, its kind and program −1 (nothing current). */
  track: Pick<Track, "isDrum" | "program">;
  onPick: (program: number) => void;
  onClose: () => void;
  /** Heading above the list. */
  title?: string;
}

/** The instrument list, grouped by GM family (or a kit list for drum tracks). Opens scrolled to the current one, which has focus. */
export function InstrumentPicker({ track, onPick, onClose, title }: Props) {
  const lists = useInstrumentLists();
  const listRef = useRef<HTMLDivElement>(null);

  const groups = useMemo(() => {
    if (track.isDrum) return [{ name: "Drum kits", items: lists.kits }];
    return GM_FAMILIES.map((name, f) => ({ name, items: lists.melodic.filter((p) => Math.floor(p.program / 8) === f) })).filter((g) => g.items.length);
  }, [lists, track.isDrum]);

  useEffect(() => {
    const list = listRef.current;
    const current = list?.querySelector<HTMLElement>(".current");
    current?.scrollIntoView({ block: "center" });
    // Keyboard users start on the current choice (Tab moves through the list, Escape closes).
    (current ?? list?.querySelector<HTMLElement>(".picker-item"))?.focus({ preventScroll: true });
  }, []);

  return (
    <div className="instrument-picker">
      {title && <div className="picker-title">{title}</div>}
      <div className="picker-list" ref={listRef}>
        {groups.map((g) => (
          <div key={g.name}>
            <div className="picker-group">{g.name}</div>
            {g.items.map((p) => (
              <button
                key={p.program}
                className={`picker-item ${p.program === track.program ? "current" : ""}`}
                onClick={() => {
                  onPick(p.program);
                  onClose();
                }}
              >
                <span className="num">{p.program + 1}</span>
                {p.name}
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
