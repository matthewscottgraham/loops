//! SoundFont files as raw tables: checked before the synth loads one from a
//! bank ([`load`]), and cut down to what some songs play ([`trim`]).
//!
//! The synth's own loader assumes a well-formed file and keeps no tables to
//! write back, so this reads them itself. Where files stray from the spec it
//! follows what the synth does, so a trimmed SoundFont sounds the same.

use std::collections::BTreeMap;
use std::fmt;

use rustysynth::SoundFont;

/// Generators (a zone's settings) this needs to know about.
mod generator {
    pub const START: u16 = 0;
    pub const END: u16 = 1;
    pub const LOOP_START: u16 = 2;
    pub const LOOP_END: u16 = 3;
    pub const START_COARSE: u16 = 4;
    pub const END_COARSE: u16 = 12;
    pub const INSTRUMENT: u16 = 41;
    pub const KEY_RANGE: u16 = 43;
    pub const LOOP_START_COARSE: u16 = 45;
    pub const LOOP_END_COARSE: u16 = 50;
    pub const SAMPLE: u16 = 53;
}

/// The bank number of drum kits.
const DRUM_BANK: u16 = 128;
/// Silence after each run of samples, as the spec asks.
const GAP: usize = 46;
const MONO: u16 = 1;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Sf2Error(String);

impl fmt::Display for Sf2Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "This SoundFont can't be used: {}.", self.0)
    }
}

impl std::error::Error for Sf2Error {}

fn bad<T>(why: impl Into<String>) -> Result<T, Sf2Error> {
    Err(Sf2Error(why.into()))
}

/// Notes played on one program: which keys, as bits 0–127.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PresetUse {
    pub drums: bool,
    pub program: u8,
    pub keys: u128,
}

/// Load a SoundFont that came from outside, checking its tables first.
pub fn load(bytes: &[u8]) -> Result<SoundFont, Sf2Error> {
    Tables::parse(bytes)?.check()?;
    SoundFont::new(&mut &bytes[..]).or_else(|e| bad(format!("{e:?}")))
}

/// A SoundFont with only the presets, key zones and samples `uses` play. It
/// sounds the same for those notes. The name, author and licence are kept.
pub fn trim(bytes: &[u8], uses: &[PresetUse]) -> Result<Vec<u8>, Sf2Error> {
    let tables = Tables::parse(bytes)?;
    tables.check()?;
    tables.trimmed(uses)?.write()
}

type Name = [u8; 20];

#[derive(Debug, Clone, Default)]
struct Zone {
    /// (generator, amount)
    generators: Vec<(u16, u16)>,
    modulators: Vec<[u8; 10]>,
}

/// The last setting wins, and a zone's own beat the global zone's.
fn setting(global: Option<&Zone>, zone: &Zone, id: u16) -> Option<u16> {
    let find = |z: &Zone| z.generators.iter().rev().find(|g| g.0 == id).map(|g| g.1);
    find(zone).or_else(|| global.and_then(find))
}

fn keys_in(global: Option<&Zone>, zone: &Zone) -> u128 {
    let range = setting(global, zone, generator::KEY_RANGE).unwrap_or(0x7F00);
    let (low, high) = (range & 0xFF, range >> 8);
    (low..=high.min(127)).fold(0, |keys, k| keys | 1 << k)
}

/// A preset's or instrument's zones, each pointing (through generator `link`)
/// at an instrument or sample.
#[derive(Debug, Clone)]
struct Zones {
    /// Settings the others start from.
    global: Option<Zone>,
    zones: Vec<Zone>,
}

impl Zones {
    /// As the synth has it, the first zone is global unless it ends with its link.
    fn new(mut zones: Vec<Zone>, link: u16) -> Zones {
        let has_global = zones.first().is_some_and(|z| z.generators.last().is_none_or(|g| g.0 != link));
        let global = has_global.then(|| zones.remove(0));
        Zones { global, zones }
    }

    /// What `zone` points at (with no link, the synth takes the first).
    fn target(&self, zone: &Zone, link: u16) -> usize {
        usize::from(setting(self.global.as_ref(), zone, link).unwrap_or(0))
    }

    /// Only the zones sounding for `keys`.
    fn sounding(&self, keys: u128) -> Zones {
        let zones = self.zones.iter().filter(|z| keys_in(self.global.as_ref(), z) & keys != 0).cloned().collect();
        Zones { global: self.global.clone(), zones }
    }

