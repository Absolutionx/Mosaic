// saves a recording as an ordinary MP4 (or M4A) without ffmpeg (downloads.rs): takes the pieces of a VOD, as
// MPEG-TS or fragmented MP4, and writes one file with one index. nothing is re-encoded.
//
// the index goes in front, like ffmpeg's +faststart, so the file opens at once anywhere: room for it is left when
// the file is started, from how long the recording is. if that's ever too little, it goes at the end, which every
// player reads too.

use crate::ts_remux::{bx, matrix, p16, p32, p64, zeros, Batch, Remuxer};
use std::io::{Seek, SeekFrom, Write};

// one frame (or sound frame) on its way into the file. times are in the track's own clock, from the start
pub(crate) struct Piece { pub track: usize, pub dts: i64, pub cts: i32, pub sync: bool, pub dur: u32, pub data: Vec<u8> }

#[derive(Clone)]
pub(crate) struct TrackInfo { pub video: bool, pub scale: u32, pub width: u32, pub height: u32, pub stsd: Vec<u8> }

struct Track { info: TrackInfo, dts: Vec<i64>, cts: Vec<i32>, size: Vec<u32>, sync: Vec<u32>, chunks: Vec<(u64, u32)>, last: u32 }

pub(crate) struct Mp4File { out: std::io::BufWriter<std::fs::File>, pos: u64, room: u64, tracks: Vec<Track> }

const FTYP: u64 = 32;

impl Mp4File {
    // room: how much to leave for the index
    pub(crate) fn create(path: &std::path::Path, tracks: Vec<TrackInfo>, room: u64) -> std::io::Result<Mp4File> {
        let m4a = !tracks.iter().any(|t| t.video);
        let mut out = std::io::BufWriter::with_capacity(1 << 20, std::fs::OpenOptions::new().write(true).truncate(true).create(true).open(path)?);
        let mut head = Vec::new();
        bx(&mut head, b"ftyp", |o| {
            o.extend_from_slice(if m4a { b"M4A " } else { b"isom" });
            p32(o, 512);
            o.extend_from_slice(if m4a { b"M4A isommp42iso2" } else { b"isomiso2avc1mp41" });
        });
        let room = room.max(1024);
        p32(&mut head, room as u32);
        head.extend_from_slice(b"free");
        out.write_all(&head)?;
        out.seek(SeekFrom::Start(FTYP + room))?;
        // its size is filled in at the end
        let mut mdat = Vec::new();
        p32(&mut mdat, 1);
        mdat.extend_from_slice(b"mdat");
        p64(&mut mdat, 16);
        out.write_all(&mdat)?;
        Ok(Mp4File {
            out, pos: FTYP + room + 16, room,
            tracks: tracks.into_iter().map(|info| Track { info, dts: vec![], cts: vec![], size: vec![], sync: vec![], chunks: vec![], last: 0 }).collect(),
        })
    }

    pub(crate) fn write(&mut self, pieces: &[Piece]) -> std::io::Result<()> {
        let mut open: Option<usize> = None;
        for p in pieces {
            let Some(t) = self.tracks.get_mut(p.track) else { continue };
            // an index can't go back in time
            let dts = t.dts.last().map_or(p.dts, |l| p.dts.max(l + 1));
            if p.sync { t.sync.push(t.dts.len() as u32 + 1); }
            t.dts.push(dts);
            t.cts.push(p.cts);
            t.size.push(p.data.len() as u32);
            t.last = p.dur;
            if open == Some(p.track) { if let Some(c) = t.chunks.last_mut() { c.1 += 1; } } else { t.chunks.push((self.pos, 1)); }
            open = Some(p.track);
            self.out.write_all(&p.data)?;
            self.pos += p.data.len() as u64;
        }
        Ok(())
    }

    pub(crate) fn finish(mut self) -> std::io::Result<()> {
        let moov = self.index();
        let mdat_at = FTYP + self.room;
        let end = self.pos;
        let n = moov.len() as u64;
        if n == self.room || n + 8 <= self.room {
            self.out.seek(SeekFrom::Start(FTYP))?;
            self.out.write_all(&moov)?;
            if n < self.room {
                self.out.write_all(&((self.room - n) as u32).to_be_bytes())?;
                self.out.write_all(b"free")?;
            }
        } else {
            self.out.write_all(&moov)?;
        }
        self.out.seek(SeekFrom::Start(mdat_at + 8))?;
        self.out.write_all(&(end - mdat_at).to_be_bytes())?;
        self.out.flush()?;
        self.out.get_ref().sync_all()
    }

