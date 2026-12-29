use super::*;
use serde_json::json;

fn project(lines: &[Value], usage: bool) -> Value {
    let mut p = Projection::default();
    for entry in lines {
        p.push(&serde_json::to_vec(entry).unwrap(), usage).unwrap();
    }
    serde_json::from_slice(&p.finish(usage)).unwrap()
}

#[test]
fn summary_retains_title_and_activity_without_payloads() {
    let lines = [
        json!({"type":"session","cwd":"C:\\工作","id":"one","timestamp":"2025-01-01"}),
        json!({"type":"message","message":{"role":"user","content":[{"type":"image","data":"x".repeat(2_000_000)}]}}),
        json!({"type":"message","message":{"role":"user","content":[{"type":"text","text":"任务"},{"type":"text","text":"一"}],"timestamp":42}}),
        json!({"type":"message","message":{"role":"assistant","content":null},"timestamp":"2025-01-02"}),
        json!({"type":"message","message":{"role":"assistant","timestamp":500}}),
        json!({"type":"message","message":{"role":"toolResult","timestamp":700,"content":"private"}}),
        json!({"type":"session_info","name":" \u{feff}重命名 \n"}),
    ];
    assert_eq!(
        project(&lines, false),
        json!({
            "id":"one","cwd":"C:\\工作","first":"任务 一","name":"重命名","messageCount":5,
            "created":"2025-01-01","activity":42.0,"times":["2025-01-02"]
        })
    );
    assert_eq!(
        project(&lines, true),
        json!([
            {"type":"session","cwd":"C:\\工作"},
            {"type":"message","message":{"role":"user","content":"任务 一"}},
            {"type":"session_info","name":" \u{feff}重命名 \n"}
        ])
    );
    assert!(project(&lines[1..], false).is_null());
    assert!(project(&lines[..1], false).is_null());
}

#[test]
fn distinct_utf16_cutoffs_match_js_conversation_and_usage_titles() {
    let text = format!("{}😀{}😀text", "a".repeat(99), "b".repeat(98));
    let lines = [
        json!({"type":"session"}),
        json!({"type":"message","message":{"role":"user","content":[{"type":"text","text":text},{"type":"text","text":"c"}]}}),
        json!({"type":"message","message":{"role":"user","content":"ignored"}}),
        json!({"type":"session_info","name":"old"}),
        json!({"type":"session_info","name":""}),
    ];
    let summary = project(&lines, false);
    assert_eq!(summary["name"], "");
    assert_eq!(
        summary["first"],
        format!("{}😀{}", "a".repeat(99), "b".repeat(98))
    );
    let usage = project(&lines, true);
    assert_eq!(
        usage[1]["message"]["content"],
        format!("{}😀", "a".repeat(99))
    );
    assert_eq!(usage.as_array().unwrap().len(), 3);
}

#[test]
fn whitelist_only_call_data_and_leave_subagent_dedup_to_js() {
    let usage = json!({"input":10,"output":5,"cacheRead":4,"cacheWrite":11,"cacheWrite1h":3,
        "totalTokens":30,"cost":{"total":0.0012345678901234567,"trace":"private"},"answer":"private"});
    let job = json!({"id":"same","provider":"test","modelId":"child","result":"private","endedAt":55,
        "usageCalls":[{},{"timestamp":44,"usage":usage,"prompt":"private"}]});
    let rows = project(
        &[
            json!({"type":"message","timestamp":"2026","message":{"role":"assistant","provider":"p","model":"m","usage":usage,"content":"private"}}),
            json!({"type":"message","message":{"role":"toolResult","toolName":"other","details":{"subagents":[job]}}}),
            json!({"type":"message","message":{"role":"toolResult","timestamp":77,"toolName":"delegate_tasks","details":{"subagents":[job,job]}}}),
            json!({"type":"custom","customType":"halo.next-prompt.usage","timestamp":42,"data":{"model":"next","provider":"p","usage":usage,"instructions":"private"}}),
            json!({"type":"custom","customType":"unrelated","data":{"usage":usage}}),
        ],
        true,
    );
    assert_eq!(rows.as_array().unwrap().len(), 3);
    assert!(!rows.to_string().contains("private"));
    let expected = json!({"input":10,"output":5,"cacheRead":4,"cacheWrite":11,"cacheWrite1h":3,
        "totalTokens":30,"cost":{"total":0.0012345678901234567}});
    assert_eq!(rows[0]["message"]["usage"], expected);
    assert_eq!(rows[2]["data"]["usage"], expected);
    let jobs = &rows[1]["message"]["details"]["subagents"];
    assert_eq!(jobs.as_array().unwrap().len(), 2);
    assert_eq!(jobs[1]["usageCalls"][1]["usage"], expected);
}

#[test]
fn bad_lines_are_skipped_but_ambiguous_records_require_replay() {
    let mut p = Projection::default();
    for line in [
        " \r",
        "{broken}",
        " {\"type\":\"session\"} ",
        "{\"type\":\"message\"}",
    ] {
        p.push(line.as_bytes(), false).unwrap();
    }
    let data: Value = serde_json::from_slice(&p.finish(false)).unwrap();
    assert_eq!(data["messageCount"], 1);
    assert!(p
        .push(br#"{"type":"message","type":"session_info"}"#, false)
        .is_err());
    assert!(p
        .push(br#"{"type":"session_info","name":"\ud800"}"#, false)
        .is_err());
    let mut u = Projection::default();
    let oversized = json!({"type":"session_info","name":"x".repeat(MAX_BYTES)});
    assert_eq!(
        u.push(&serde_json::to_vec(&oversized).unwrap(), true),
        Err(LIMIT)
    );
}