    /// Point each zone at its target's new place, with the link last, where the spec wants it.
    fn relink(&mut self, link: u16, place: impl Fn(usize) -> u16) {
        let targets: Vec<usize> = self.zones.iter().map(|z| self.target(z, link)).collect();
        for (zone, target) in self.zones.iter_mut().zip(targets) {
            zone.generators.retain(|g| g.0 != link);
            zone.generators.push((link, place(target)));
        }
        if let Some(global) = &mut self.global {
            global.generators.retain(|g| g.0 != link);
        }
    }

    /// Every zone in order. There's always one: the synth refuses a preset with none.
    fn all(&self) -> Vec<Zone> {
        let mut all: Vec<Zone> = self.global.iter().chain(&self.zones).cloned().collect();
        if all.is_empty() {
            all.push(Zone::default());
        }
        all
    }
}

#[derive(Debug, Clone)]
struct Preset {
    name: Name,
    program: u16,
    bank: u16,
    /// Library, genre and morphology: unused, kept as they are.
    rest: [u8; 12],
    zones: Zones,
}

#[derive(Debug, Clone)]
struct Instrument {
    name: Name,
    zones: Zones,
}

#[derive(Debug, Clone)]
struct Sample {
    name: Name,
    /// Positions in the sample data: start, end, loop start, loop end.
    at: [u32; 4],
    /// Rate, original pitch and correction.
    tuning: [u8; 6],
    link: u16,
    kind: u16,
}

#[derive(Debug, Clone)]
struct Tables {
    /// The whole INFO list: name, author, copyright, licence.
    info: Vec<u8>,
    /// 16-bit little-endian samples.
    wave: Vec<u8>,
    presets: Vec<Preset>,
    instruments: Vec<Instrument>,
    samples: Vec<Sample>,
}

/// Reads fields off the front of some bytes, refusing to run past the end.
struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8], Sf2Error> {
        let Some((head, rest)) = self.0.split_at_checked(n) else { return bad("it's cut short") };
        self.0 = rest;
        Ok(head)
    }

    fn array<const N: usize>(&mut self) -> Result<[u8; N], Sf2Error> {
        let mut out = [0; N];
        out.copy_from_slice(self.take(N)?);
        Ok(out)
    }

    fn u16(&mut self) -> Result<u16, Sf2Error> {
        self.array().map(u16::from_le_bytes)
    }

    fn u32(&mut self) -> Result<u32, Sf2Error> {
        self.array().map(u32::from_le_bytes)
    }

    /// The next chunk: its id and contents.
    fn chunk(&mut self) -> Result<([u8; 4], Reader<'a>), Sf2Error> {
        let id = self.array()?;
        let size = self.u32()? as usize;
        Ok((id, Reader(self.take(size)?)))
    }

    /// The next chunk, which must be a list of this kind. Gives its sub-chunks.
    fn list(&mut self, kind: &[u8; 4]) -> Result<Reader<'a>, Sf2Error> {
        let (id, mut inside) = self.chunk()?;
        if &id != b"LIST" || &inside.array()? != kind {
            return bad(format!("its {} part is missing", String::from_utf8_lossy(kind)));
        }
        Ok(inside)
    }

    /// Fixed-size records to the end.
    fn records<T>(mut self, size: usize, read: impl Fn(&mut Reader<'a>) -> Result<T, Sf2Error>) -> Result<Vec<T>, Sf2Error> {
        if self.0.is_empty() || !self.0.len().is_multiple_of(size) {
            return bad("a table has the wrong size");
        }
        let mut out = Vec::with_capacity(self.0.len() / size);
        while !self.0.is_empty() {
            out.push(read(&mut self)?);
        }
        Ok(out)
    }
}

/// The items between this entry's index and the next one's.
fn span<T: Clone>(items: &[T], from: u16, to: u16) -> Result<Vec<T>, Sf2Error> {
    items.get(usize::from(from)..usize::from(to)).map(<[T]>::to_vec).ok_or_else(|| Sf2Error("its tables don't line up".into()))
}

