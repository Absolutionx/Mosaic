// repackages a live stream from MPEG-TS (what Twitch sends) to fragmented MP4 (what the player takes), without
// ffmpeg. nothing is re-encoded: the H.264 and AAC inside are copied as they are.
//
// ffmpeg writes a fragment once the next keyframe arrives, so it always holds back the newest couple of seconds.
// this writes one every fifth of a second. the relay hands late joiners (the pop-out, a preloaded favorite) the
// stream from a fragment they can start at, so each one that starts with a keyframe is marked with an empty
// 'styp' box in front (see BoxWalker in stream_relay.rs).
//
// anything unexpected (another codec, no sound) is an error before any output, and ffmpeg gets the stream instead.

use std::sync::Arc;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt, DuplexStream};

const HZ: i64 = 90_000;           // the clock everything in a transport stream runs on
const FRAGMENT: i64 = HZ / 5;     // how much video goes in one fragment
const JUMP: i64 = HZ;             // timestamps further off than this: another timeline (a skipped ad, a restart)

// ---- boxes ----

pub(crate) fn bx(out: &mut Vec<u8>, kind: &[u8; 4], body: impl FnOnce(&mut Vec<u8>)) {
    let at = out.len();
    out.extend_from_slice(&[0; 4]);
    out.extend_from_slice(kind);
    body(out);
    let size = (out.len() - at) as u32;
    out[at..at + 4].copy_from_slice(&size.to_be_bytes());
}
pub(crate) fn p16(o: &mut Vec<u8>, v: u16) { o.extend_from_slice(&v.to_be_bytes()); }
pub(crate) fn p32(o: &mut Vec<u8>, v: u32) { o.extend_from_slice(&v.to_be_bytes()); }
pub(crate) fn p64(o: &mut Vec<u8>, v: u64) { o.extend_from_slice(&v.to_be_bytes()); }
pub(crate) fn zeros(o: &mut Vec<u8>, n: usize) { o.resize(o.len() + n, 0); }
pub(crate) fn matrix(o: &mut Vec<u8>) { for v in [0x10000u32, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000] { p32(o, v); } }

// ---- H.264 ----

// the NAL units of an Annex B buffer (00 00 01 between them)
fn nals(b: &[u8]) -> Vec<&[u8]> {
    let mut out = Vec::new();
    let mut start: Option<usize> = None;
    let mut i = 0;
    while i + 3 <= b.len() {
        if b[i + 2] > 1 { i += 3; continue; }
        if b[i] == 0 && b[i + 1] == 0 && b[i + 2] == 1 {
            if let Some(s) = start { out.push(&b[s..i]); }
            start = Some(i + 3);
            i += 3;
        } else {
            i += 1;
        }
    }
    if let Some(s) = start { out.push(&b[s..]); }
    // the zeros before a start code belong to it, not to the unit
    out.into_iter()
        .map(|n| &n[..n.iter().rposition(|&x| x != 0).map_or(0, |p| p + 1)])
        .filter(|n| !n.is_empty())
        .collect()
}

struct Bits { b: Vec<u8>, at: usize }
impl Bits {
    // past the unit's header byte, with the 03 of every 00 00 03 taken out
    fn new(nal: &[u8]) -> Bits {
        let mut b = Vec::with_capacity(nal.len());
        let mut run = 0;
        for &x in nal.iter().skip(1) {
            if run >= 2 && x == 3 { run = 0; continue; }
            run = if x == 0 { run + 1 } else { 0 };
            b.push(x);
        }
        Bits { b, at: 0 }
    }
    fn u(&mut self, n: u32) -> Option<u32> {
        let mut v = 0u32;
        for _ in 0..n {
            v = (v << 1) | ((*self.b.get(self.at / 8)? >> (7 - self.at % 8)) & 1) as u32;
            self.at += 1;
        }
        Some(v)
    }
    fn ue(&mut self) -> Option<u32> {
        let mut z = 0;
        while self.u(1)? == 0 { z += 1; if z > 31 { return None; } }
        Some(((1u64 << z) - 1) as u32 + self.u(z)?)
    }
    fn se(&mut self) -> Option<i32> {
        let v = self.ue()? as i64;
        Some(if v % 2 == 1 { (v + 1) / 2 } else { -(v / 2) } as i32)
    }
}

#[derive(Debug, PartialEq, Clone, Copy)]
struct Sps { width: u32, height: u32, chroma: u8, luma_depth: u8, chroma_depth: u8 }

