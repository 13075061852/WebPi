use super::*;
use crate::tests::Fixture;

const HEADER: &str = "{\"type\":\"session\",\"id\":\"s\",\"cwd\":\"workspace\"}\r\n";
const USER: &str = "{\"type\":\"message\",\"message\":{\"role\":\"user\",\"content\":\"访客\"}}\n";
const REPLY: &str = "{\"type\":\"message\",\"message\":{\"role\":\"assistant\",\"content\":\"ok\",\"usage\":{\"output\":17}}}\n";

fn request(root: &Path, usage: bool, files: &[&str]) -> Value {
    let op = if usage { "usage" } else { "summaries" };
    json!({"id":1, "op":op, "root":root, "files":files})
}

fn rows(service: &mut Service, root: &Path, usage: bool, files: &[&str]) -> Value {
    let bytes = service.request(1, &request(root, usage, files)).unwrap();
    let reply: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(reply["id"], 1);
    assert_eq!(reply["ok"], true);
    reply["rows"].clone()
}

fn append(path: &Path, bytes: &str) {
    let mut file = fs::OpenOptions::new().append(true).open(path).unwrap();
    file.write_all(bytes.as_bytes()).unwrap();
}

#[test]
fn rejects_invalid_requests_without_echo_or_partial_reads() {
    let root = Fixture::new();
    let mut service = Service::default();
    for invalid in [
        "not.json",
        "a/b.jsonl",
        "sub\\a.jsonl",
        "../a.jsonl",
        "c:x.jsonl",
        "a\0b.jsonl",
    ] {
        let call = request(&root.0, false, &["ok.jsonl", invalid]);
        assert_eq!(service.request(1, &call), Err("invalid_request"));
    }
    for dir in [Path::new("relative"), &root.0.join("..")] {
        assert!(service
            .request(1, &request(dir, true, &["a.jsonl"]))
            .is_err());
    }
    assert!(service
        .request(1, &request(&root.0, true, &["a.jsonl"; MAX_BATCH + 1]))
        .is_err());
    assert!(service.shards.iter().all(|s| s.tick == 0));
    #[cfg(windows)]
    for invalid in ["NUL.jsonl", "aux .jsonl", "COm1.jsonl", "LPT².jsonl"] {
        assert!(!basename(invalid));
    }
    let mut out = Vec::new();
    serve(
        &b"{\"id\":2,\"op\":\"private\"}\ninvalid\npartial"[..],
        &mut out,
    )
    .unwrap();
    let messages = String::from_utf8(out).unwrap();
    assert!(!messages.contains("private"));
    assert_eq!(messages.lines().count(), 2);
    let mut out = Vec::new();
    serve(&vec![b'x'; MAX_LINE + 1][..], &mut out).unwrap();
    assert!(out.is_empty());
}

#[test]
fn append_and_replay_incomplete_tail_without_duplicate_rows() {
    let root = Fixture::new();
    let mut service = Service::default();
    let file = root.0.join("测试 a.jsonl");
    let base = format!("{HEADER}{USER}");
    let read = |service: &mut Service, usage| {
        rows(service, &root.0, usage, &["测试 a.jsonl", "missing.jsonl"])
    };
    fs::write(&file, format!("{base}{}", &REPLY[..22])).unwrap();
    for usage in [false, true] {
        let first = read(&mut service, usage);
        assert_eq!(first[0]["mode"], "full");
        assert!(first[1].is_null());
        let cached = read(&mut service, usage);
        assert_eq!(cached[0]["mode"], "hit");
        assert_eq!(cached[0]["data"], first[0]["data"]);
    }
    append(&file, &REPLY[22..REPLY.len() - 1]);
    for usage in [false, true] {
        let result = read(&mut service, usage);
        assert_eq!(result[0]["mode"], "append");
        assert_eq!(result[0]["parsed"], REPLY.len() - 1);
        assert_eq!(
            result[0]["data"],
            read(&mut Service::default(), usage)[0]["data"]
        );
    }
    append(&file, &format!("\n{REPLY}"));
    for usage in [false, true] {
        let result = read(&mut service, usage);
        assert_eq!(result[0]["mode"], "append");
        assert_eq!(result[0]["parsed"], REPLY.len() * 2);
        if usage {
            assert_eq!(result[0]["data"].as_array().unwrap().len(), 4);
        } else {
            assert_eq!(result[0]["data"]["messageCount"], 3);
        }
        assert_eq!(
            result[0]["data"],
            read(&mut Service::default(), usage)[0]["data"]
        );
    }
    assert_eq!(
        service.shards.iter().map(|s| s.cache.len()).sum::<usize>(),
        2
    );
    for shard in &service.shards {
        assert_eq!(
            shard.bytes,
            shard.cache.values().map(|v| v.weight).sum::<usize>()
        );
    }
}