/// Zones from their three tables; each table ends with a closing entry.
fn read_zones(bags: Reader, generators: Reader, modulators: Reader) -> Result<Vec<Zone>, Sf2Error> {
    let bags = bags.records(4, |r| Ok((r.u16()?, r.u16()?)))?;
    let mut generators = generators.records(4, |r| Ok((r.u16()?, r.u16()?)))?;
    generators.pop();
    let mut modulators = modulators.records(10, |r| r.array::<10>())?;
    modulators.pop();
    bags.windows(2)
        .map(|w| Ok(Zone { generators: span(&generators, w[0].0, w[1].0)?, modulators: span(&modulators, w[0].1, w[1].1)? }))
        .collect()
}

impl Tables {
    fn parse(bytes: &[u8]) -> Result<Tables, Sf2Error> {
        let mut file = Reader(bytes);
        if &file.array()? != b"RIFF" {
            return bad("it isn't an SF2 file");
        }
        file.u32()?;
        if &file.array()? != b"sfbk" {
            return bad("it isn't an SF2 file");
        }
        let info = file.list(b"INFO")?.0.to_vec();
        let mut texts = Reader(&info);
        while !texts.0.is_empty() {
            texts.chunk()?;
        }

        let mut data = file.list(b"sdta")?;
        let mut wave = None;
        while !data.0.is_empty() {
            // The extra 8 bits of 24-bit samples (sm24) aren't played.
            if let (id, inside) = data.chunk()?
                && &id == b"smpl"
            {
                wave = Some(inside.0);
            }
        }
        let Some(wave) = wave.filter(|w| w.len() >= 4 && w.len().is_multiple_of(2)) else { return bad("it has no samples") };

        let mut lists = file.list(b"pdta")?;
        let mut tables: BTreeMap<[u8; 4], &[u8]> = BTreeMap::new();
        while !lists.0.is_empty() {
            let (id, inside) = lists.chunk()?;
            tables.insert(id, inside.0);
        }
        let table = |id: &[u8; 4]| tables.get(id).map(|t| Reader(t)).ok_or_else(|| Sf2Error(format!("its {} table is missing", String::from_utf8_lossy(id))));

        let preset_zones = read_zones(table(b"pbag")?, table(b"pgen")?, table(b"pmod")?)?;
        let instrument_zones = read_zones(table(b"ibag")?, table(b"igen")?, table(b"imod")?)?;
        let preset_rows = table(b"phdr")?.records(38, |r| Ok((r.array::<20>()?, r.u16()?, r.u16()?, r.u16()?, r.array::<12>()?)))?;
        let instrument_rows = table(b"inst")?.records(22, |r| Ok((r.array::<20>()?, r.u16()?)))?;
        let presets = preset_rows
            .windows(2)
            .map(|w| {
                let (name, program, bank, from, rest) = w[0];
                Ok(Preset { name, program, bank, rest, zones: Zones::new(some_zones(&preset_zones, from, w[1].3)?, generator::INSTRUMENT) })
            })
            .collect::<Result<Vec<_>, Sf2Error>>()?;
        let instruments = instrument_rows
            .windows(2)
            .map(|w| Ok(Instrument { name: w[0].0, zones: Zones::new(some_zones(&instrument_zones, w[0].1, w[1].1)?, generator::SAMPLE) }))
            .collect::<Result<Vec<_>, Sf2Error>>()?;
        let mut samples = table(b"shdr")?.records(46, |r| {
            let name = r.array()?;
            let at = [r.u32()?, r.u32()?, r.u32()?, r.u32()?];
            Ok(Sample { name, at, tuning: r.array()?, link: r.u16()?, kind: r.u16()? })
        })?;
        samples.pop();
        if presets.is_empty() || instruments.is_empty() {
            return bad("it has no instruments");
        }
        Ok(Tables { info, wave: wave.to_vec(), presets, instruments, samples })
    }

    /// Everything points at something that's there, inside the sample data.
    fn check(&self) -> Result<(), Sf2Error> {
        for p in &self.presets {
            if p.zones.zones.iter().any(|z| p.zones.target(z, generator::INSTRUMENT) >= self.instruments.len()) {
                return bad("a preset uses an instrument that isn't there");
            }
        }
        for i in &self.instruments {
            for z in &i.zones.zones {
                self.reach(&i.zones, z)?;
            }
        }
        Ok(())
    }