fn parse_sps(nal: &[u8]) -> Option<Sps> {
    let mut r = Bits::new(nal);
    let profile = r.u(8)?;
    r.u(16)?;
    r.ue()?;
    let (mut chroma, mut ld, mut cd, mut separate) = (1, 0, 0, 0);
    if matches!(profile, 100 | 110 | 122 | 244 | 44 | 83 | 86 | 118 | 128 | 138 | 139 | 134 | 135) {
        chroma = r.ue()?;
        if chroma == 3 { separate = r.u(1)?; }
        ld = r.ue()?;
        cd = r.ue()?;
        r.u(1)?;
        if r.u(1)? == 1 {
            for i in 0..if chroma == 3 { 12 } else { 8 } {
                if r.u(1)? == 1 {
                    let (mut last, mut next) = (8i32, 8i32);
                    for _ in 0..if i < 6 { 16 } else { 64 } {
                        if next != 0 { next = (last + r.se()? + 256) % 256; }
                        if next != 0 { last = next; }
                    }
                }
            }
        }
    }
    r.ue()?;
    match r.ue()? {
        0 => { r.ue()?; }
        1 => {
            r.u(1)?; r.se()?; r.se()?;
            for _ in 0..r.ue()?.min(255) { r.se()?; }
        }
        _ => {}
    }
    r.ue()?;
    r.u(1)?;
    let w = (r.ue()?.checked_add(1)?).checked_mul(16)?;
    let h = (r.ue()?.checked_add(1)?).checked_mul(16)?;
    let frames_only = r.u(1)?;
    let h = h.checked_mul(2 - frames_only)?;
    if frames_only == 0 { r.u(1)?; }
    r.u(1)?;
    let (mut cw, mut ch) = (0u32, 0u32);
    if r.u(1)? == 1 {
        let (l, ri, t, b) = (r.ue()?, r.ue()?, r.ue()?, r.ue()?);
        let (sx, sy) = match (separate, chroma) { (0, 1) => (2, 2), (0, 2) => (2, 1), _ => (1, 1) };
        cw = l.checked_add(ri)?.checked_mul(sx)?;
        ch = t.checked_add(b)?.checked_mul(sy * (2 - frames_only))?;
    }
    let (width, height) = (w.checked_sub(cw)?, h.checked_sub(ch)?);
    if width == 0 || height == 0 || width > 16384 || height > 16384 { return None; }
    Some(Sps { width, height, chroma: chroma as u8, luma_depth: ld as u8, chroma_depth: cd as u8 })
}

// an SEI saying decoding can start here (a keyframe that isn't an IDR one)
fn has_recovery_point(nal: &[u8]) -> bool {
    let b = Bits::new(nal).b;
    let mut i = 0;
    while i + 2 <= b.len() && b[i] != 0x80 {
        let (mut kind, mut size) = (0usize, 0usize);
        while b.get(i) == Some(&255) { kind += 255; i += 1; }
        kind += *b.get(i).unwrap_or(&0) as usize; i += 1;
        while b.get(i) == Some(&255) { size += 255; i += 1; }
        size += *b.get(i).unwrap_or(&0) as usize; i += 1;
        if kind == 6 { return true; }
        i += size;
    }
    false
}

// ---- the stream ----

#[derive(Default)]
struct Pes { buf: Vec<u8>, open: bool }

// a track's clock: 33-bit timestamps made continuous
#[derive(Default)]
struct Clock { last: Option<i64>, offset: i64, expect: Option<i64> }
impl Clock {
    fn unwrap(&mut self, raw: i64) -> i64 {
        const WRAP: i64 = 1 << 33;
        let t = match self.last {
            None => raw,
            Some(l) => l + (((raw - l) % WRAP + WRAP + WRAP / 2) % WRAP - WRAP / 2),
        };
        self.last = Some(t);
        t
    }
}

pub(crate) struct Frame { pub dts: i64, pub pts: i64, pub sync: bool, pub data: Vec<u8> }

// what would be one fragment, for saving to a file instead (mp4_file.rs)
pub(crate) struct Batch { pub video: Vec<(Frame, u32)>, pub audio: Vec<(i64, Vec<u8>)> }

#[derive(Clone, PartialEq)]
struct Aac { object: u8, rate_index: u8, channels: u8 }
const RATES: [u32; 13] = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
impl Aac { fn rate(&self) -> u32 { RATES[self.rate_index as usize] } }