    fn index(&self) -> Vec<u8> {
        const MS: i64 = 1000;
        // when each track is first seen or heard, so one that starts later still does
        let begins = |t: &Track| (t.dts.first().copied().unwrap_or(0) + t.cts.first().copied().unwrap_or(0) as i64) * MS / t.info.scale as i64;
        let used = || self.tracks.iter().filter(|t| !t.dts.is_empty());
        let zero = used().map(begins).min().unwrap_or(0);
        let length = |t: &Track| t.dts.last().copied().unwrap_or(0) - t.dts.first().copied().unwrap_or(0) + t.last as i64;
        let total = used().map(|t| begins(t) - zero + (length(t) * MS + t.info.scale as i64 - 1) / t.info.scale as i64).max().unwrap_or(0) as u64;
        let mut out = Vec::new();
        bx(&mut out, b"moov", |o| {
            bx(o, b"mvhd", |o| { p32(o, 0x0100_0000); zeros(o, 16); p32(o, MS as u32); p64(o, total); p32(o, 0x10000); p16(o, 0x100); zeros(o, 10); matrix(o); zeros(o, 24); p32(o, self.tracks.len() as u32 + 1); });
            for (i, t) in self.tracks.iter().enumerate().filter(|(_, t)| !t.dts.is_empty()) {
                // a frame longer, and rounded up: a hair too short, and players leave the last one out
                let shown = (((length(t) + if t.info.video { t.last as i64 } else { 0 }) * MS + t.info.scale as i64 - 1) / t.info.scale as i64) as u64;
                let late = (begins(t) - zero) as u64;
                bx(o, b"trak", |o| {
                    bx(o, b"tkhd", |o| {
                        p32(o, 0x0100_0003); zeros(o, 16); p32(o, i as u32 + 1); p32(o, 0); p64(o, late + shown); zeros(o, 8);
                        p16(o, 0); p16(o, if t.info.video { 0 } else { 1 }); p16(o, if t.info.video { 0 } else { 0x100 }); p16(o, 0);
                        matrix(o); p32(o, t.info.width << 16); p32(o, t.info.height << 16);
                    });
                    bx(o, b"edts", |o| bx(o, b"elst", |o| {
                        p32(o, 0x0100_0000); p32(o, if late > 0 { 2 } else { 1 });
                        if late > 0 { p64(o, late); p64(o, u64::MAX); p32(o, 0x10000); }
                        p64(o, shown); p64(o, t.cts[0].max(0) as u64); p32(o, 0x10000);
                    }));
                    bx(o, b"mdia", |o| {
                        bx(o, b"mdhd", |o| { p32(o, 0x0100_0000); zeros(o, 16); p32(o, t.info.scale); p64(o, length(t) as u64); p16(o, 0x55c4); p16(o, 0); });
                        bx(o, b"hdlr", |o| { zeros(o, 8); o.extend_from_slice(if t.info.video { b"vide" } else { b"soun" }); zeros(o, 13); });
                        bx(o, b"minf", |o| {
                            if t.info.video { bx(o, b"vmhd", |o| { p32(o, 1); zeros(o, 8); }); } else { bx(o, b"smhd", |o| zeros(o, 8)); }
                            bx(o, b"dinf", |o| bx(o, b"dref", |o| { p32(o, 0); p32(o, 1); bx(o, b"url ", |o| p32(o, 1)); }));
                            bx(o, b"stbl", |o| self.table(o, t));
                        });
                    });
                });
            }
        });
        out
    }