    /// The sample data a zone can read, as positions from and up to: its
    /// sample with the zone's own offsets, and the one after its end.
    fn reach(&self, zones: &Zones, zone: &Zone) -> Result<(usize, usize), Sf2Error> {
        let Some(sample) = self.samples.get(zones.target(zone, generator::SAMPLE)) else {
            return bad("an instrument uses a sample that isn't there");
        };
        let amount = |id| setting(zones.global.as_ref(), zone, id).map_or(0, |v| i64::from(v as i16));
        let moved = |at: u32, fine, coarse| i64::from(at) + amount(fine) + 32768 * amount(coarse);
        let [start, end, loop_start, loop_end] = sample.at;
        let start = moved(start, generator::START, generator::START_COARSE);
        let end = moved(end, generator::END, generator::END_COARSE);
        let loop_start = moved(loop_start, generator::LOOP_START, generator::LOOP_START_COARSE);
        let loop_end = moved(loop_end, generator::LOOP_END, generator::LOOP_END_COARSE);
        let len = (self.wave.len() / 2) as i64;
        if start < 0 || loop_start < 0 || end <= start || end >= len || loop_end < 0 || loop_start >= len || loop_end >= len {
            return bad("a sample runs outside the file");
        }
        // Positions as stored count too, so they stay positive when moved.
        let raw = sample.at.iter().map(|&a| i64::from(a).min(len - 1));
        let from = raw.clone().chain([start, loop_start]).min().unwrap_or(0);
        let to = raw.chain([end, loop_end]).max().unwrap_or(0) + 1;
        Ok((from as usize, to as usize))
    }

    /// The preset the synth plays for a program: the same fallbacks as its own.
    fn preset_for(&self, drums: bool, program: u8) -> usize {
        let find = |bank: u16, program: u16| self.presets.iter().rposition(|p| p.bank == bank && p.program == program);
        let found = if drums { find(DRUM_BANK, program.into()).or_else(|| find(DRUM_BANK, 0)) } else { find(0, program.into()) };
        found.unwrap_or_else(|| (0..self.presets.len()).min_by_key(|&i| (self.presets[i].bank, self.presets[i].program)).unwrap_or(0))
    }

    fn trimmed(&self, uses: &[PresetUse]) -> Result<Tables, Sf2Error> {
        // What's kept, by its place in the original, with the keys it sounds for.
        let mut presets: BTreeMap<usize, u128> = BTreeMap::new();
        for u in uses.iter().filter(|u| u.keys != 0) {
            *presets.entry(self.preset_for(u.drums, u.program)).or_default() |= u.keys;
        }
        if presets.is_empty() {
            return bad("no notes use it");
        }
        let mut kept_presets: Vec<Preset> = Vec::new();
        let mut instruments: BTreeMap<usize, u128> = BTreeMap::new();
        for (&i, &keys) in &presets {
            let mut preset = self.presets[i].clone();
            preset.zones = preset.zones.sounding(keys);
            for z in &preset.zones.zones {
                *instruments.entry(preset.zones.target(z, generator::INSTRUMENT)).or_default() |= keys & keys_in(preset.zones.global.as_ref(), z);
            }
            kept_presets.push(preset);
        }
        let mut kept_instruments: Vec<Instrument> = Vec::new();
        let mut samples: BTreeMap<usize, (usize, usize)> = BTreeMap::new();
        for (&i, &keys) in &instruments {
            let mut instrument = self.instruments[i].clone();
            instrument.zones = instrument.zones.sounding(keys);
            for z in &instrument.zones.zones {
                let (from, to) = self.reach(&instrument.zones, z)?;
                let range = samples.entry(instrument.zones.target(z, generator::SAMPLE)).or_insert((from, to));
                *range = (range.0.min(from), range.1.max(to));
            }
            kept_instruments.push(instrument);
        }
        // The keys fell between every zone: an instrument with none, as the file needs one.
        if kept_instruments.is_empty() {
            kept_instruments.push(Instrument { name: Name::default(), zones: Zones { global: None, zones: vec![] } });
        }

        let place = |kept: &[usize], i: usize| kept.binary_search(&i).map_or(0, |p| p as u16);
        let instrument_order: Vec<usize> = instruments.into_keys().collect();
        let sample_order: Vec<usize> = samples.keys().copied().collect();
        kept_presets.iter_mut().for_each(|p| p.zones.relink(generator::INSTRUMENT, |i| place(&instrument_order, i)));
        kept_instruments.iter_mut().for_each(|p| p.zones.relink(generator::SAMPLE, |i| place(&sample_order, i)));

        let (wave, runs) = self.gather(samples.values().copied().collect());
        let kept_samples = samples
            .iter()
            .map(|(&i, &(from, _))| {
                let mut s = self.samples[i].clone();
                let (run, to) = runs[runs.partition_point(|r| r.0 <= from) - 1];
                s.at = s.at.map(|a| (a as usize - run + to) as u32);
                match sample_order.binary_search(&usize::from(s.link)) {
                    Ok(p) if s.kind != MONO => s.link = p as u16,
                    _ => (s.link, s.kind) = (0, MONO),
                }
                s
            })
            .collect();
        Ok(Tables { info: self.info.clone(), wave, presets: kept_presets, instruments: kept_instruments, samples: kept_samples })
    }