pub(crate) struct Remuxer {
    ts: Vec<u8>,
    pmt_pid: Option<u16>,
    video_pid: Option<u16>,
    audio_pid: Option<u16>,
    video_pes: Pes,
    audio_pes: Pes,
    video_clock: Clock,
    audio_clock: Clock,
    sps: Vec<u8>,
    pps: Vec<u8>,
    aac: Option<Aac>,
    adts: Vec<u8>, // a sound frame cut off at the end of a packet
    started: bool,
    base: i64,
    held: Option<Frame>,          // the newest video frame: how long it lasts is known once the next one is here
    video: Vec<(Frame, u32)>,     // waiting for the next fragment, with their lengths
    audio: Vec<(i64, Vec<u8>)>,   // with where they go, in samples (before the start: their times)
    audio_next: Option<i64>,      // where the next sound frame goes, in samples
    pub(crate) audio_moves: u64,  // how often the sound had a gap, or too much
    seq: u32,
    batches: Option<Vec<Batch>>,  // collected instead of written
    size: Option<Sps>,
    pub(crate) written: i64,      // how far the output goes, on the 90 kHz clock
}

impl Remuxer {
    pub(crate) fn new() -> Remuxer {
        Remuxer {
            ts: Vec::new(), pmt_pid: None, video_pid: None, audio_pid: None, video_pes: Pes::default(), audio_pes: Pes::default(),
            video_clock: Clock::default(), audio_clock: Clock::default(), sps: Vec::new(), pps: Vec::new(), aac: None, adts: Vec::new(),
            started: false, base: 0, held: None, video: Vec::new(), audio: Vec::new(), audio_next: None, audio_moves: 0, seq: 0, written: 0, batches: None, size: None,
        }
    }

    // for a file: frames are kept for take_batches, nothing is written
    pub(crate) fn collecting() -> Remuxer { Remuxer { batches: Some(Vec::new()), ..Remuxer::new() } }
    pub(crate) fn take_batches(&mut self) -> Vec<Batch> { self.batches.as_mut().map(std::mem::take).unwrap_or_default() }
    pub(crate) fn base(&self) -> i64 { self.base }
    pub(crate) fn has_video(&self) -> bool { self.video_pid.is_some() }
    pub(crate) fn tracks(&self) -> Option<Vec<crate::mp4_file::TrackInfo>> {
        use crate::mp4_file::TrackInfo;
        if !self.started { return None; }
        let stsd = |entry: &dyn Fn(&mut Vec<u8>)| { let mut o = Vec::new(); p32(&mut o, 0); p32(&mut o, 1); entry(&mut o); o };
        let mut out = Vec::new();
        if let Some(v) = self.size {
            out.push(TrackInfo { video: true, scale: HZ as u32, width: v.width, height: v.height, stsd: stsd(&|o| self.video_entry(v, o)) });
        }
        let aac = self.aac.as_ref()?;
        out.push(TrackInfo { video: false, scale: aac.rate(), width: 0, height: 0, stsd: stsd(&|o| audio_entry(aac, o)) });
        Some(out)
    }

    pub(crate) fn feed(&mut self, bytes: &[u8], out: &mut Vec<u8>) -> Result<(), String> {
        let mut ts = std::mem::take(&mut self.ts);
        ts.extend_from_slice(bytes);
        let mut i = 0;
        let r = loop {
            if i + 188 > ts.len() { break Ok(()); }
            if ts[i] != 0x47 || ts.get(i + 188).is_some_and(|&b| b != 0x47) {
                // a piece cut short: on to where two packets line up again
                i += 1;
                continue;
            }
            let packet = &ts[i..i + 188];
            i += 188;
            if let Err(e) = self.packet(packet, out) { break Err(e); }
        };
        ts.drain(..i);
        self.ts = ts;
        r
    }

    // the stream is over: everything still waiting
    pub(crate) fn finish(&mut self, out: &mut Vec<u8>) -> Result<(), String> {
        let v = std::mem::take(&mut self.video_pes.buf);
        if self.video_pes.open { self.video_frame(&v, out)?; }
        let a = std::mem::take(&mut self.audio_pes.buf);
        if self.audio_pes.open { self.audio_frames(&a, out)?; }
        if self.started {
            if let Some(f) = self.held.take() { self.video.push((f, 1500)); }
            self.fragment(out);
        }
        Ok(())
    }

