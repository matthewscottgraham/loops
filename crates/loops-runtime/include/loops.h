/* Plays Loops banks (.loopsbank) in games. MIT licence: see LICENSE.
 * Made from src/ffi.rs; don't edit. */

#ifndef LOOPS_H
#define LOOPS_H

#include <stddef.h>
#include <stdint.h>

// Plays one bank at a time. Any thread may call any function, except that
// `loops_destroy` must come last.
typedef struct LoopsRuntime LoopsRuntime;

// How loading went.
typedef int32_t LoopsResult;

// When a change of music happens.
typedef int32_t LoopsWhen;

// What happened, and which of the event's fields say more.
typedef int32_t LoopsEventKind;

// Something that happened in the music. Fields its kind doesn't use are -1.
typedef struct LoopsEvent {
  LoopsEventKind kind;
  int32_t song;
  int32_t section;
  int32_t bar;
  int32_t beat;
  int32_t signal;
} LoopsEvent;

#define LOOPS_OK 0

// A null pointer.
#define LOOPS_BAD_ARGUMENT 1

// Not a bank or SoundFont, or a damaged one.
#define LOOPS_DAMAGED 2

// The bank was made by a newer version of Loops.
#define LOOPS_NEWER 3

#define LOOPS_NOW 0

#define LOOPS_BEAT 1

#define LOOPS_BAR 2

#define LOOPS_SECTION_END 3

// `song`
#define LOOPS_SONG_STARTED 0

// `song`: it finished, faded out, was stopped, or made way for another.
#define LOOPS_SONG_ENDED 1

// `song`, `section`: also each time a section loops.
#define LOOPS_SECTION_STARTED 2

// `song`, `bar`, `beat`: both count from 1, so beat 1 starts a bar.
#define LOOPS_BEAT_PASSED 3

// `signal`: the music has taken it in. What it does may come later, on a bar line say.
#define LOOPS_SIGNAL_HANDLED 4

#ifdef __cplusplus
extern "C" {
#endif // __cplusplus

// Make a runtime for audio at `sample_rate` (16000 to 192000). Null if it can't play at that rate.
struct LoopsRuntime *loops_create(uint32_t sample_rate);

// Free a runtime. Make sure the audio thread has stopped calling `loops_render` first.
void loops_destroy(struct LoopsRuntime *runtime);

// Load a `.loopsbank` file in place of any other. Nothing plays until asked.
// The bytes aren't needed afterwards. It can take a tenth of a second or
// so: use a thread of its own if that matters. If it fails, the bank before stays.
LoopsResult loops_load_bank(const struct LoopsRuntime *runtime, const uint8_t *data, size_t len);

// Load an SF2 file for banks exported without sounds. They are silent until then.
LoopsResult loops_load_soundfont(const struct LoopsRuntime *runtime,
                                 const uint8_t *data,
                                 size_t len);

// The id of a signal in the bank loaded, or -1. Names are UTF-8. Look ids
// up once, after loading: another bank has others.
int32_t loops_signal_id(const struct LoopsRuntime *runtime, const char *name);

// The id of a parameter, or -1.
int32_t loops_parameter_id(const struct LoopsRuntime *runtime, const char *name);

// The id of a song, or -1.
int32_t loops_song_id(const struct LoopsRuntime *runtime, const char *name);

// The id of a section of a song, to compare with events, or -1. If names repeat, it's the first.
int32_t loops_section_id(const struct LoopsRuntime *runtime, int32_t song, const char *name);

// Fire a signal. An unknown id does nothing, here and below.
void loops_signal(const struct LoopsRuntime *runtime, int32_t signal);

// Set a parameter, 0 to 1. It glides there, so setting it every frame is fine.
void loops_set_parameter(const struct LoopsRuntime *runtime, int32_t parameter, float value);

// Play a song from its start, crossing over from the music playing in
// `fade_seconds` (0: a cut). With nothing playing it starts at once.
void loops_play_song(const struct LoopsRuntime *runtime,
                     int32_t song,
                     LoopsWhen when,
                     float fade_seconds);

// Fade the music out over `fade_seconds` (0: stop now).
void loops_stop(const struct LoopsRuntime *runtime, float fade_seconds);

// Hold the music where it is, silent (1), or let it carry on (0).
void loops_set_paused(const struct LoopsRuntime *runtime, int32_t paused);

// For the audio thread: ADD the next `frames` frames of music to `out`,
// which holds `frames * channels` interleaved samples. Clear it first if
// nothing else is in it. One channel gets both sides mixed; past two, only
// the first two are used. It never waits or allocates.
void loops_render(const struct LoopsRuntime *runtime,
                  float *out,
                  uint32_t frames,
                  uint32_t channels);

// Copy up to `max` events out, oldest first, and forget them. Returns how
// many. Call it every frame or so: after a minute or two the oldest are lost.
uint32_t loops_poll_events(const struct LoopsRuntime *runtime,
                           struct LoopsEvent *out,
                           uint32_t max);

#ifdef __cplusplus
}  // extern "C"
#endif  // __cplusplus

#endif  /* LOOPS_H */