    /// The sample data in `ranges`, closed up, with a gap after each run.
    /// Ranges that overlap are kept once. Also gives where each run was and is.
    fn gather(&self, mut ranges: Vec<(usize, usize)>) -> (Vec<u8>, Vec<(usize, usize)>) {
        ranges.sort_unstable();
        let mut runs: Vec<(usize, usize)> = Vec::new();
        for (from, to) in ranges {
            match runs.last_mut() {
                Some(last) if from <= last.1 => last.1 = last.1.max(to),
                _ => runs.push((from, to)),
            }
        }
        let mut wave = Vec::new();
        let mut moves = Vec::new();
        for (from, to) in runs {
            moves.push((from, wave.len() / 2));
            wave.extend_from_slice(&self.wave[from * 2..to * 2]);
            wave.extend_from_slice(&[0; GAP * 2]);
        }
        if wave.is_empty() {
            wave.extend_from_slice(&[0; GAP * 2]);
        }
        (wave, moves)
    }

    fn write(&self) -> Result<Vec<u8>, Sf2Error> {
        let mut data = b"sdta".to_vec();
        chunk(&mut data, b"smpl", &self.wave)?;

        let (mut phdr, mut inst, mut shdr) = (Vec::new(), Vec::new(), Vec::new());
        let (mut preset_zones, mut instrument_zones) = (ZoneTables::default(), ZoneTables::default());
        let end = |name: &[u8]| {
            let mut out = Name::default();
            out[..name.len()].copy_from_slice(name);
            out
        };
        let mut preset_row = |name: &Name, program: u16, bank: u16, from: u16, rest: &[u8; 12]| {
            phdr.extend_from_slice(name);
            [program, bank, from].iter().for_each(|v| phdr.extend_from_slice(&v.to_le_bytes()));
            phdr.extend_from_slice(rest);
        };
        for p in &self.presets {
            preset_row(&p.name, p.program, p.bank, preset_zones.add(&p.zones)?, &p.rest);
        }
        preset_row(&end(b"EOP"), 0, 0, preset_zones.close()?, &[0; 12]);
        let mut instrument_row = |name: &Name, from: u16| {
            inst.extend_from_slice(name);
            inst.extend_from_slice(&from.to_le_bytes());
        };
        for i in &self.instruments {
            instrument_row(&i.name, instrument_zones.add(&i.zones)?);
        }
        instrument_row(&end(b"EOI"), instrument_zones.close()?);
        let last = Sample { name: end(b"EOS"), at: [0; 4], tuning: [0; 6], link: 0, kind: 0 };
        for s in self.samples.iter().chain([&last]) {
            shdr.extend_from_slice(&s.name);
            s.at.iter().for_each(|v| shdr.extend_from_slice(&v.to_le_bytes()));
            shdr.extend_from_slice(&s.tuning);
            shdr.extend_from_slice(&s.link.to_le_bytes());
            shdr.extend_from_slice(&s.kind.to_le_bytes());
        }

        let mut lists = b"pdta".to_vec();
        let (p, i) = (preset_zones, instrument_zones);
        for (id, table) in [
            (b"phdr", phdr),
            (b"pbag", p.bags),
            (b"pmod", p.modulators),
            (b"pgen", p.generators),
            (b"inst", inst),
            (b"ibag", i.bags),
            (b"imod", i.modulators),
            (b"igen", i.generators),
            (b"shdr", shdr),
        ] {
            chunk(&mut lists, id, &table)?;
        }

        let mut body = b"sfbk".to_vec();
        chunk(&mut body, b"LIST", &[b"INFO", &self.info[..]].concat())?;
        chunk(&mut body, b"LIST", &data)?;
        chunk(&mut body, b"LIST", &lists)?;
        let mut out = Vec::with_capacity(body.len() + 8);
        chunk(&mut out, b"RIFF", &body)?;
        Ok(out)
    }
}