    fn packet(&mut self, p: &[u8], out: &mut Vec<u8>) -> Result<(), String> {
        let start = p[1] & 0x40 != 0;
        let pid = u16::from_be_bytes([p[1] & 0x1f, p[2]]);
        if p[1] & 0x80 != 0 || p[3] & 0x10 == 0 { return Ok(()); } // broken, or nothing in it
        let at = if p[3] & 0x20 != 0 { 5 + p[4] as usize } else { 4 };
        let Some(body) = p.get(at..) else { return Ok(()) };
        if pid == 0 || Some(pid) == self.pmt_pid {
            if !start { return Ok(()); }
            let Some(section) = body.first().and_then(|&n| body.get(1 + n as usize..)) else { return Ok(()) };
            return if pid == 0 { self.pat(section); Ok(()) } else { self.pmt(section) };
        }
        let video = Some(pid) == self.video_pid;
        if !video && Some(pid) != self.audio_pid { return Ok(()); }
        let pes = if video { &mut self.video_pes } else { &mut self.audio_pes };
        let mut done = None;
        if start {
            if pes.open { done = Some(std::mem::take(&mut pes.buf)); }
            pes.buf.clear();
            pes.open = true;
        }
        if !pes.open { return Ok(()); }
        pes.buf.extend_from_slice(body);
        if pes.buf.len() > 32 * 1024 * 1024 { return Err("a frame that never ends".into()); }
        // sound says how long it is, so it needn't wait for the next one
        let len = if pes.buf.len() >= 6 { u16::from_be_bytes([pes.buf[4], pes.buf[5]]) as usize } else { 0 };
        let whole = if len > 0 && pes.buf.len() >= 6 + len {
            pes.open = false;
            pes.buf.truncate(6 + len);
            Some(std::mem::take(&mut pes.buf))
        } else { None };
        for b in [done, whole].into_iter().flatten() {
            if video { self.video_frame(&b, out)?; } else { self.audio_frames(&b, out)?; }
        }
        Ok(())
    }

    fn pat(&mut self, s: &[u8]) {
        let Some(&[id, a, b]) = s.first_chunk::<3>() else { return };
        let end = (3 + (((a & 0xf) as usize) << 8 | b as usize)).min(s.len()).saturating_sub(4);
        if id != 0 || end < 8 { return; }
        for e in s[8..end].chunks_exact(4) {
            if e[0] != 0 || e[1] != 0 { self.pmt_pid = Some(u16::from_be_bytes([e[2] & 0x1f, e[3]])); return; }
        }
    }

    fn pmt(&mut self, s: &[u8]) -> Result<(), String> {
        let Some(&[id, a, b]) = s.first_chunk::<3>() else { return Ok(()) };
        let end = (3 + (((a & 0xf) as usize) << 8 | b as usize)).min(s.len()).saturating_sub(4);
        if id != 2 || end < 12 { return Ok(()); }
        let mut i = 12 + (((s[10] & 0xf) as usize) << 8 | s[11] as usize);
        let (mut video, mut audio) = (None, None);
        while i + 5 <= end {
            let pid = u16::from_be_bytes([s[i + 1] & 0x1f, s[i + 2]]);
            match s[i] {
                0x1b => { video.get_or_insert(pid); }
                0x0f => { audio.get_or_insert(pid); }
                0x24 | 0x01 | 0x02 | 0x10 => return Err("video that isn't H.264".into()),
                0x03 | 0x04 | 0x11 | 0x81 | 0x87 => return Err("sound that isn't AAC".into()),
                _ => {}
            }
            i += 5 + (((s[i + 3] & 0xf) as usize) << 8 | s[i + 4] as usize);
        }
        if audio.is_none() { return Err("no sound".into()); }
        if self.started && video.is_some() != self.video_pid.is_some() { return Err("the stream changed its tracks".into()); }
        if video != self.video_pid { self.video_pid = video; self.video_pes = Pes::default(); }
        if audio != self.audio_pid { self.audio_pid = audio; self.audio_pes = Pes::default(); self.adts.clear(); }
        Ok(())
    }

    // (pts, dts, what's inside)
    fn pes(b: &[u8]) -> Option<(Option<(i64, i64)>, &[u8])> {
        if b.len() < 9 || b[..3] != [0, 0, 1] { return None; }
        let time = |o: usize| -> Option<i64> {
            let t = b.get(o..o + 5)?;
            Some((((t[0] >> 1) & 7) as i64) << 30 | (t[1] as i64) << 22 | ((t[2] >> 1) as i64) << 15 | (t[3] as i64) << 7 | (t[4] >> 1) as i64)
        };
        let t = match b[7] >> 6 { 2 => time(9).map(|p| (p, p)), 3 => Some((time(9)?, time(14)?)), _ => None };
        Some((t, b.get(9 + b[8] as usize..)?))
    }

    // a time on one of the tracks, moved onto the output's timeline. after a jump (ads cut out, a restarted
    // stream) it goes on from where the output is; the other track then follows by the same amount
    fn place(clock: &mut Clock, other: &Clock, raw: i64) -> i64 {
        let t = clock.unwrap(raw);
        if let Some(e) = clock.expect {
            if (t + clock.offset - e).abs() > JUMP {
                clock.offset = if other.expect.is_some() && (t + other.offset - e).abs() <= JUMP {
                    other.offset
                } else {
                    e.max(other.expect.unwrap_or(e)) - t
                };
            }
        }
        t + clock.offset
    }

