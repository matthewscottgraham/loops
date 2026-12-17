//! The C interface: `include/loops.h` is generated from this file (see
//! `tests/header.rs`). It only converts and checks; [`Runtime`] does the work.
//!
//! Numbers, not Rust enums or bools, cross the boundary: a wrong value from
//! the game is then refused instead of undefined.

use std::ffi::{CStr, c_char};

use loops_engine::bank::BankError;
use loops_engine::model::JumpWhen;

use crate::runtime::{Event, LoadError, Runtime};

/// Plays one bank at a time. Any thread may call any function, except that
/// `loops_destroy` must come last.
pub struct LoopsRuntime(Runtime);

/// How loading went.
pub type LoopsResult = i32;
pub const LOOPS_OK: LoopsResult = 0;
/// A null pointer.
pub const LOOPS_BAD_ARGUMENT: LoopsResult = 1;
/// Not a bank or SoundFont, or a damaged one.
pub const LOOPS_DAMAGED: LoopsResult = 2;
/// The bank was made by a newer version of Loops.
pub const LOOPS_NEWER: LoopsResult = 3;

/// When a change of music happens.
pub type LoopsWhen = i32;
pub const LOOPS_NOW: LoopsWhen = 0;
pub const LOOPS_BEAT: LoopsWhen = 1;
pub const LOOPS_BAR: LoopsWhen = 2;
pub const LOOPS_SECTION_END: LoopsWhen = 3;

/// What happened, and which of the event's fields say more.
pub type LoopsEventKind = i32;
/// `song`
pub const LOOPS_SONG_STARTED: LoopsEventKind = 0;
/// `song`: it finished, faded out, was stopped, or made way for another.
pub const LOOPS_SONG_ENDED: LoopsEventKind = 1;
/// `song`, `section`: also each time a section loops.
pub const LOOPS_SECTION_STARTED: LoopsEventKind = 2;
/// `song`, `bar`, `beat`: both count from 1, so beat 1 starts a bar.
pub const LOOPS_BEAT_PASSED: LoopsEventKind = 3;
/// `signal`: the music has taken it in. What it does may come later, on a bar line say.
pub const LOOPS_SIGNAL_HANDLED: LoopsEventKind = 4;

/// Something that happened in the music. Fields its kind doesn't use are -1.
#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LoopsEvent {
    pub kind: LoopsEventKind,
    pub song: i32,
    pub section: i32,
    pub bar: i32,
    pub beat: i32,
    pub signal: i32,
}

impl From<Event> for LoopsEvent {
    fn from(event: Event) -> LoopsEvent {
        let none = LoopsEvent { kind: 0, song: -1, section: -1, bar: -1, beat: -1, signal: -1 };
        match event {
            Event::SongStarted { song } => LoopsEvent { kind: LOOPS_SONG_STARTED, song: song as i32, ..none },
            Event::SongEnded { song } => LoopsEvent { kind: LOOPS_SONG_ENDED, song: song as i32, ..none },
            Event::SectionStarted { song, section } => LoopsEvent { kind: LOOPS_SECTION_STARTED, song: song as i32, section: section as i32, ..none },
            Event::Beat { song, bar, beat } => LoopsEvent { kind: LOOPS_BEAT_PASSED, song: song as i32, bar: bar as i32, beat: beat as i32, ..none },
            Event::SignalHandled { signal } => LoopsEvent { kind: LOOPS_SIGNAL_HANDLED, signal: signal as i32, ..none },
        }
    }
}

fn result(loaded: Result<(), LoadError>) -> LoopsResult {
    match loaded {
        Ok(()) => LOOPS_OK,
        Err(LoadError::Bank(BankError::Newer(_))) => LOOPS_NEWER,
        Err(_) => LOOPS_DAMAGED,
    }
}

/// # Safety
/// `runtime` is null or from `loops_create` and not destroyed.
unsafe fn runtime<'a>(runtime: *const LoopsRuntime) -> Option<&'a Runtime> {
    // SAFETY: as this function asks.
    unsafe { runtime.as_ref() }.map(|r| &r.0)
}

/// # Safety
/// `bytes` is null or points to `len` bytes.
unsafe fn bytes<'a>(bytes: *const u8, len: usize) -> Option<&'a [u8]> {
    // SAFETY: as this function asks; no object is larger than isize::MAX.
    (!bytes.is_null() && len <= isize::MAX as usize).then(|| unsafe { std::slice::from_raw_parts(bytes, len) })
}

