//! Session-only JSONL service. Main enumerates names and owns all access
//! decisions. This process reads one directory per batch and never writes it.
mod input;
pub mod projection;
#[cfg(test)]
mod tests;

use crate::{directory, Reply, MAX_LINE, SAFE_INTEGER};
use input::Snapshot;
use serde_json::{json, Value};
use std::{
    collections::{hash_map::RandomState, HashMap},
    fs,
    hash::BuildHasher,
    io::{self, BufRead, Read, Write},
    path::{Component, Path, PathBuf},
    sync::atomic::{AtomicUsize, Ordering},
};

const MAX_BATCH: usize = 256;
const MAX_OUTPUT: usize = 8 * 1024 * 1024;
const SHARDS: usize = 4;
const CACHE_BYTES: usize = 64 * 1024 * 1024 / SHARDS;
const CACHE_ENTRIES: usize = 24_576 / SHARDS;

fn basename(name: &str) -> bool {
    if !name.ends_with(".jsonl")
        || name.contains(['\0', '/', '\\', ':'])
        || name.chars().any(char::is_control)
    {
        return false;
    }
    #[cfg(windows)]
    {
        // A device may still be addressed with a file extension.
        let stem = name
            .split('.')
            .next()
            .unwrap_or_default()
            .trim_end()
            .to_ascii_uppercase();
        if matches!(
            stem.as_str(),
            "NUL" | "CON" | "PRN" | "AUX" | "CONIN$" | "CONOUT$"
        ) || matches!(
            stem.strip_prefix("LPT")
                .or_else(|| stem.strip_prefix("COM")),
            Some("0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³")
        ) || name.contains(['"', '<', '>', '|', '?', '*'])
        {
            return false;
        }
    }
    true
}

fn valid_root(root: &Path) -> bool {
    if !root.is_absolute()
        || root.as_os_str().as_encoded_bytes().contains(&0)
        || root
            .components()
            .any(|part| matches!(part, Component::ParentDir))
    {
        return false;
    }
    #[cfg(windows)]
    if !matches!(root.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), std::path::Prefix::Disk(_) | std::path::Prefix::UNC(_, _)))
    {
        return false;
    }
    true
}

fn root_id(root: &Path) -> Option<[u64; 3]> {
    for parent in root.ancestors().skip(1) {
        if directory::linked(&fs::symlink_metadata(parent).ok()?) {
            return None;
        }
    }
    directory::identity(&directory::open(root).ok()?).ok()
}

type Key = (PathBuf, bool);
struct Cached {
    touched: u64,
    weight: usize,
    snapshot: Snapshot,
}

#[derive(Default)]
struct Service {
    shards: [Shard; SHARDS],
    hash: RandomState,
}

#[derive(Default)]
struct Shard {
    cache: HashMap<Key, Cached>,
    seed: RandomState,
    tick: u64,
    bytes: usize,
}

impl Shard {
    fn remove(&mut self, key: &Key) -> Option<Snapshot> {
        let prior = self.cache.remove(key)?;
        self.bytes -= prior.weight;
        Some(prior.snapshot)
    }

    fn store(&mut self, key: Key, snapshot: Snapshot) {
        let weight = snapshot.weight() + key.0.as_os_str().len() + size_of::<Key>() + 64;
        if weight > CACHE_BYTES {
            return;
        }
        if self.bytes + weight > CACHE_BYTES || self.cache.len() >= CACHE_ENTRIES {
            // Reclaim older entries in batches rather than maintaining an
            // auxiliary list of potentially sensitive file names.
            let cutoff = self.tick.saturating_sub(self.cache.len() as u64 * 3 / 4);
            self.cache.retain(|_, item| {
                if item.touched > cutoff {
                    return true;
                }
                self.bytes -= item.weight;
                false
            });
            if self.bytes + weight > CACHE_BYTES {
                return;
            }
        }
        self.bytes += weight;
        self.cache.insert(
            key,
            Cached {
                touched: self.tick,
                weight,
                snapshot,
            },
        );
    }

    fn row(&mut self, key: Key) -> Option<Vec<u8>> {
        self.tick += 1;
        let usage = key.1;
        let Some((file, before)) = input::open(&key.0) else {
            self.remove(&key);
            return None;
        };
        if let Some(saved) = self.cache.get_mut(&key) {
            if saved.snapshot.stamp == before {
                saved.touched = self.tick;
                return Some(encode(&saved.snapshot, usage, "hit", 0));
            }
        }
        let old = self.remove(&key);
        let (snapshot, start) = input::scan(file, before, old, usage, &self.seed)?;
        let (_, after) = input::open(&key.0)?;
        if snapshot.stamp != after {
            return None;
        }
        let mode = if start == 0 { "full" } else { "append" };
        let row = encode(&snapshot, usage, mode, after.len - start);
        self.store(key, snapshot);
        Some(row)
    }
}

