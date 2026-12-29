//! Read-only Pi JSONL projections. Keep titles and billable fields only.
//! Pricing, dates, project ownership and delegated call deduplication stay in JS.
use serde::{Deserialize, Serialize};
use serde_json::{value::RawValue, Value};
use std::borrow::Cow;

#[cfg(test)]
mod tests;
mod usage;

type Result<T> = std::result::Result<T, &'static str>;
const UNSUPPORTED: &str = "unsupported_entry";
const LIMIT: &str = "projection_limit";
const MAX_BYTES: usize = 2 * 1024 * 1024;
const MAX_FIELDS: usize = 16_384;

// Borrow payloads from the line. serde_json skips unrequested values without
// allocating strings for base64 images, tool output or assistant text.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry<'a> {
    #[serde(borrow, rename = "type")]
    kind: Option<&'a RawValue>,
    id: Option<&'a RawValue>,
    cwd: Option<&'a RawValue>,
    name: Option<&'a RawValue>,
    timestamp: Option<&'a RawValue>,
    #[serde(default, borrow, deserialize_with = "message")]
    message: Option<Message<'a>>,
    custom_type: Option<&'a RawValue>,
    data: Option<&'a RawValue>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Message<'a> {
    #[serde(borrow)]
    role: Option<&'a RawValue>,
    timestamp: Option<&'a RawValue>,
    // 'content' in message is true for explicit null as well.
    #[serde(default, deserialize_with = "present")]
    content: Option<&'a RawValue>,
    provider: Option<&'a RawValue>,
    model: Option<&'a RawValue>,
    usage: Option<&'a RawValue>,
    tool_name: Option<&'a RawValue>,
    details: Option<&'a RawValue>,
}

fn present<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> std::result::Result<Option<&'de RawValue>, D::Error> {
    <&RawValue>::deserialize(d).map(Some)
}

fn decode<'a, T: Deserialize<'a>>(raw: &'a RawValue) -> Result<T> {
    serde_json::from_str(raw.get()).map_err(|_| UNSUPPORTED)
}

fn string(raw: Option<&RawValue>) -> Result<Cow<'_, str>> {
    #[derive(Deserialize)]
    struct Text<'a>(#[serde(borrow)] Cow<'a, str>);
    match raw {
        Some(raw) => Ok(decode::<Text>(raw)?.0),
        None => Ok(Cow::Borrowed("")),
    }
}

// An unexpectedly dense JSON array must not turn a single input line into
// millions of pointers before we have a chance to check the row budget.
fn array(raw: &RawValue) -> Result<Vec<&RawValue>> {
    struct Items;
    impl<'de> serde::de::Visitor<'de> for Items {
        type Value = Vec<&'de RawValue>;
        fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            formatter.write_str("bounded JSON array")
        }
        fn visit_seq<A: serde::de::SeqAccess<'de>>(
            self,
            mut values: A,
        ) -> std::result::Result<Self::Value, A::Error> {
            let mut out = Vec::new();
            while let Some(item) = values.next_element()? {
                if out.len() >= MAX_FIELDS {
                    return Err(serde::de::Error::custom(LIMIT));
                }
                out.push(item);
            }
            Ok(out)
        }
    }
    use serde::Deserializer;
    serde_json::Deserializer::from_str(raw.get())
        .deserialize_seq(Items)
        .map_err(|_| UNSUPPORTED)
}

// Read the message in the same pass as the envelope. Only maps have a role:
// serde's derived struct deserializer would accept positional arrays as well.
fn message<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> std::result::Result<Option<Message<'de>>, D::Error> {
    struct Object;
    impl<'de> serde::de::Visitor<'de> for Object {
        type Value = Option<Message<'de>>;
        fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            formatter.write_str("message object or null")
        }
        fn visit_unit<E>(self) -> std::result::Result<Self::Value, E> {
            Ok(None)
        }
        fn visit_map<A: serde::de::MapAccess<'de>>(
            self,
            map: A,
        ) -> std::result::Result<Self::Value, A::Error> {
            Message::deserialize(serde::de::value::MapAccessDeserializer::new(map)).map(Some)
        }
    }
    d.deserialize_any(Object)
}

fn prefix(text: &str, limit: usize) -> String {
    let mut units = 0;
    text.chars()
        .take_while(|c| {
            units += c.len_utf16();
            units <= limit
        })
        .collect()
}

// A code point can straddle the 100th UTF-16 code unit. The usage reader
// performs the original slice(0, 100) + Buffer conversion in JavaScript.
fn user_title(content: Option<&RawValue>, limit: usize) -> Result<String> {
    #[derive(Deserialize)]
    struct Part<'a> {
        #[serde(borrow, rename = "type")]
        kind: Option<&'a RawValue>,
        text: Option<&'a RawValue>,
    }
    let Some(raw) = content else {
        return Ok(String::new());
    };
    if raw.get().starts_with('"') {
        return Ok(prefix(&string(Some(raw))?, limit));
    }
    if !raw.get().starts_with('[') {
        return Ok(String::new());
    }
    let mut title = String::new();
    let mut first = true;
    for raw in array(raw)? {
        if !raw.get().starts_with('{') {
            continue;
        }
        let part: Part = decode(raw)?;
        if string(part.kind)? != "text" {
            continue;
        }
        if !first {
            title.push(' ');
        }
        first = false;
        // Append one additional unit so a non-BMP character straddling the
        // cutoff cannot be replaced by a space from a subsequent text part.
        title.push_str(&prefix(&string(part.text)?, limit + 1));
        if title.encode_utf16().count() >= limit {
            break;
        }
    }
    Ok(prefix(&title, limit))
}

