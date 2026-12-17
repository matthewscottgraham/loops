//! Plays a bank to a WAV file, with signals fired along the way: to hear a
//! bank, or check one, without a game. It uses the runtime a game would.

use std::path::{Path, PathBuf};
use std::process::ExitCode;

use loops_engine::bank::{self, Bank};
use loops_engine::render;
use loops_runtime::{Event, JumpWhen, Runtime};

const USAGE: &str = "\
Plays a Loops bank to a WAV file, as a game would.

  loops-render <bank.loopsbank>                      list what's in it
  loops-render <bank.loopsbank> [options] -o <file>  play it

  --song <name>[@<seconds>]               play a song (from the start of the file)
  --signal <name>[@<seconds>]             fire a signal
  --parameter <name>=<0-1>[@<seconds>]    set a parameter
  --stop <seconds>                        stop the music
  --seconds <n>                           length of the file (30)
  --rate <n>                              sample rate (44100)
  --soundfont <file.sf2>                  sounds, for a bank without any
  --events                                print what happens, and when
  -o, --output <file.wav>";

const MAX_SECONDS: f64 = 15.0 * 60.0;
/// How often events are looked for, and so how exact their printed times are.
const STEP: usize = 64;

#[derive(Debug, Clone, PartialEq)]
enum Do {
    Song(String),
    Signal(String),
    Parameter(String, f32),
    Stop,
}

#[derive(Debug, PartialEq)]
struct Options {
    bank: PathBuf,
    /// What to do, and at how many seconds.
    script: Vec<(f64, Do)>,
    seconds: f64,
    rate: u32,
    soundfont: Option<PathBuf>,
    events: bool,
    output: Option<PathBuf>,
}

/// Seconds, as "8" or "8s".
fn seconds(text: &str) -> Result<f64, String> {
    let value = text.strip_suffix('s').unwrap_or(text).parse::<f64>().ok();
    value.filter(|s| (0.0..=MAX_SECONDS).contains(s)).ok_or_else(|| format!("“{text}” isn't a time from 0 to {MAX_SECONDS} seconds."))
}

/// "name@8s" as the name and the time. Names may have an @ in them: only a time after the last one counts.
fn timed(text: &str) -> (&str, f64) {
    text.rsplit_once('@').and_then(|(name, at)| Some((name, seconds(at).ok()?))).unwrap_or((text, 0.0))
}

fn parse(args: impl IntoIterator<Item = String>) -> Result<Options, String> {
    let mut args = args.into_iter();
    let mut bank = None;
    let mut o = Options { bank: PathBuf::new(), script: Vec::new(), seconds: 30.0, rate: render::RENDER_RATE, soundfont: None, events: false, output: None };
    while let Some(arg) = args.next() {
        let mut value = || args.next().ok_or_else(|| format!("{arg} needs a value."));
        match arg.as_str() {
            "--song" => {
                let v = value()?;
                let (name, at) = timed(&v);
                o.script.push((at, Do::Song(name.into())));
            }
            "--signal" => {
                let v = value()?;
                let (name, at) = timed(&v);
                o.script.push((at, Do::Signal(name.into())));
            }
            "--parameter" => {
                let v = value()?;
                let (set, at) = timed(&v);
                let (name, to) = set.rsplit_once('=').ok_or_else(|| format!("“{v}” should look like Danger=0.5@8s."))?;
                let to = to.parse().ok().filter(|v| (0.0..=1.0).contains(v)).ok_or_else(|| format!("“{to}” isn't from 0 to 1."))?;
                o.script.push((at, Do::Parameter(name.into(), to)));
            }
            "--stop" => o.script.push((seconds(&value()?)?, Do::Stop)),
            "--seconds" => o.seconds = seconds(&value()?)?,
            "--rate" => o.rate = value()?.parse().map_err(|_| "The sample rate isn't a whole number.".to_string())?,
            "--soundfont" => o.soundfont = Some(value()?.into()),
            "--events" => o.events = true,
            "-o" | "--output" => o.output = Some(value()?.into()),
            _ if arg.starts_with('-') || bank.is_some() => return Err(format!("“{arg}” isn't an option.")),
            _ => bank = Some(PathBuf::from(arg)),
        }
    }
    o.bank = bank.ok_or("Which bank?")?;
    // Stable: things at the same time happen in the order given.
    o.script.sort_by(|a, b| a.0.total_cmp(&b.0));
    Ok(o)
}

/// What a bank holds.
fn describe(bank: &Bank) -> String {
    let mut out = String::from("Songs\n");
    for s in &bank.content.songs {
        let sections = if s.section_names.is_empty() { String::new() } else { format!(": {}", s.section_names.join(", ")) };
        out += &format!("  {}{sections}\n", s.name);
    }
    if !bank.content.parameters.is_empty() {
        out += "Parameters\n";
        bank.content.parameters.iter().for_each(|p| out += &format!("  {} ({})\n", p.name, p.default));
    }
    if !bank.content.signals.is_empty() {
        out += "Signals\n";
        bank.content.signals.iter().for_each(|s| out += &format!("  {}\n", s.name));
    }
    if bank.soundfont.is_none() {
        out += "No sounds: it needs --soundfont.\n";
    }
    out
}

/// An event, with names.
fn say(bank: &Bank, event: Event) -> String {
    let song = |i: usize| &bank.content.songs[i].name;
    match event {
        Event::SongStarted { song: s } => format!("song started: {}", song(s)),
        Event::SongEnded { song: s } => format!("song ended: {}", song(s)),
        Event::SectionStarted { song: s, section } => format!("section: {} / {}", song(s), bank.content.songs[s].section_names[section]),
        Event::Beat { song: s, bar, beat } => format!("beat: {} {bar}.{beat}", song(s)),
        Event::SignalHandled { signal } => format!("signal: {}", bank.content.signals[signal].name),
    }
}