/// The id `find` gives for a name; -1 if there's none, or the name isn't UTF-8.
///
/// # Safety
/// `name` is null or a string ending in a zero.
unsafe fn id(name: *const c_char, find: impl FnOnce(&str) -> Option<usize>) -> i32 {
    if name.is_null() {
        return -1;
    }
    // SAFETY: as this function asks.
    let name = unsafe { CStr::from_ptr(name) };
    name.to_str().ok().and_then(find).map_or(-1, |i| i as i32)
}

/// Make a runtime for audio at `sample_rate` (16000 to 192000). Null if it can't play at that rate.
#[unsafe(no_mangle)]
pub extern "C" fn loops_create(sample_rate: u32) -> *mut LoopsRuntime {
    Runtime::new(sample_rate).map_or(std::ptr::null_mut(), |r| Box::into_raw(Box::new(LoopsRuntime(r))))
}

/// Free a runtime. Make sure the audio thread has stopped calling `loops_render` first.
///
/// # Safety
/// `runtime` is null or from `loops_create`, and nothing uses it any more.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn loops_destroy(runtime: *mut LoopsRuntime) {
    if !runtime.is_null() {
        // SAFETY: it came from Box::into_raw, and the caller gives it up.
        drop(unsafe { Box::from_raw(runtime) });
    }
}

/// Load a `.loopsbank` file in place of any other. Nothing plays until asked.
/// The bytes aren't needed afterwards. It can take a tenth of a second or
/// so: use a thread of its own if that matters. If it fails, the bank before stays.
///
/// # Safety
/// `runtime` is null or live; `data` is null or points to `len` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn loops_load_bank(runtime: *const LoopsRuntime, data: *const u8, len: usize) -> LoopsResult {
    // SAFETY: as this function asks.
    let (Some(runtime), Some(bytes)) = (unsafe { self::runtime(runtime) }, unsafe { bytes(data, len) }) else { return LOOPS_BAD_ARGUMENT };
    result(runtime.load_bank(bytes))
}

/// Load an SF2 file for banks exported without sounds. They are silent until then.
///
/// # Safety
/// `runtime` is null or live; `data` is null or points to `len` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn loops_load_soundfont(runtime: *const LoopsRuntime, data: *const u8, len: usize) -> LoopsResult {
    // SAFETY: as this function asks.
    let (Some(runtime), Some(bytes)) = (unsafe { self::runtime(runtime) }, unsafe { bytes(data, len) }) else { return LOOPS_BAD_ARGUMENT };
    result(runtime.load_soundfont(bytes))
}

/// The id of a signal in the bank loaded, or -1. Names are UTF-8. Look ids
/// up once, after loading: another bank has others.
///
/// # Safety
/// `runtime` is null or live; `name` is null or a string ending in a zero.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn loops_signal_id(runtime: *const LoopsRuntime, name: *const c_char) -> i32 {
    // SAFETY: as this function asks.
    unsafe { self::runtime(runtime) }.map_or(-1, |r| unsafe { id(name, |n| r.signal_id(n)) })
}

/// The id of a parameter, or -1.
///
/// # Safety
/// `runtime` is null or live; `name` is null or a string ending in a zero.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn loops_parameter_id(runtime: *const LoopsRuntime, name: *const c_char) -> i32 {
    // SAFETY: as this function asks.
    unsafe { self::runtime(runtime) }.map_or(-1, |r| unsafe { id(name, |n| r.parameter_id(n)) })
}

/// The id of a song, or -1.
///
/// # Safety
/// `runtime` is null or live; `name` is null or a string ending in a zero.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn loops_song_id(runtime: *const LoopsRuntime, name: *const c_char) -> i32 {
    // SAFETY: as this function asks.
    unsafe { self::runtime(runtime) }.map_or(-1, |r| unsafe { id(name, |n| r.song_id(n)) })
}

/// The id of a section of a song, to compare with events, or -1. If names repeat, it's the first.
///
/// # Safety
/// `runtime` is null or live; `name` is null or a string ending in a zero.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn loops_section_id(runtime: *const LoopsRuntime, song: i32, name: *const c_char) -> i32 {
    // SAFETY: as this function asks.
    let (Some(runtime), Ok(song)) = (unsafe { self::runtime(runtime) }, usize::try_from(song)) else { return -1 };
    // SAFETY: as this function asks.
    unsafe { id(name, |n| runtime.section_id(song, n)) }
}