// String.trim() includes the BOM, but excludes U+0085.
fn js_space(c: char) -> bool {
    c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}')
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Summary {
    id: String,
    cwd: String,
    created: Option<String>,
    name: String,
    first: String,
    message_count: u64,
    activity: f64,
    times: Vec<String>,
}

#[derive(Clone, Default)]
pub struct Projection {
    summary: Option<Summary>,
    invalid_header: bool,
    time_bytes: usize,
    has_title: bool,
    rows: Vec<u8>,
    count: usize,
}

impl Projection {
    pub fn push(&mut self, line: &[u8], usage: bool) -> Result<()> {
        if self.invalid_header {
            return Ok(());
        }
        let Some(first) = line
            .iter()
            .find(|c| !matches!(c, b' ' | b'\r' | b'\n' | b'\t'))
        else {
            return Ok(());
        };
        let entry = match serde_json::from_slice::<Entry>(line) {
            Ok(entry) if *first == b'{' => entry,
            // JSON.parse skips broken lines but accepts formats that don't
            // deserialize into Entry, e.g. duplicate keys. Replay those in JS.
            _ if matches!(line, b"null" | b"false" | b"0" | b"\"\"") => return Ok(()),
            _ if std::str::from_utf8(line).is_ok()
                && serde_json::from_slice::<&RawValue>(line).is_err() =>
            {
                return Ok(())
            }
            _ => return Err(UNSUPPORTED),
        };
        let kind = string(entry.kind)?;
        if usage {
            if let Some(row) = usage::project(&entry, &kind, self.has_title)? {
                self.has_title |= row["type"] == "session_info" || row["message"]["role"] == "user";
                self.count += 1;
                if self.count > MAX_FIELDS {
                    return Err(LIMIT);
                }
                self.rows
                    .push(if self.rows.is_empty() { b'[' } else { b',' });
                serde_json::to_writer(&mut self.rows, &row).map_err(|_| UNSUPPORTED)?;
                if self.rows.len() >= MAX_BYTES {
                    return Err(LIMIT);
                }
            }
            return Ok(());
        }
        let Some(summary) = &mut self.summary else {
            if kind != "session" {
                self.invalid_header = true;
                return Ok(());
            }
            let data = Summary {
                id: string(entry.id)?.into_owned(),
                cwd: string(entry.cwd)?.into_owned(),
                created: entry
                    .timestamp
                    .filter(|v| v.get().starts_with('"'))
                    .map(decode)
                    .transpose()?,
                ..Default::default()
            };
            if data.id.len() + data.cwd.len() + data.created.as_ref().map_or(0, String::len) > 8192
            {
                return Err(LIMIT);
            }
            self.summary = Some(data);
            return Ok(());
        };
        if kind == "session_info" {
            summary.name = prefix(string(entry.name)?.trim_matches(js_space), 200);
        }
        if kind != "message" {
            return Ok(());
        }
        summary.message_count += 1;
        let Some(msg) = entry.message else {
            return Ok(());
        };
        let role = string(msg.role)?;
        if msg.content.is_none() || !matches!(&*role, "user" | "assistant") {
            return Ok(());
        }
        if role == "user" && summary.first.is_empty() {
            summary.first = user_title(msg.content, 200)?;
        }
        if let Some(number) = msg
            .timestamp
            .filter(|t| matches!(t.get().as_bytes()[0], b'-' | b'0'..=b'9'))
        {
            summary.activity = summary.activity.max(decode(number)?);
        } else if let Some(stamp) = entry.timestamp {
            let time: String = decode(stamp)?;
            self.time_bytes += time.len();
            if self.time_bytes > MAX_BYTES / 8 || summary.times.len() >= MAX_FIELDS {
                return Err(LIMIT);
            }
            summary.times.push(time);
        }
        Ok(())
    }

    pub fn weight(&self) -> usize {
        size_of::<Self>()
            + self.rows.capacity()
            + self.summary.as_ref().map_or(0, |s| {
                s.id.capacity()
                    + s.cwd.capacity()
                    + s.created.as_ref().map_or(0, String::capacity)
                    + s.first.capacity()
                    + s.name.capacity()
                    + s.times.capacity() * size_of::<String>()
                    + self.time_bytes
            })
    }

    pub fn finish(&self, usage: bool) -> Vec<u8> {
        if usage {
            if self.rows.is_empty() {
                return b"[]".to_vec();
            }
            let mut out = Vec::with_capacity(self.rows.len() + 1);
            out.extend_from_slice(&self.rows);
            out.push(b']');
            return out;
        }
        match &self.summary {
            Some(summary) if summary.message_count > 0 => {
                serde_json::to_vec(summary).expect("serializable summary")
            }
            _ => b"null".to_vec(),
        }
    }
}
