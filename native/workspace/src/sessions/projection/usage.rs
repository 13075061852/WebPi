//! Whitelist nested counters too. Tool results can contain private instructions
//! and complete reports alongside delegated usage calls.
use super::{
    array, decode, string, user_title, Entry, RawValue, Result, Value, LIMIT, MAX_BYTES,
    UNSUPPORTED,
};
use serde_json::json;
use std::collections::BTreeMap;

type Fields<'a> = BTreeMap<String, &'a RawValue>;

fn fields(raw: &RawValue) -> Result<Fields<'_>> {
    if raw.get().len() > MAX_BYTES {
        return Err(LIMIT);
    }
    decode(raw)
}

fn scalar(raw: &RawValue) -> Result<Value> {
    if raw.get().len() > 8192 {
        return Err(LIMIT);
    }
    match decode(raw)? {
        value @ (Value::Null | Value::String(_) | Value::Number(_)) => Ok(value),
        _ => Err(UNSUPPORTED),
    }
}

fn counters(raw: &RawValue, strict: bool) -> Result<Value> {
    let values = fields(raw)?;
    let mut result = json!({});
    for key in [
        "input",
        "output",
        "cacheRead",
        "cacheWrite",
        "cacheWrite1h",
        "totalTokens",
    ] {
        if let Some(raw) = values.get(key) {
            let number = scalar(raw)?;
            // The JS sanitizers for custom and delegated calls ignore non-numbers.
            if number.is_number() || number.is_null() {
                result[key] = number;
            } else if strict {
                return Err(UNSUPPORTED);
            }
        }
    }
    if let Some(raw) = values.get("cost").filter(|raw| raw.get().starts_with('{')) {
        if let Some(raw) = fields(raw)?.get("total") {
            let total = scalar(raw)?;
            if total.is_number() || total.is_null() {
                result["cost"] = json!({"total":total});
            } else if strict {
                return Err(UNSUPPORTED);
            }
        }
    }
    Ok(result)
}

fn assigned(raw: &RawValue, jobs: bool) -> Result<Value> {
    let data = fields(raw)?;
    let mut out = json!({});
    for key in ["provider", "model", "modelId", "id", "startedAt", "endedAt"] {
        if !jobs && !matches!(key, "provider" | "model") {
            continue;
        }
        if let Some(raw) = data.get(key) {
            out[key] = scalar(raw)?;
        }
    }
    if let Some(raw) = data.get("usage").filter(|v| v.get().starts_with('{')) {
        out["usage"] = counters(raw, false)?;
    }
    if jobs {
        if let Some(raw) = data.get("usageCalls").filter(|v| v.get().starts_with('[')) {
            let mut calls = Vec::new();
            for call in array(raw)? {
                let mut row = json!({});
                if call.get().starts_with('{') {
                    let call = fields(call)?;
                    if let Some(stamp) = call.get("timestamp") {
                        row["timestamp"] = scalar(stamp)?;
                    }
                    if let Some(raw) = call.get("usage").filter(|v| v.get().starts_with('{')) {
                        row["usage"] = counters(raw, false)?;
                    }
                }
                // Preserve empty slots: an array of unpaid calls must not be
                // replaced by the fallback aggregate on the parent job.
                calls.push(row);
            }
            out["usageCalls"] = Value::Array(calls);
        }
    }
    Ok(out)
}

pub(super) fn project(entry: &Entry<'_>, kind: &str, has_title: bool) -> Result<Option<Value>> {
    match kind {
        "session" => {
            let mut row = json!({"type":"session"});
            if let Some(cwd) = entry.cwd {
                row["cwd"] = Value::String(decode(cwd)?);
            }
            return Ok(Some(row));
        }
        "session_info" if entry.name.is_some() => {
            let name = string(entry.name)?;
            if !name.is_empty() {
                return Ok(Some(json!({"type":"session_info","name":name})));
            }
        }
        "custom" => {
            if string(entry.custom_type)? != "halo.next-prompt.usage" {
                return Ok(None);
            }
            let Some(raw) = entry.data.filter(|v| v.get().starts_with('{')) else {
                return Ok(None);
            };
            let data = assigned(raw, false)?;
            if !data["usage"].is_object() {
                return Ok(None);
            }
            let mut row =
                json!({"type":"custom","customType":"halo.next-prompt.usage","data":data});
            if let Some(time) = entry.timestamp {
                row["timestamp"] = scalar(time)?;
            }
            return Ok(Some(row));
        }
        _ => {}
    }
    let Some(msg) = &entry.message else {
        return Ok(None);
    };
    let mut body = match &*string(msg.role)? {
        "user" if !has_title => {
            let text = user_title(msg.content, 101)?;
            if text.is_empty() {
                return Ok(None);
            }
            return Ok(Some(
                json!({"type":"message","message":{"role":"user","content":text}}),
            ));
        }
        "assistant" => {
            let Some(raw) = msg.usage else {
                return Ok(None);
            };
            let mut body = json!({"role":"assistant","usage":counters(raw,true)?});
            if let Some(raw) = msg.provider {
                body["provider"] = Value::String(decode(raw)?);
            }
            if let Some(raw) = msg.model {
                body["model"] = Value::String(decode(raw)?);
            }
            body
        }
        "toolResult" if string(msg.tool_name)? == "delegate_tasks" => {
            let Some(raw) = msg.details else {
                return Ok(None);
            };
            let data = fields(raw)?;
            let Some(raw) = data.get("subagents").filter(|v| v.get().starts_with('[')) else {
                return Ok(None);
            };
            let mut jobs = Vec::new();
            for job in array(raw)? {
                if job.get().starts_with('{') {
                    jobs.push(assigned(job, true)?);
                }
            }
            json!({"role":"toolResult","toolName":"delegate_tasks","details":{"subagents":jobs}})
        }
        _ => return Ok(None),
    };
    if let Some(time) = msg.timestamp {
        body["timestamp"] = scalar(time)?;
    }
    let mut row = json!({"type":"message","message":body});
    if let Some(time) = entry.timestamp {
        row["timestamp"] = scalar(time)?;
    }
    Ok(Some(row))
}