impl Service {
    fn batch(&mut self, root: &Path, names: &[Value], usage: bool) -> Reply<Vec<Option<Vec<u8>>>> {
        // Keep each file on the same shard across reorders and split requests.
        // Borrow distinct result slots so concurrent scans preserve input order.
        let mut rows = vec![None; names.len()];
        let mut jobs = [const { Vec::new() }; SHARDS];
        for (name, slot) in names.iter().zip(&mut rows) {
            let key = (root.join(name.as_str().unwrap()), usage);
            let shard = self.hash.hash_one(&key) as usize % SHARDS;
            jobs[shard].push((key, slot));
        }
        let bytes = AtomicUsize::new(0);
        std::thread::scope(|scope| {
            for (shard, group) in self.shards.iter_mut().zip(jobs) {
                if group.is_empty() {
                    continue;
                }
                let bytes = &bytes;
                let work = move || {
                    for (key, slot) in group {
                        if bytes.load(Ordering::Relaxed) > MAX_OUTPUT {
                            break;
                        }
                        *slot = shard.row(key);
                        bytes.fetch_add(slot.as_ref().map_or(4, Vec::len), Ordering::Relaxed);
                    }
                };
                if names.len() < 16 {
                    work();
                } else {
                    std::thread::Builder::new()
                        .spawn_scoped(scope, work)
                        .map_err(|_| "unavailable")?;
                }
            }
            Ok(())
        })?;
        if bytes.into_inner() > MAX_OUTPUT {
            return Err("batch_limit");
        }
        Ok(rows)
    }

    fn request(&mut self, id: u64, message: &Value) -> Reply<Vec<u8>> {
        let usage = match message["op"].as_str() {
            Some("summaries") => false,
            Some("usage") => true,
            _ => return Err("invalid_request"),
        };
        let root = Path::new(message["root"].as_str().ok_or("invalid_request")?);
        let names = message["files"].as_array().ok_or("invalid_request")?;
        if id == 0
            || message.as_object().map_or(0, |o| o.len()) != 4
            || !valid_root(root)
            || names.is_empty()
            || names.len() > MAX_BATCH
            || !names.iter().all(|name| name.as_str().is_some_and(basename))
        {
            return Err("invalid_request");
        }
        let identity = root_id(root);
        let rows = if identity.is_some() {
            self.batch(root, names, usage)?
        } else {
            vec![None; names.len()]
        };
        let mut reply = format!(r#"{{"id":{id},"ok":true,"rows":["#).into_bytes();
        for (i, row) in rows.iter().enumerate() {
            if i != 0 {
                reply.push(b',');
            }
            let bytes = row.as_deref().unwrap_or(b"null");
            if reply.len() + bytes.len() + 3 > MAX_OUTPUT {
                return Err("batch_limit");
            }
            reply.extend_from_slice(bytes);
        }
        if identity.is_some() && root_id(root) != identity {
            return Ok(
                json!({"id": id, "ok":true, "rows":vec![Value::Null; names.len()]})
                    .to_string()
                    .into_bytes(),
            );
        }
        reply.extend_from_slice(b"]}");
        Ok(reply)
    }
}

// Data is already serialized by Projection. Avoid parsing it back into a
// temporary tree (potentially thousands of usage records) just for framing.
fn encode(snapshot: &Snapshot, usage: bool, mode: &str, parsed: u64) -> Vec<u8> {
    let mtime = snapshot.stamp.mtime;
    let mut bytes =
        format!(r#"{{"mode":"{mode}","mtime":{mtime},"parsed":{parsed},"data":"#).into_bytes();
    bytes.extend_from_slice(&snapshot.data(usage));
    bytes.push(b'}');
    bytes
}

pub fn serve(mut input: impl BufRead, mut output: impl Write) -> io::Result<()> {
    let mut service = Service::default();
    let mut line = Vec::new();
    loop {
        line.clear();
        let len = input
            .by_ref()
            .take(MAX_LINE as u64 + 1)
            .read_until(b'\n', &mut line)?;
        if len == 0 || len > MAX_LINE || !line.ends_with(b"\n") {
            return Ok(());
        }
        let message: Value = serde_json::from_slice(&line).unwrap_or(Value::Null);
        let id = message["id"]
            .as_u64()
            .filter(|n| (1..=SAFE_INTEGER).contains(n))
            .unwrap_or(0);
        match service.request(id, &message) {
            Ok(reply) => output.write_all(&reply)?,
            Err(error) => {
                serde_json::to_writer(&mut output, &json!({"id":id,"ok":false,"error":error}))?
            }
        }
        output.write_all(b"\n")?;
        output.flush()?;
    }
}
