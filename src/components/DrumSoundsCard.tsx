// The step grid's "Sounds" card: choose which drum sounds get a row, one by
// one or from a preset kit. The choice is the song's: every drum loop shows
// it. A sound the open loop plays can't be turned off (its steps would vanish
// from view); clear its steps first.

import { DRUM_GROUPS, DRUM_PRESETS, drumName, matchingPreset, setDrumSounds, songDrumSounds } from "../model/drumKit";
import { useProject } from "../state/project";
import { t } from "../i18n";

interface Props {
  /** The song's chosen sounds (absent: the rock kit). */
  sounds: readonly number[] | undefined;
  /** Sounds the open loop plays: always shown, so locked on. */
  used: ReadonlySet<number>;
  /** Play a sound (when one is turned on). */
  onHear: (pitch: number) => void;
}

export function DrumSoundsCard({ sounds, used, onHear }: Props) {
  const chosen = [...songDrumSounds(sounds)];
  const on = new Set(chosen);
  const preset = matchingPreset(chosen);
  const choose = (label: string, next: number[]) => useProject.getState().edit(label, (d) => setDrumSounds(d, next));

  const toggle = (pitch: number) => {
    if (on.has(pitch)) {
      choose(t("Hide {sound}", { sound: drumName(pitch) }), chosen.filter((p) => p !== pitch));
    } else {
      choose(t("Show {sound}", { sound: drumName(pitch) }), [...chosen, pitch]);
      onHear(pitch);
    }
  };

  return (
    <div className="roll-card drum-sounds-card" role="dialog" aria-label={t("Drum sounds")}>
      <div className="roll-card-title">{t("Drum sounds")}</div>
      <p className="roll-card-note">{t("For every drum loop in the song.")}</p>
      <div className="drum-presets" role="group" aria-label={t("Preset kits")}>
        {DRUM_PRESETS.map((p) => (
          <button
            key={p.id}
            className={`small ${preset?.id === p.id ? "on" : ""}`}
            aria-pressed={preset?.id === p.id}
            onClick={() => choose(t("{kit} kit", { kit: t(p.name) }), p.pitches)}
            title={t("Show the {kit} kit's sounds: {sounds}", { kit: t(p.name), sounds: p.pitches.map(drumName).join(", ") })}
          >
            {t(p.name)}
          </button>
        ))}
      </div>
      <div className="drum-sound-groups">
        {DRUM_GROUPS.map((g) => (
          <fieldset key={g.name} className="drum-sound-group">
            <legend>{t(g.name)}</legend>
            {g.pitches.map((pitch) => {
              const locked = used.has(pitch);
              return (
                <label key={pitch} className={locked ? "locked" : ""} title={locked ? t("{sound} plays in this loop: clear its steps to hide it", { sound: drumName(pitch) }) : `MIDI ${pitch}`}>
                  <input type="checkbox" checked={on.has(pitch) || locked} disabled={locked} onChange={() => toggle(pitch)} />
                  {drumName(pitch)}
                </label>
              );
            })}
          </fieldset>
        ))}
      </div>
      {used.size > 0 && <p className="roll-card-note">{t("Sounds this loop plays stay shown.")}</p>}
    </div>
  );
}