    fn table(&self, o: &mut Vec<u8>, t: &Track) {
        // (value, how many in a row)
        fn runs(it: impl Iterator<Item = u32>) -> Vec<(u32, u32)> {
            let mut r: Vec<(u32, u32)> = Vec::new();
            for v in it {
                match r.last_mut() { Some(l) if l.0 == v => l.1 += 1, _ => r.push((v, 1)) }
            }
            r
        }
        bx(o, b"stsd", |o| o.extend_from_slice(&t.info.stsd));
        let lengths = runs(t.dts.windows(2).map(|w| (w[1] - w[0]) as u32).chain([t.last]));
        bx(o, b"stts", |o| { p32(o, 0); p32(o, lengths.len() as u32); for (v, n) in lengths { p32(o, n); p32(o, v); } });
        if t.cts.iter().any(|&c| c != 0) {
            let r = runs(t.cts.iter().map(|&c| c as u32));
            bx(o, b"ctts", |o| {
                p32(o, if t.cts.iter().any(|&c| c < 0) { 0x0100_0000 } else { 0 });
                p32(o, r.len() as u32);
                for (v, n) in r { p32(o, n); p32(o, v); }
            });
        }
        if t.sync.len() < t.dts.len() {
            bx(o, b"stss", |o| { p32(o, 0); p32(o, t.sync.len() as u32); for s in &t.sync { p32(o, *s); } });
        }
        let mut groups: Vec<(u32, u32)> = Vec::new();
        for (i, c) in t.chunks.iter().enumerate() {
            if groups.last().map(|g| g.1) != Some(c.1) { groups.push((i as u32 + 1, c.1)); }
        }
        bx(o, b"stsc", |o| { p32(o, 0); p32(o, groups.len() as u32); for (i, n) in groups { p32(o, i); p32(o, n); p32(o, 1); } });
        bx(o, b"stsz", |o| { p32(o, 0); p32(o, 0); p32(o, t.size.len() as u32); for s in &t.size { p32(o, *s); } });
        bx(o, b"co64", |o| { p32(o, 0); p32(o, t.chunks.len() as u32); for c in &t.chunks { p64(o, c.0); } });
    }
}

// ---- reading the pieces ----

fn boxes(b: &[u8]) -> impl Iterator<Item = (&[u8], &[u8], usize)> {
    let mut at = 0;
    std::iter::from_fn(move || {
        let n = u32::from_be_bytes(b.get(at..at + 4)?.try_into().ok()?) as usize;
        let (head, n) = if n == 1 { (16, u64::from_be_bytes(b.get(at + 8..at + 16)?.try_into().ok()?) as usize) } else { (8, if n == 0 { b.len() - at } else { n }) };
        if n < head { return None; }
        let end = at.checked_add(n)?.min(b.len());
        let r = (b.get(at + 4..at + 8)?, b.get(at + head..end)?, at);
        at = end;
        Some(r)
    })
}
fn find<'a>(b: &'a [u8], path: &[&[u8; 4]]) -> Option<&'a [u8]> {
    path.iter().try_fold(b, |b, k| boxes(b).find(|x| x.0 == k.as_slice()).map(|x| x.1))
}
fn r32(b: &[u8], at: usize) -> Option<u32> { Some(u32::from_be_bytes(b.get(at..at + 4)?.try_into().ok()?)) }
fn r64(b: &[u8], at: usize) -> Option<u64> { Some(u64::from_be_bytes(b.get(at..at + 8)?.try_into().ok()?)) }

pub(crate) struct FragTrack { id: u32, info: TrackInfo, defaults: (u32, u32, u32), zero: Option<i64>, shift: i64, next: i64 }

pub(crate) enum Source { Ts(Box<Remuxer>), Mp4 { tracks: Vec<FragTrack>, zero: Option<f64> } }

impl Source {
    // init: the separate description fMP4 comes with
    pub(crate) fn new(init: Option<&[u8]>) -> Result<Source, String> {
        let Some(init) = init else { return Ok(Source::Ts(Box::new(Remuxer::collecting()))) };
        let moov = find(init, &[b"moov"]).ok_or("no description")?;
        let mut tracks = Vec::new();
        for (kind, trak, _) in boxes(moov) {
            if kind != b"trak" { continue; }
            let read = || -> Option<FragTrack> {
                let tkhd = find(trak, &[b"tkhd"])?;
                let v1 = *tkhd.first()? == 1;
                let id = r32(tkhd, if v1 { 20 } else { 12 })?;
                let size = if v1 { 88 } else { 76 };
                let mdhd = find(trak, &[b"mdia", b"mdhd"])?;
                let scale = r32(mdhd, if *mdhd.first()? == 1 { 20 } else { 12 })?;
                let video = match find(trak, &[b"mdia", b"hdlr"])?.get(8..12)? { b"vide" => true, b"soun" => false, _ => return None };
                let stsd = find(trak, &[b"mdia", b"minf", b"stbl", b"stsd"])?.to_vec();
                let trex = find(moov, &[b"mvex"]).and_then(|m| boxes(m).find(|x| x.0 == b"trex" && r32(x.1, 4) == Some(id)).map(|x| x.1));
                let d = |o| trex.and_then(|t| r32(t, o)).unwrap_or(0);
                if scale == 0 { return None; }
                Some(FragTrack {
                    id, defaults: (d(12), d(16), d(20)), zero: None, shift: 0, next: 0,
                    info: TrackInfo { video, scale, width: r32(tkhd, size)? >> 16, height: r32(tkhd, size + 4)? >> 16, stsd },
                })
            };
            if let Some(t) = read() { tracks.push(t); }
        }
        if tracks.is_empty() { return Err("nothing to save in it".into()); }
        Ok(Source::Mp4 { tracks, zero: None })
    }