/// A preset's or instrument's zones: the synth needs at least one.
fn some_zones(zones: &[Zone], from: u16, to: u16) -> Result<Vec<Zone>, Sf2Error> {
    let found = span(zones, from, to)?;
    if found.is_empty() { bad("a preset or instrument is empty") } else { Ok(found) }
}

fn chunk(out: &mut Vec<u8>, id: &[u8; 4], contents: &[u8]) -> Result<(), Sf2Error> {
    let Ok(size) = u32::try_from(contents.len()) else { return bad("it's too large") };
    out.extend_from_slice(id);
    out.extend_from_slice(&size.to_le_bytes());
    out.extend_from_slice(contents);
    Ok(())
}

/// The three tables that hold zones, as they're written.
#[derive(Default)]
struct ZoneTables {
    bags: Vec<u8>,
    generators: Vec<u8>,
    modulators: Vec<u8>,
}

impl ZoneTables {
    /// Add an entry's zones; gives the index of the first.
    fn add(&mut self, zones: &Zones) -> Result<u16, Sf2Error> {
        let first = self.index(self.bags.len() / 4)?;
        for zone in zones.all() {
            self.bag()?;
            for (id, amount) in zone.generators {
                self.generators.extend_from_slice(&id.to_le_bytes());
                self.generators.extend_from_slice(&amount.to_le_bytes());
            }
            zone.modulators.iter().for_each(|m| self.modulators.extend_from_slice(m));
        }
        Ok(first)
    }

    /// Add the closing entries; gives the index of the closing zone.
    fn close(&mut self) -> Result<u16, Sf2Error> {
        let last = self.index(self.bags.len() / 4)?;
        self.bag()?;
        self.generators.extend_from_slice(&[0; 4]);
        self.modulators.extend_from_slice(&[0; 10]);
        Ok(last)
    }

    fn bag(&mut self) -> Result<(), Sf2Error> {
        for at in [self.generators.len() / 4, self.modulators.len() / 10] {
            let at = self.index(at)?;
            self.bags.extend_from_slice(&at.to_le_bytes());
        }
        Ok(())
    }

