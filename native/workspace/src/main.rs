//! Private JSONL service for workspace mentions. No file contents or persistent index.
use serde_json::{json, Value};
use std::io::{self, BufRead, Read, Write};
use std::path::{Component, Path, PathBuf};

mod directory;
mod index;
mod service;
mod sessions;
#[cfg(test)]
mod tests;
mod watcher;

const MAX_LINE: usize = 64 * 1024;
const MAX_RESPONSE: usize = 4 * 1024 * 1024;
const SAFE_INTEGER: u64 = 9_007_199_254_740_991;
type Reply<T> = Result<T, &'static str>;

#[derive(Clone, PartialEq)]
struct Key {
    root: PathBuf,
    ignore: Vec<String>,
    revision: u64,
}

struct Request<'a> {
    key: Key,
    query: &'a str,
    changes: Option<Vec<PathBuf>>,
}

fn parse(message: &Value) -> Option<Request<'_>> {
    let fields = message.as_object()?.len();
    let changes = match message["op"].as_str()? {
        "search" if fields == 6 => None,
        "searchWatched" if fields == 7 => {
            let list = message["changes"].as_array()?;
            if list.len() > 256 {
                return None;
            }
            Some(
                list.iter()
                    .map(|value| {
                        let raw = value.as_str()?;
                        // Hints are relative names only. Never accept an arbitrary path to scan.
                        if raw.contains(['\0', ':'])
                            || raw.split(['/', '\\']).any(|s| matches!(s, "" | "." | ".."))
                        {
                            return None;
                        }
                        Some(PathBuf::from(raw))
                    })
                    .collect::<Option<_>>()?,
            )
        }
        _ => return None,
    };
    let raw = message["root"].as_str()?;
    let root = Path::new(raw);
    let query = message["query"].as_str()?;
    let revision = message["revision"].as_u64()?;
    if !root.is_absolute()
        || raw.contains('\0')
        || root.components().any(|c| matches!(c, Component::ParentDir))
        || query.contains('\0')
        || revision > SAFE_INTEGER
    {
        return None;
    }
    #[cfg(windows)]
    if !matches!(root.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), std::path::Prefix::Disk(_) | std::path::Prefix::UNC(_, _)))
    {
        return None;
    }
    let ignore = message["ignore"].as_array()?;
    if ignore.len() > 256 {
        return None;
    }
    let ignore = ignore
        .iter()
        .map(|v| {
            let name = v.as_str()?;
            (!name.is_empty() && !name.contains(['\0', '/', '\\'])).then(|| name.to_owned())
        })
        .collect::<Option<_>>()?;
    Some(Request {
        key: Key {
            root: root.to_owned(),
            ignore,
            revision,
        },
        query,
        changes,
    })
}

fn serve(mut input: impl BufRead, mut output: impl Write) -> io::Result<()> {
    let mut service = service::Service::default();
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
        let result = match (id, parse(&message)) {
            (1.., Some(request)) => service.search(id, request),
            _ => Err("invalid_request"),
        };
        let mut response = match result {
            Ok(response) => response,
            Err(error) => json!({"id":id,"ok":false,"error":error}),
        }
        .to_string();
        if response.len() + 1 > MAX_RESPONSE {
            response = json!({"id":id,"ok":false,"error":"response_limit"}).to_string();
        }
        writeln!(output, "{response}")?;
        output.flush()?;
    }
}

fn main() -> io::Result<()> {
    if std::env::args_os()
        .nth(1)
        .is_some_and(|v| v == "--sessions")
    {
        return sessions::serve(io::stdin().lock(), io::stdout().lock());
    }
    serve(io::stdin().lock(), io::stdout().lock())
}