#[test]
fn growth_after_rewrite_and_file_replacement_require_full_reparse() {
    let root = Fixture::new();
    let mut service = Service::default();
    let path = root.0.join("s.jsonl");
    let read = |service: &mut Service| rows(service, &root.0, false, &["s.jsonl"])[0].clone();
    let base = format!("{HEADER}{USER}");
    fs::write(&path, &base).unwrap();
    assert_eq!(read(&mut service)["data"]["first"], "访客");
    let changed = base.replace("访客", "用户");
    fs::write(&path, format!("{changed}{REPLY}")).unwrap();
    let row = read(&mut service);
    assert_eq!(row["mode"], "full");
    assert_eq!(row["data"]["first"], "用户");
    fs::write(&path, &base).unwrap();
    assert_eq!(read(&mut service)["mode"], "full");
    let time = fs::metadata(&path).unwrap().modified().unwrap();
    std::thread::sleep(std::time::Duration::from_millis(12));
    fs::write(&path, &changed).unwrap();
    fs::OpenOptions::new()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(time)
        .unwrap();
    assert_eq!(read(&mut service)["data"]["first"], "用户");
    fs::rename(&path, root.0.join("moved")).unwrap();
    fs::write(&path, format!("{changed}{REPLY}")).unwrap();
    assert_eq!(read(&mut service)["mode"], "full");
    fs::remove_file(&path).unwrap();
    assert!(read(&mut service).is_null());
    assert!(service.shards.iter().all(|s| s.bytes == 0));
}

#[test]
fn files_and_roots_must_not_redirect_scans() {
    let fixture = Fixture::new();
    let root = fixture.0.join("root");
    fs::create_dir(&root).unwrap();
    let outside = fixture.0.join("other.jsonl");
    fs::write(&outside, format!("{HEADER}{USER}")).unwrap();
    fs::hard_link(&outside, root.join("hard.jsonl")).unwrap();
    fs::create_dir(root.join("dir.jsonl")).unwrap();
    let mut service = Service::default();
    assert_eq!(
        rows(&mut service, &root, false, &["hard.jsonl", "dir.jsonl"]),
        json!([null, null])
    );
    let link = fixture.0.join("link");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        assert!(std::process::Command::new("cmd.exe")
            .args(["/d", "/c", "mklink", "/J", "link", "root"])
            .current_dir(&fixture.0)
            .creation_flags(0x08000000)
            .output()
            .unwrap()
            .status
            .success());
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(&root, &link).unwrap();
    fs::write(root.join("s.jsonl"), format!("{HEADER}{USER}")).unwrap();
    assert!(rows(&mut service, &link, false, &["s.jsonl"])[0].is_null());
    assert_eq!(
        rows(&mut service, &root, false, &["s.jsonl"])[0]["data"]["first"],
        "访客"
    );
}

#[test]
fn parallel_batches_keep_order_and_verify_a_multibuffer_prefix() {
    let root = Fixture::new();
    let mut service = Service::default();
    let names: Vec<_> = (0..32).map(|i| format!("item-{i}.jsonl")).collect();
    let mut files: Vec<_> = names.iter().map(String::as_str).collect();
    for name in &names {
        fs::write(
            root.0.join(name),
            format!("{HEADER}{USER}").replace("访客", name),
        )
        .unwrap();
    }
    let large = root.0.join(&names[0]);
    append(
        &large,
        &format!(
            "{{\"type\":\"custom\",\"data\":\"{}\"}}\n",
            "z".repeat(512 * 1024)
        ),
    );
    let first = rows(&mut service, &root.0, false, &files);
    assert!(first
        .as_array()
        .unwrap()
        .iter()
        .all(|row| row["mode"] == "full"));
    append(&large, REPLY);
    files.reverse();
    let next = rows(&mut service, &root.0, false, &files);
    for (i, name) in files.iter().enumerate() {
        assert_eq!(next[i]["data"]["first"], *name);
        assert_eq!(next[i]["mode"], if i == 31 { "append" } else { "hit" });
    }
    assert_eq!(next[31]["parsed"], REPLY.len());
    assert_eq!(next[31]["data"]["messageCount"], 2);
}

#[test]
fn oversized_batches_split_without_leaking_a_partial_reply() {
    let root = Fixture::new();
    let mut service = Service::default();
    let name = "large.jsonl";
    let title = json!({"type":"session_info","name":"x".repeat(MAX_OUTPUT / MAX_BATCH)});
    fs::write(root.0.join(name), format!("{title}\n")).unwrap();
    let call = request(&root.0, true, &[name; MAX_BATCH]);
    assert_eq!(service.request(1, &call), Err("batch_limit"));
    let split = rows(&mut service, &root.0, true, &[name]);
    assert_eq!(split[0]["data"][0], title);
}