    fn video_frame(&mut self, b: &[u8], out: &mut Vec<u8>) -> Result<(), String> {
        let Some((Some((pts, dts)), es)) = Self::pes(b) else { return Ok(()) };
        let mut data = Vec::with_capacity(es.len() + 16);
        let (mut sync, mut picture) = (false, false);
        for n in nals(es) {
            match n[0] & 31 {
                1..=4 => picture = true,
                5 => { picture = true; sync = true; }
                6 => sync |= has_recovery_point(n),
                7 if !self.started => self.sps = n.to_vec(),
                8 if !self.started => self.pps = n.to_vec(),
                9 | 12 => continue, // separators and padding
                _ => {}
            }
            p32(&mut data, n.len() as u32);
            data.extend_from_slice(n);
        }
        if !picture { return Ok(()); }
        let mut at = Self::place(&mut self.video_clock, &self.audio_clock, dts);
        let pts = at + pts - dts;
        if let Some(h) = &self.held { at = at.max(h.dts + 1); }
        self.video_clock.expect = Some(at + 1500);
        // nothing can be shown before the first keyframe
        if self.held.is_none() && self.video.is_empty() && !self.started && (!sync || self.sps.is_empty() || self.pps.is_empty()) { return Ok(()); }
        if let Some(h) = self.held.replace(Frame { dts: at, pts, sync, data }) {
            let len = (at - h.dts) as u32;
            self.video.push((h, len));
        }
        if !self.started { return self.begin(out); }
        let waiting: i64 = self.video.iter().map(|v| v.1 as i64).sum();
        if waiting >= FRAGMENT || (sync && !self.video.is_empty()) { self.fragment(out); }
        Ok(())
    }

    fn audio_frames(&mut self, b: &[u8], out: &mut Vec<u8>) -> Result<(), String> {
        let Some((time, es)) = Self::pes(b) else { return Ok(()) };
        let mut buf = std::mem::take(&mut self.adts);
        // the time given is of the first frame that starts in this packet, not of the rest of an older one
        let carried = buf.len();
        buf.extend_from_slice(es);
        let mut time = time.map(|t| Self::place(&mut self.audio_clock, &self.video_clock, t.0));
        let mut i = 0;
        while i + 7 <= buf.len() {
            let h = &buf[i..];
            if h[0] != 0xff || h[1] & 0xf6 != 0xf0 { i += 1; continue; }
            let len = ((h[3] & 3) as usize) << 11 | (h[4] as usize) << 3 | (h[5] >> 5) as usize;
            let head = if h[1] & 1 == 0 { 9 } else { 7 };
            if len <= head { i += 1; continue; }
            if i + len > buf.len() { break; }
            let kind = Aac { object: (h[2] >> 6) + 1, rate_index: (h[2] >> 2) & 15, channels: (h[2] & 1) << 2 | h[3] >> 6 };
            if kind.rate_index as usize >= RATES.len() || (kind.channels == 0 && !self.started) {
                if self.started { i += 1; continue; }
                return Err("an unusual kind of AAC".into());
            }
            let rate = self.aac.get_or_insert(kind).rate() as i64;
            let at = if i >= carried { time.take() } else { None };
            let at = at.or(self.audio_clock.expect);
            if let Some(at) = at {
                self.audio_clock.expect = Some(at + 1024 * HZ / rate);
                self.sound(at, h[head..len].to_vec());
            }
            i += len;
        }
        buf.drain(..i);
        self.adts = buf;
        if !self.started { return self.begin(out); }
        // sound alone (the "Audio only" quality) has no video to go with
        if self.video_pid.is_none() && self.audio.len() as i64 * 1024 >= self.rate() / 2 { self.fragment(out); }
        Ok(())
    }

    fn rate(&self) -> i64 { self.aac.as_ref().map_or(48000, |a| a.rate()) as i64 }

    fn sound(&mut self, at: i64, data: Vec<u8>) {
        if !self.started { self.audio.push((at, data)); return; }
        let pos = (at - self.base) * self.rate() / HZ;
        let next = self.audio_next.unwrap_or(pos);
        // times are rounded a little, which isn't a gap. anything more is, and the sound has to move with it or it
        // stays that far off the picture from then on
        let slack = self.rate() * 3 / 1000;
        if pos > next + slack {
            self.audio_moves += 1;
        } else if pos <= next - 1024 {
            // a whole frame too much sound
            self.audio_moves += 1;
            return;
        }
        let pos = if pos > next + slack { pos } else { next };
        self.audio.push((pos, data));
        self.audio_next = Some(pos + 1024);
    }