/// Fire a signal. An unknown id does nothing, here and below.
///
/// # Safety
/// `runtime` is null or live.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn loops_signal(runtime: *const LoopsRuntime, signal: i32) {
    // SAFETY: as this function asks.
    if let (Some(runtime), Ok(signal)) = (unsafe { self::runtime(runtime) }, usize::try_from(signal)) {
        runtime.signal(signal);
    }
}

/// Set a parameter, 0 to 1. It glides there, so setting it every frame is fine.
///
/// # Safety
/// `runtime` is null or live.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn loops_set_parameter(runtime: *const LoopsRuntime, parameter: i32, value: f32) {
    // SAFETY: as this function asks.
    if let (Some(runtime), Ok(parameter)) = (unsafe { self::runtime(runtime) }, usize::try_from(parameter)) {
        runtime.set_parameter(parameter, value);
    }
}

/// Play a song from its start, crossing over from the music playing in
/// `fade_seconds` (0: a cut). With nothing playing it starts at once.
///
/// # Safety
/// `runtime` is null or live.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn loops_play_song(runtime: *const LoopsRuntime, song: i32, when: LoopsWhen, fade_seconds: f32) {
    let when = match when {
        LOOPS_NOW => JumpWhen::Now,
        LOOPS_BEAT => JumpWhen::Beat,
        LOOPS_BAR => JumpWhen::Bar,
        LOOPS_SECTION_END => JumpWhen::SectionEnd,
        _ => return,
    };
    // SAFETY: as this function asks.
    if let (Some(runtime), Ok(song)) = (unsafe { self::runtime(runtime) }, usize::try_from(song)) {
        runtime.play_song(song, when, fade_seconds);
    }
}

/// Fade the music out over `fade_seconds` (0: stop now).
///
/// # Safety
/// `runtime` is null or live.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn loops_stop(runtime: *const LoopsRuntime, fade_seconds: f32) {
    // SAFETY: as this function asks.
    if let Some(runtime) = unsafe { self::runtime(runtime) } {
        runtime.stop(fade_seconds);
    }
}

/// Hold the music where it is, silent (1), or let it carry on (0).
///
/// # Safety
/// `runtime` is null or live.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn loops_set_paused(runtime: *const LoopsRuntime, paused: i32) {
    // SAFETY: as this function asks.
    if let Some(runtime) = unsafe { self::runtime(runtime) } {
        runtime.set_paused(paused != 0);
    }
}

/// For the audio thread: ADD the next `frames` frames of music to `out`,
/// which holds `frames * channels` interleaved samples. Clear it first if
/// nothing else is in it. One channel gets both sides mixed; past two, only
/// the first two are used. It never waits or allocates.
///
/// # Safety
/// `runtime` is null or live; `out` is null or points to `frames * channels`
/// floats that nothing else uses meanwhile.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn loops_render(runtime: *const LoopsRuntime, out: *mut f32, frames: u32, channels: u32) {
    // SAFETY: as this function asks.
    let Some(runtime) = (unsafe { self::runtime(runtime) }) else { return };
    let (frames, channels) = (frames as usize, channels as usize);
    let Some(len) = frames.checked_mul(channels).filter(|&n| n > 0 && n <= isize::MAX as usize / size_of::<f32>()) else { return };
    if out.is_null() || !out.is_aligned() {
        return;
    }
    // SAFETY: not null, aligned, and as long as this function asks.
    let out = unsafe { std::slice::from_raw_parts_mut(out, len) };
    runtime.render(frames, |i, l, r| match &mut out[i * channels..(i + 1) * channels] {
        [mono] => *mono += (l + r) * 0.5,
        [left, right, ..] => {
            *left += l;
            *right += r;
        }
        [] => {}
    });
}

/// Copy up to `max` events out, oldest first, and forget them. Returns how
/// many. Call it every frame or so: after a minute or two the oldest are lost.
///
/// # Safety
/// `runtime` is null or live; `out` is null or has room for `max` events.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn loops_poll_events(runtime: *const LoopsRuntime, out: *mut LoopsEvent, max: u32) -> u32 {
    // SAFETY: as this function asks.
    let Some(runtime) = (unsafe { self::runtime(runtime) }) else { return 0 };
    if out.is_null() {
        return 0;
    }
    let mut count = 0;
    while count < max
        && let Some(event) = runtime.poll_event()
    {
        // SAFETY: count < max, so it's inside the caller's array.
        unsafe { out.add(count as usize).write(event.into()) };
        count += 1;
    }
    count
}
