// Instrument and kit lists: from the loaded SoundFont, else General MIDI names.

import { useMemo } from "react";
import type { PresetInfo } from "../engine/types";
import { GM_DRUM_KITS, GM_FAMILIES, GM_PROGRAMS } from "../model/gm";
import type { Track } from "../model/types";
import { useTransport } from "../state/transport";
import { t } from "../i18n";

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
  return track.isDrum ? t("Kit {n}", { n: track.program + 1 }) : (GM_PROGRAMS[track.program] ?? t("Program {n}", { n: track.program + 1 }));
}

export interface InstrumentGroup {
  name: string;
  items: PresetInfo[];
}

/** Melodic instruments grouped by GM family, or the kits as one group. */
export function instrumentGroups(isDrum: boolean, lists: ReturnType<typeof useInstrumentLists>): InstrumentGroup[] {
  if (isDrum) return [{ name: t("Drum kits"), items: lists.kits }];
  return GM_FAMILIES.map((name, f) => ({ name: t(name), items: lists.melodic.filter((p) => Math.floor(p.program / 8) === f) })).filter((g) => g.items.length);
}