    // everything needed to describe the stream is known: write the description, and what's waiting
    fn begin(&mut self, out: &mut Vec<u8>) -> Result<(), String> {
        let (Some(aac), Some(first)) = (self.aac.clone(), self.audio.first().map(|a| a.0)) else {
            // video for three seconds and still no sound
            let waited = self.video.iter().map(|v| v.1 as i64).sum::<i64>();
            return if waited > 3 * HZ { Err("no sound in the stream".into()) } else { Ok(()) };
        };
        let sps = if self.video_pid.is_some() {
            let Some(v) = self.video.first().map(|v| &v.0).or(self.held.as_ref()) else { return Ok(()) };
            self.base = first.min(v.dts);
            Some(parse_sps(&self.sps).ok_or("video that can't be described")?)
        } else {
            self.base = first;
            None
        };
        self.size = sps;
        if self.batches.is_none() { self.head(sps, &aac, out); }
        self.started = true;
        for (at, data) in std::mem::take(&mut self.audio) { self.sound(at, data); }
        Ok(())
    }

    fn head(&self, sps: Option<Sps>, aac: &Aac, out: &mut Vec<u8>) {
        bx(out, b"ftyp", |o| { o.extend_from_slice(b"iso5"); p32(o, 512); o.extend_from_slice(b"iso5iso6mp41"); });
        bx(out, b"moov", |o| {
            bx(o, b"mvhd", |o| { zeros(o, 12); p32(o, 1000); p32(o, 0); p32(o, 0x10000); p16(o, 0x100); zeros(o, 10); matrix(o); zeros(o, 24); p32(o, 3); });
            if let Some(v) = sps {
                track(o, 1, HZ as u32, Some((v.width, v.height)), |o| self.video_entry(v, o));
            }
            track(o, 2, aac.rate(), None, |o| audio_entry(aac, o));
            bx(o, b"mvex", |o| {
                if sps.is_some() { bx(o, b"trex", |o| { p32(o, 0); p32(o, 1); p32(o, 1); zeros(o, 12); }); }
                bx(o, b"trex", |o| { p32(o, 0); p32(o, 2); p32(o, 1); p32(o, 1024); p32(o, 0); p32(o, 0x0200_0000); });
            });
        });
    }

    fn video_entry(&self, v: Sps, o: &mut Vec<u8>) {
        bx(o, b"avc1", |o| {
            zeros(o, 6); p16(o, 1); zeros(o, 16); p16(o, v.width as u16); p16(o, v.height as u16);
            p32(o, 0x480000); p32(o, 0x480000); p32(o, 0); p16(o, 1); zeros(o, 32); p16(o, 24); p16(o, 0xffff);
            bx(o, b"avcC", |o| {
                o.extend_from_slice(&[1, self.sps[1], self.sps[2], self.sps[3], 0xff, 0xe1]);
                p16(o, self.sps.len() as u16); o.extend_from_slice(&self.sps);
                o.push(1);
                p16(o, self.pps.len() as u16); o.extend_from_slice(&self.pps);
                if !matches!(self.sps[1], 66 | 77 | 88) {
                    o.extend_from_slice(&[0xfc | v.chroma, 0xf8 | v.luma_depth, 0xf8 | v.chroma_depth, 0]);
                }
            });
        });
    }