    pub(crate) fn tracks(&self) -> Option<Vec<TrackInfo>> {
        match self {
            Source::Ts(m) => m.tracks(),
            Source::Mp4 { tracks, .. } => Some(tracks.iter().map(|t| t.info.clone()).collect()),
        }
    }

    // everything in one piece of the recording, in the order it should go in the file
    pub(crate) fn read(&mut self, b: &[u8]) -> Result<Vec<Piece>, String> {
        match self {
            Source::Ts(m) => { m.feed(b, &mut Vec::new())?; Ok(Self::ts_pieces(m)) }
            Source::Mp4 { tracks, zero } => Ok(Self::fragments(b, tracks, zero)),
        }
    }
    pub(crate) fn end(&mut self) -> Result<Vec<Piece>, String> {
        match self {
            Source::Ts(m) => { m.finish(&mut Vec::new())?; Ok(Self::ts_pieces(m)) }
            Source::Mp4 { .. } => Ok(Vec::new()),
        }
    }

    fn ts_pieces(m: &mut Remuxer) -> Vec<Piece> {
        let base = m.base();
        let sound = usize::from(m.has_video());
        let mut out = Vec::new();
        for Batch { video, audio } in m.take_batches() {
            for (f, dur) in video {
                out.push(Piece { track: 0, dts: f.dts - base, cts: (f.pts - f.dts) as i32, sync: f.sync, dur, data: f.data });
            }
            for (at, data) in audio { out.push(Piece { track: sound, dts: at, cts: 0, sync: true, dur: 1024, data }); }
        }
        out
    }