    fn index(&self, at: usize) -> Result<u16, Sf2Error> {
        u16::try_from(at).or_else(|_| bad("it has too many zones"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rustysynth::{Synthesizer, SynthesizerSettings};
    use std::sync::{Arc, LazyLock};

    static BUNDLED: LazyLock<Vec<u8>> = LazyLock::new(|| std::fs::read(crate::bundled_soundfont_path()).unwrap());

    fn keys(list: &[u8]) -> u128 {
        list.iter().fold(0, |keys, k| keys | 1 << k)
    }

    /// Each note alone at three velocities, from struck to released.
    fn hear(font: &Arc<SoundFont>, uses: &[PresetUse]) -> Vec<f32> {
        let mut out = Vec::new();
        for u in uses {
            let channel = if u.drums { 9 } else { 0 };
            let mut synth = Synthesizer::new(font, &SynthesizerSettings::new(44_100)).unwrap();
            synth.process_midi_message(channel, 0xC0, u.program.into(), 0);
            for key in (0..128).filter(|k| u.keys >> k & 1 == 1) {
                for velocity in [20, 70, 127] {
                    let (mut l, mut r) = (vec![0.0; 6000], vec![0.0; 6000]);
                    synth.note_on(channel, key, velocity);
                    synth.render(&mut l[..4000], &mut r[..4000]);
                    synth.note_off(channel, key);
                    synth.render(&mut l[4000..], &mut r[4000..]);
                    out.extend(l.into_iter().chain(r));
                }
            }
        }
        out
    }

    /// Every instrument and kit in the bundled SoundFont sounds exactly the same once trimmed.
    #[test]
    fn trimming_changes_nothing_you_hear() {
        let full = Arc::new(load(&BUNDLED).unwrap());
        for (drums, programs) in [(false, (0..128).step_by(5).collect::<Vec<u8>>()), (true, vec![0, 8, 25, 40, 77])] {
            let uses: Vec<PresetUse> = programs.into_iter().map(|program| PresetUse { drums, program, keys: keys(&[36, 42, 61, 84]) }).collect();
            let trimmed = trim(&BUNDLED, &uses).unwrap();
            assert!(trimmed.len() < BUNDLED.len() / 2, "{}", trimmed.len());
            let font = Arc::new(load(&trimmed).unwrap());
            let (a, b) = (hear(&full, &uses), hear(&font, &uses));
            assert!(a.iter().any(|s| s.abs() > 0.01));
            assert!(a == b, "drums {drums}: the sound changed");
        }
    }

    #[test]
    fn keeps_only_what_is_played_and_the_licence() {
        let piano = |list: &[u8]| trim(&BUNDLED, &[PresetUse { drums: false, program: 0, keys: keys(list) }]).unwrap();
        let (one, many) = (piano(&[60]), piano(&(21..109).collect::<Vec<u8>>()));
        assert!(one.len() * 4 < many.len(), "{} against {}", one.len(), many.len());
        let font = load(&one).unwrap();
        assert_eq!(font.get_presets().len(), 1);
        assert_eq!(font.get_info().get_author(), "S. Christian Collins");
        assert!(font.get_info().get_comments().contains("License v2.0"));
        // Trimming again finds nothing more to drop.
        assert_eq!(trim(&one, &[PresetUse { drums: false, program: 0, keys: keys(&[60]) }]).unwrap(), one);
        // Nothing played: nothing to make.
        assert!(trim(&BUNDLED, &[PresetUse { drums: false, program: 0, keys: 0 }]).is_err());
    }

    /// Small enough to damage many times over.
    fn small() -> Vec<u8> {
        trim(&BUNDLED, &[PresetUse { drums: true, program: 0, keys: keys(&[42]) }]).unwrap()
    }

    #[test]
    fn falls_back_as_the_synth_does() {
        // A font with one drum kit: any program, drums or not, plays it.
        let kit = small();
        let font = Arc::new(load(&kit).unwrap());
        for drums in [true, false] {
            let uses = [PresetUse { drums, program: 99, keys: keys(&[42]) }];
            let again = Arc::new(load(&trim(&kit, &uses).unwrap()).unwrap());
            let heard = hear(&again, &uses);
            assert!(heard.iter().any(|s| s.abs() > 0.001));
            assert!(heard == hear(&font, &uses));
        }
        // Keys no zone covers leave a font that loads and is silent.
        let uses = [PresetUse { drums: true, program: 0, keys: keys(&[1]) }];
        let silent = Arc::new(load(&trim(&kit, &uses).unwrap()).unwrap());
        assert!(hear(&silent, &uses).iter().all(|s| *s == 0.0));
    }

    /// Damaged files are refused, or at worst sound wrong: nothing panics.
    #[test]
    fn damaged_files_never_panic() {
        let good = small();
        for cut in (0..good.len()).step_by(good.len() / 200 + 1) {
            assert!(load(&good[..cut]).is_err(), "cut at {cut}");
        }
        // The tables are at the end and the sizes at the start; samples can be anything.
        let tables = good.windows(4).rposition(|w| w == b"pdta").unwrap() - 8;
        let mut seed = 0x2545_F491u32;
        let mut random = || {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            seed as usize
        };
        for _ in 0..3000 {
            let mut bytes = good.clone();
            for _ in 0..1 + random() % 4 {
                let at = if random() % 8 == 0 { random() % 64 } else { tables + random() % (good.len() - tables) };
                bytes[at] = random() as u8;
            }
            if let Ok(font) = load(&bytes) {
                let font = Arc::new(font);
                let mut synth = Synthesizer::new(&font, &SynthesizerSettings::new(44_100)).unwrap();
                synth.note_on(9, 42, 100);
                let (mut l, mut r) = (vec![0.0; 512], vec![0.0; 512]);
                synth.render(&mut l, &mut r);
                let _ = trim(&bytes, &[PresetUse { drums: true, program: 0, keys: keys(&[42]) }]);
            }
        }
    }
}
