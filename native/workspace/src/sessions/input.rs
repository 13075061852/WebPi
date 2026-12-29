//! Read-only stream snapshots. No file handle or JSONL source text survives a request.
use super::projection::Projection;
use crate::directory;
use std::{
    collections::hash_map::RandomState,
    fs::{self, File},
    hash::{BuildHasher, Hasher},
    io::{BufRead, BufReader, Read, Seek},
    path::Path,
};

const MAX_RECORD: u64 = 32 * 1024 * 1024;
const CHUNK: usize = 128 * 1024;

#[derive(PartialEq)]
pub(super) struct Stamp {
    id: [u64; 3],
    pub len: u64,
    pub mtime: i64,
    // Preserve all sub-millisecond precision, including changes with restored mtime.
    times: [i64; 4],
}

#[cfg(windows)]
fn stamp(file: &File) -> Option<Stamp> {
    use std::{ffi::c_void, os::windows::io::AsRawHandle};

    #[repr(C)]
    #[derive(Default)]
    struct BasicInfo {
        created: i64,
        accessed: i64,
        written: i64,
        changed: i64,
        attributes: u32,
    }
    #[repr(C)]
    #[derive(Default)]
    struct StandardInfo {
        allocated: i64,
        len: i64,
        links: u32,
        deleting: u8,
        directory: u8,
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetFileInformationByHandleEx(
            handle: *mut c_void,
            class: u32,
            buffer: *mut c_void,
            len: u32,
        ) -> i32;
    }
    let handle = file.as_raw_handle();
    let mut basic = BasicInfo::default();
    let mut standard = StandardInfo::default();
    // SAFETY: the borrowed handle stays live for both synchronous calls. The
    // C layouts match FileBasicInfo (0) and FileStandardInfo (1) respectively.
    let ok = unsafe {
        GetFileInformationByHandleEx(
            handle,
            0,
            (&raw mut basic).cast(),
            size_of::<BasicInfo>() as u32,
        ) != 0
            && GetFileInformationByHandleEx(
                handle,
                1,
                (&raw mut standard).cast(),
                size_of::<StandardInfo>() as u32,
            ) != 0
    };
    if !ok
        || basic.attributes & 0x400 != 0
        || standard.links != 1
        || standard.deleting != 0
        || standard.directory != 0
    {
        return None;
    }
    Some(Stamp {
        id: directory::identity(file).ok()?,
        len: standard.len.try_into().ok()?,
        mtime: ((i128::from(basic.written) - 116_444_736_000_000_000) / 10_000) as i64,
        times: [basic.created, basic.written, basic.changed, 0],
    })
}

#[cfg(unix)]
fn stamp(file: &File) -> Option<Stamp> {
    use std::os::unix::fs::MetadataExt;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.nlink() != 1 {
        return None;
    }
    Some(Stamp {
        id: [meta.dev(), meta.ino(), 0],
        len: meta.len(),
        mtime: meta.mtime() * 1000 + meta.mtime_nsec() / 1_000_000,
        times: [
            meta.mtime(),
            meta.mtime_nsec(),
            meta.ctime(),
            meta.ctime_nsec(),
        ],
    })
}

pub(super) fn open(path: &Path) -> Option<(File, Stamp)> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // FILE_FLAG_OPEN_REPARSE_POINT. Do not prevent Pi writing, renaming
        // or deleting a session during a scan; recheck the name after reading.
        options.custom_flags(0x00200000);
    }
    #[cfg(unix)]
    let expected = fs::symlink_metadata(path).ok().filter(|m| m.is_file())?;
    let file = options.open(path).ok()?;
    let version = stamp(&file)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if version.id != [expected.dev(), expected.ino(), 0] {
            return None;
        }
    }
    Some((file, version))
}

pub(super) struct Snapshot {
    pub stamp: Stamp,
    pub offset: u64,
    hash: u64,
    // Only LF-terminated records advance the checkpoint. Cache the compact
    // final view separately when the last line can still be extended.
    state: Projection,
    final_view: Option<Vec<u8>>,
}

impl Snapshot {
    pub fn weight(&self) -> usize {
        size_of::<Self>() + self.state.weight() + self.final_view.as_ref().map_or(0, Vec::capacity)
    }

    pub fn data(&self, usage: bool) -> Vec<u8> {
        self.final_view
            .clone()
            .unwrap_or_else(|| self.state.finish(usage))
    }
}

// A matching identity and increased length alone cannot prove append-only
// writes. Verify the old complete lines in a streaming pass without decoding.
fn matches_prefix(
    reader: &mut impl BufRead,
    old: &Snapshot,
    hash: &mut impl Hasher,
) -> Option<bool> {
    let mut remaining = old.offset;
    while remaining > 0 {
        let bytes = reader.fill_buf().ok()?;
        let size = remaining.min(bytes.len() as u64) as usize;
        if size == 0 {
            return None;
        }
        hash.write(&bytes[..size]);
        reader.consume(size);
        remaining -= size as u64;
    }
    Some(hash.finish() == old.hash)
}

pub(super) fn scan(
    file: File,
    version: Stamp,
    old: Option<Snapshot>,
    usage: bool,
    seed: &RandomState,
) -> Option<(Snapshot, u64)> {
    let mut reader = BufReader::with_capacity(version.len.clamp(4096, CHUNK as u64) as usize, file);
    let mut hash = seed.build_hasher();
    let mut start = 0;
    let mut state = Projection::default();
    if let Some(old) = old
        .filter(|old| old.offset > 0 && old.stamp.id == version.id && old.stamp.len < version.len)
    {
        if matches_prefix(&mut reader, &old, &mut hash)? {
            start = old.offset;
            state = old.state;
        } else {
            reader.rewind().ok()?;
            hash = seed.build_hasher();
        }
    }
    let mut offset = start;
    let mut line = Vec::new();
    let mut final_view = None;
    while offset < version.len {
        line.clear();
        let size = reader
            .by_ref()
            .take(MAX_RECORD + 1)
            .read_until(b'\n', &mut line)
            .ok()? as u64;
        if size == 0 || size > MAX_RECORD || size > version.len - offset {
            return None;
        }
        let complete = line.last() == Some(&b'\n');
        let bytes = line.strip_suffix(b"\n").unwrap_or(&line);
        let bytes = bytes.strip_suffix(b"\r").unwrap_or(bytes);
        if !usage && bytes.contains(&b'\r') {
            // Node readline also recognizes lone CR separators.
            return None;
        }
        if !complete {
            let mut last = state.clone();
            last.push(bytes, usage).ok()?;
            final_view = Some(last.finish(usage));
            break;
        }
        hash.write(&line);
        state.push(bytes, usage).ok()?;
        offset += size;
    }
    Some((
        Snapshot {
            stamp: version,
            offset,
            hash: hash.finish(),
            state,
            final_view,
        },
        start,
    ))
}