    fn fragments(b: &[u8], tracks: &mut [FragTrack], zero: &mut Option<f64>) -> Vec<Piece> {
        let mut out = Vec::new();
        for (_, moof, at) in boxes(b).filter(|x| x.0 == b"moof") {
            for (_, traf, _) in boxes(moof).filter(|x| x.0 == b"traf") {
                let mut read = || -> Option<()> {
                    let h = find(traf, &[b"tfhd"])?;
                    let flags = r32(h, 0)? & 0xff_ffff;
                    let id = r32(h, 4)?;
                    let (n, t) = tracks.iter_mut().enumerate().find(|t| t.1.id == id)?;
                    let mut p = 8;
                    let mut next = |bit: u32, size: usize| -> Option<usize> { if flags & bit == 0 { None } else { p += size; Some(p - size) } };
                    let base = match next(1, 8) { Some(o) => r64(h, o)? as usize, None => at };
                    next(2, 4);
                    let dur = match next(8, 4) { Some(o) => r32(h, o)?, None => t.defaults.0 };
                    let size = match next(16, 4) { Some(o) => r32(h, o)?, None => t.defaults.1 };
                    let flag = match next(32, 4) { Some(o) => r32(h, o)?, None => t.defaults.2 };
                    let d = find(traf, &[b"tfdt"])?;
                    let start = if *d.first()? == 1 { r64(d, 4)? as i64 } else { r32(d, 4)? as i64 };
                    let scale = t.info.scale as i64;
                    // both tracks count from the same moment
                    let from = *zero.get_or_insert(start as f64 / scale as f64);
                    let z = *t.zero.get_or_insert((from * scale as f64) as i64);
                    let mut dts = start - z + t.shift;
                    // another timeline: goes on from where this one is
                    if t.next > 0 && (dts - t.next).abs() > scale { t.shift += t.next - dts; dts = t.next; }
                    let mut from = base;
                    for (_, r, _) in boxes(traf).filter(|x| x.0 == b"trun") {
                        let rf = r32(r, 0)?;
                        let count = r32(r, 4)?;
                        // more frames than there are bytes for: broken
                        if count as usize > b.len() { return None; }
                        let mut q = 8;
                        if rf & 1 != 0 { from = base.checked_add_signed(r32(r, q)? as i32 as isize)?; q += 4; }
                        let first = if rf & 4 != 0 { q += 4; Some(r32(r, q - 4)?) } else { None };
                        for i in 0..count {
                            let mut field = |bit: u32| -> Option<Option<u32>> { if rf & bit == 0 { Some(None) } else { q += 4; Some(Some(r32(r, q - 4)?)) } };
                            let dur = field(0x100)?.unwrap_or(dur);
                            let size = field(0x200)?.unwrap_or(size) as usize;
                            let fl = field(0x400)?.or(if i == 0 { first } else { None }).unwrap_or(flag);
                            let cts = field(0x800)?.unwrap_or(0) as i32;
                            if size == 0 { return None; }
                            let data = b.get(from..from.checked_add(size)?)?.to_vec();
                            from += size;
                            out.push(Piece { track: n, dts, cts, sync: !t.info.video || fl & 0x1_0000 == 0, dur, data });
                            dts += dur as i64;
                        }
                    }
                    t.next = dts;
                    Some(())
                };
                read();
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_an_index_that_adds_up() {
        let path = std::env::temp_dir().join(format!("mosaic-mp4-{}.mp4", uuid::Uuid::new_v4().simple()));
        let info = |video| TrackInfo { video, scale: if video { 90000 } else { 48000 }, width: 64, height: 64, stsd: vec![0; 8] };
        for room in [100_000, 0] {
            let mut f = Mp4File::create(&path, vec![info(true), info(false)], room).unwrap();
            for i in 0..100i64 {
                f.write(&[
                    Piece { track: 0, dts: i * 1500, cts: 3000, sync: i % 50 == 0, dur: 1500, data: vec![1; 10 + i as usize] },
                    Piece { track: 1, dts: i * 1024, cts: 0, sync: true, dur: 1024, data: vec![2; 7] },
                ]).unwrap();
            }
            f.finish().unwrap();
            let b = std::fs::read(&path).unwrap();
            let kinds: Vec<&[u8]> = boxes(&b).map(|x| x.0).collect();
            // in front when it fits, else at the end
            if room > 0 { assert_eq!(kinds, [&b"ftyp"[..], b"moov", b"free", b"mdat"]); } else { assert_eq!(kinds, [&b"ftyp"[..], b"free", b"mdat", b"moov"]); }
            let stbl = find(&b, &[b"moov", b"trak", b"mdia", b"minf", b"stbl"]).unwrap();
            assert_eq!(r32(find(stbl, &[b"stsz"]).unwrap(), 8), Some(100));
            assert_eq!(r32(find(stbl, &[b"stss"]).unwrap(), 4), Some(2));
            // the last frame is where the index says
            let last = r64(find(stbl, &[b"co64"]).unwrap(), 8 + 99 * 8).unwrap() as usize;
            assert_eq!(&b[last..last + 109], &[1u8; 109][..]);
        }
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn odd_pieces_never_panic() {
        let mut x = 7u32;
        let mut rnd = || { x ^= x << 13; x ^= x >> 17; x ^= x << 5; x };
        for _ in 0..3000 {
            let mut b: Vec<u8> = (0..120).map(|_| if rnd() % 3 == 0 { rnd() as u8 } else { 0 }).collect();
            b[..8].copy_from_slice(&[0, 0, 0, 120, b'm', b'o', b'o', b'f']);
            b[8..16].copy_from_slice(&[0, 0, 0, 112, b't', b'r', b'a', b'f']);
            b[16..24].copy_from_slice(&[0, 0, 0, 24, b't', b'f', b'h', b'd']);
            b[31] = 1;
            b[40..48].copy_from_slice(&[0, 0, 0, 16, b't', b'f', b'd', b't']);
            b[56..64].copy_from_slice(&[0, 0, 0, 64, b't', b'r', b'u', b'n']);
            let mut t = [FragTrack { id: 1, info: TrackInfo { video: true, scale: 1000, width: 1, height: 1, stsd: vec![] }, defaults: (0, 0, 0), zero: None, shift: 0, next: 0 }];
            Source::fragments(&b, &mut t, &mut None);
            let _ = Source::new(Some(&b));
        }
    }
}