    fn fragment(&mut self, out: &mut Vec<u8>) {
        let video = std::mem::take(&mut self.video);
        let audio = std::mem::take(&mut self.audio);
        if video.is_empty() && audio.is_empty() { return; }
        self.written = match video.last() {
            Some((f, len)) => f.dts + *len as i64 - self.base,
            None if self.video_pid.is_none() => self.audio_next.unwrap_or(0) * HZ / self.rate(),
            None => self.written,
        };
        if let Some(b) = &mut self.batches { b.push(Batch { video, audio }); return; }
        // somewhere a player can start
        if video.first().map_or(self.video_pid.is_none(), |v| v.0.sync) {
            bx(out, b"styp", |o| { o.extend_from_slice(b"msdh"); p32(o, 0); o.extend_from_slice(b"msdhmsix"); });
        }
        self.seq += 1;
        let moof = out.len();
        let mut offsets = Vec::new();
        bx(out, b"moof", |o| {
            bx(o, b"mfhd", |o| { p32(o, 0); p32(o, self.seq); });
            if let Some((first, _)) = video.first() {
                bx(o, b"traf", |o| {
                    bx(o, b"tfhd", |o| { p32(o, 0x020000); p32(o, 1); });
                    bx(o, b"tfdt", |o| { p32(o, 0x0100_0000); p64(o, (first.dts - self.base).max(0) as u64); });
                    bx(o, b"trun", |o| {
                        p32(o, 0x0100_0f01); p32(o, video.len() as u32); offsets.push(o.len()); p32(o, 0);
                        for (f, len) in &video {
                            p32(o, *len); p32(o, f.data.len() as u32);
                            p32(o, if f.sync { 0x0200_0000 } else { 0x0101_0000 });
                            p32(o, (f.pts - f.dts) as i32 as u32);
                        }
                    });
                });
            }
            if !audio.is_empty() {
                bx(o, b"traf", |o| {
                    bx(o, b"tfhd", |o| { p32(o, 0x020000); p32(o, 2); });
                    bx(o, b"tfdt", |o| { p32(o, 0x0100_0000); p64(o, audio[0].0.max(0) as u64); });
                    bx(o, b"trun", |o| {
                        p32(o, 0x301); p32(o, audio.len() as u32); offsets.push(o.len()); p32(o, 0);
                        for (i, (at, d)) in audio.iter().enumerate() {
                            p32(o, audio.get(i + 1).map_or(1024, |n| (n.0 - at) as u32));
                            p32(o, d.len() as u32);
                        }
                    });
                });
            }
        });
        let mut data = out.len() + 8 - moof;
        let mut at = offsets.into_iter();
        if !video.is_empty() {
            if let Some(p) = at.next() { out[p..p + 4].copy_from_slice(&(data as u32).to_be_bytes()); }
            data += video.iter().map(|v| v.0.data.len()).sum::<usize>();
        }
        if let Some(p) = at.next() { out[p..p + 4].copy_from_slice(&(data as u32).to_be_bytes()); }
        bx(out, b"mdat", |o| {
            for (f, _) in &video { o.extend_from_slice(&f.data); }
            for (_, d) in &audio { o.extend_from_slice(d); }
        });
    }
}

fn audio_entry(aac: &Aac, o: &mut Vec<u8>) {
    bx(o, b"mp4a", |o| {
        let channels = if aac.channels == 7 { 8 } else { aac.channels as u16 };
        zeros(o, 6); p16(o, 1); zeros(o, 8); p16(o, channels); p16(o, 16); p32(o, 0); p32(o, aac.rate() << 16);
        bx(o, b"esds", |o| {
            p32(o, 0);
            let config = [aac.object << 3 | aac.rate_index >> 1, (aac.rate_index & 1) << 7 | aac.channels << 3];
            o.extend_from_slice(&[3, 25, 0, 2, 0, 4, 17, 0x40, 0x15, 0, 0, 0]);
            zeros(o, 8);
            o.extend_from_slice(&[5, 2, config[0], config[1], 6, 1, 2]);
        });
    });
}

fn track(o: &mut Vec<u8>, id: u32, scale: u32, size: Option<(u32, u32)>, entry: impl FnOnce(&mut Vec<u8>)) {
    bx(o, b"trak", |o| {
        bx(o, b"tkhd", |o| {
            p32(o, 3); zeros(o, 8); p32(o, id); zeros(o, 16); p16(o, 0); p16(o, 0); p16(o, if size.is_some() { 0 } else { 0x100 }); p16(o, 0);
            matrix(o);
            let (w, h) = size.unwrap_or((0, 0));
            p32(o, w << 16); p32(o, h << 16);
        });
        bx(o, b"mdia", |o| {
            bx(o, b"mdhd", |o| { zeros(o, 12); p32(o, scale); p32(o, 0); p16(o, 0x55c4); p16(o, 0); });
            bx(o, b"hdlr", |o| { zeros(o, 8); o.extend_from_slice(if size.is_some() { b"vide" } else { b"soun" }); zeros(o, 13); });
            bx(o, b"minf", |o| {
                if size.is_some() { bx(o, b"vmhd", |o| { p32(o, 1); zeros(o, 8); }); } else { bx(o, b"smhd", |o| zeros(o, 8)); }
                bx(o, b"dinf", |o| bx(o, b"dref", |o| { p32(o, 0); p32(o, 1); bx(o, b"url ", |o| p32(o, 1)); }));
                bx(o, b"stbl", |o| {
                    bx(o, b"stsd", |o| { p32(o, 0); p32(o, 1); entry(o); });
                    bx(o, b"stts", |o| zeros(o, 8));
                    bx(o, b"stsc", |o| zeros(o, 8));
                    bx(o, b"stsz", |o| zeros(o, 12));
                    bx(o, b"stco", |o| zeros(o, 8));
                });
            });
        });
    });
}

// ---- running it ----

type Input = Box<dyn AsyncRead + Unpin + Send + 'static>;