type Call = Box<dyn Fn(&Runtime)>;

/// The call a script step makes, with its name looked up.
fn lookup(runtime: &Runtime, what: &Do) -> Result<Call, String> {
    let missing = |kind: &str, name: &str| format!("There's no {kind} called “{name}” in this bank.");
    Ok(match what {
        Do::Song(name) => {
            let id = runtime.song_id(name).ok_or_else(|| missing("song", name))?;
            Box::new(move |r| r.play_song(id, JumpWhen::Now, 0.0))
        }
        Do::Signal(name) => {
            let id = runtime.signal_id(name).ok_or_else(|| missing("signal", name))?;
            Box::new(move |r| r.signal(id))
        }
        Do::Parameter(name, to) => {
            let (id, to) = (runtime.parameter_id(name).ok_or_else(|| missing("parameter", name))?, *to);
            Box::new(move |r| r.set_parameter(id, to))
        }
        Do::Stop => Box::new(|r| r.stop(0.0)),
    })
}

/// Play the script; interleaved stereo. `tell` gets each event and its time.
fn play(runtime: &Runtime, o: &Options, mut tell: impl FnMut(f64, Event)) -> Result<Vec<f32>, String> {
    let rate = f64::from(o.rate);
    let frame = |s: f64| (s * rate).round() as usize;
    let script = o.script.iter().map(|(at, what)| Ok((frame(*at), lookup(runtime, what)?))).collect::<Result<Vec<_>, String>>()?;
    let mut script = script.into_iter().peekable();
    let frames = frame(o.seconds);
    let mut out = vec![0f32; frames * 2];
    let mut done = 0;
    while done < frames {
        while let Some((_, call)) = script.next_if(|(at, _)| *at <= done) {
            call(runtime);
        }
        let until = script.peek().map_or(frames, |s| s.0.min(frames));
        let n = STEP.min(until - done);
        runtime.render(n, |i, l, r| out[(done + i) * 2..][..2].copy_from_slice(&[l, r]));
        while let Some(event) = runtime.poll_event() {
            tell(done as f64 / rate, event);
        }
        done += n;
    }
    Ok(out)
}

/// Write beside it, then swap, so a failed run never leaves half a file.
fn save(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut name = path.file_name().unwrap_or_default().to_owned();
    name.push(".saving");
    let temporary = path.with_file_name(name);
    std::fs::write(&temporary, bytes).and_then(|()| std::fs::rename(&temporary, path)).inspect_err(|_| {
        let _ = std::fs::remove_file(&temporary);
    })
}

fn run(args: impl IntoIterator<Item = String>) -> Result<(), String> {
    let o = parse(args)?;
    let open = |path: &Path| std::fs::read(path).map_err(|e| format!("Can't open {}: {e}", path.display()));
    let bytes = open(&o.bank)?;
    let bank = bank::read(&bytes).map_err(|e| e.to_string())?;
    let Some(output) = &o.output else {
        if !o.script.is_empty() || o.events {
            return Err("Where to? Add -o <file.wav>.".into());
        }
        print!("{}", describe(&bank));
        return Ok(());
    };
    if o.script.is_empty() {
        return Err("Nothing to play: add --song or --signal.".into());
    }
    let runtime = Runtime::new(o.rate).ok_or("The sample rate must be from 16000 to 192000.")?;
    if let Some(path) = &o.soundfont {
        runtime.load_soundfont(&open(path)?).map_err(|e| e.to_string())?;
    } else if bank.soundfont.is_none() {
        return Err("This bank has no sounds: add --soundfont <file.sf2>.".into());
    }
    runtime.load_bank(&bytes).map_err(|e| e.to_string())?;
    let samples = play(&runtime, &o, |at, event| {
        if o.events {
            println!("{at:8.3}  {}", say(&bank, event));
        }
    })?;
    let wav = render::wav(&samples, o.rate).map_err(|e| format!("{e:?}"))?;
    save(output, &wav).map_err(|e| format!("Can't save {}: {e}", output.display()))
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.is_empty() || args.iter().any(|a| a == "-h" || a == "--help") {
        println!("{USAGE}");
        return ExitCode::SUCCESS;
    }
    match run(args) {
        Ok(()) => ExitCode::SUCCESS,
        Err(why) => {
            eprintln!("{why}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parsed(line: &str) -> Result<Options, String> {
        parse(line.split(' ').map(String::from))
    }

    #[test]
    fn reads_a_script() {
        let o = parsed("a.loopsbank --signal combat_start@8s --song me@home --parameter Danger=0.5@2.5 --stop 9 --seconds 12 -o out.wav").unwrap();
        let expected = [(0.0, Do::Song("me@home".into())), (2.5, Do::Parameter("Danger".into(), 0.5)), (8.0, Do::Signal("combat_start".into())), (9.0, Do::Stop)];
        assert_eq!(o.script, expected);
        assert_eq!((o.seconds, o.rate, o.output), (12.0, 44_100, Some("out.wav".into())));
    }

    #[test]
    fn refuses_what_it_cannot_do() {
        for line in ["--events", "a b", "a --loud", "a --seconds", "a --seconds -1", "a --seconds 1e9", "a --parameter Danger", "a --parameter Danger=2", "a --rate x", "a --stop NaN"] {
            assert!(parsed(line).is_err(), "{line}");
        }
    }
}