// reads until the first video (or sound) is ready to play, then goes on in the background. when it can't: the
// reason, with everything read so far and the rest of the stream, for ffmpeg
pub(crate) async fn start(
    probe: Vec<u8>,
    mut input: Input,
    info: Arc<crate::native_live::SourceInfo>,
) -> Result<(Vec<u8>, DuplexStream, crate::native_live::Loader), (String, Vec<u8>, Input)> {
    let mut m = Remuxer::new();
    let mut out = Vec::new();
    let mut raw = probe;
    let mut fed = 0;
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(12);
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        if let Err(e) = m.feed(&raw[fed..], &mut out) { return Err((e, raw, input)); }
        fed = raw.len();
        if m.seq > 0 { break; }
        if fed > 24 * 1024 * 1024 { return Err(("nothing playable in it".into(), raw, input)); }
        match tokio::time::timeout_at(deadline, input.read(&mut buf)).await {
            Ok(Ok(n)) if n > 0 => raw.extend_from_slice(&buf[..n]),
            Ok(_) => return Err(("it ended before any video".into(), raw, input)),
            Err(_) => return Err(("no video in time".into(), raw, input)),
        }
    }
    drop(raw);
    info.set_written(m.written);
    info.set_audio_moves(m.audio_moves);
    let (mut tx, rx) = tokio::io::duplex(crate::native_live::PIPE);
    let task = tokio::spawn(async move {
        loop {
            let n = match input.read(&mut buf).await { Ok(n) => n, Err(_) => 0 };
            let mut out = Vec::new();
            let r = if n == 0 { m.finish(&mut out) } else { m.feed(&buf[..n], &mut out) };
            if !out.is_empty() {
                info.set_written(m.written);
                info.set_audio_moves(m.audio_moves);
                if tx.write_all(&out).await.is_err() { return; }
            }
            if let Err(e) = r { eprintln!("[ts_remux] {e}, ending"); return; }
            if n == 0 { return; }
        }
    });
    Ok((out, rx, crate::native_live::Loader::new(&task)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_nal_units() {
        assert_eq!(nals(&[0, 0, 0, 1, 9, 16, 0, 0, 1, 0x67, 1, 2, 0, 0, 0, 1, 0x65, 5]), [&[9u8, 16][..], &[0x67, 1, 2], &[0x65, 5]]);
        assert!(nals(&[]).is_empty());
        assert!(nals(&[1, 2, 3]).is_empty());
    }

    // whatever arrives, it never panics
    #[test]
    fn survives_garbage() {
        let mut x = 1u32;
        let mut rnd = || { x ^= x << 13; x ^= x >> 17; x ^= x << 5; x };
        for _ in 0..300 {
            let mut m = Remuxer::new();
            m.video_pid = Some(0x100);
            m.audio_pid = Some(0x101);
            m.pmt_pid = Some(0x20);
            m.started = rnd() % 2 == 0;
            let mut b = Vec::new();
            for _ in 0..60 {
                let mut p: Vec<u8> = (0..188).map(|_| rnd() as u8).collect();
                p[0] = 0x47;
                let pid = [0u16, 0x20, 0x100, 0x100, 0x101][rnd() as usize % 5];
                p[1] = (pid >> 8) as u8 | if rnd() % 3 == 0 { 0x40 } else { 0 };
                p[2] = pid as u8;
                p[3] = 0x10 | if rnd() % 4 == 0 { 0x20 } else { 0 };
                if rnd() % 2 == 0 { p[4..13].copy_from_slice(&[0, 0, 1, 0xe0, 0, 0, 0x80, 0xc0, 10]); }
                if rnd() % 2 == 0 { p[23..28].copy_from_slice(&[0, 0, 1, 0x67, 100]); }
                b.extend(p);
            }
            let mut out = Vec::new();
            let _ = m.feed(&b, &mut out);
            let _ = m.finish(&mut out);
            let nal: Vec<u8> = (0..40).map(|_| rnd() as u8).collect();
            parse_sps(&nal);
            has_recovery_point(&nal);
        }
    }

    // real streams, made with ffmpeg and compared with what ffmpeg makes of them (scripts outside the repo):
    // TS_IN=in.ts TS_OUT=out.mp4 cargo test remux_a_file -- --ignored
    #[test]
    #[ignore]
    fn remux_a_file() {
        let (Ok(i), Ok(o)) = (std::env::var("TS_IN"), std::env::var("TS_OUT")) else { return };
        let (mut m, mut out) = (Remuxer::new(), Vec::new());
        for c in std::fs::read(i).unwrap().chunks(5000) { m.feed(c, &mut out).unwrap(); }
        m.finish(&mut out).unwrap();
        std::fs::write(o, out).unwrap();
        println!("written {} s in {} fragments", m.written as f64 / HZ as f64, m.seq);
    }
}
