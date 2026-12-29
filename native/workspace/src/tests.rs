use super::*;
use std::{
    fs,
    sync::atomic::{AtomicU32, Ordering},
};

pub(super) struct Fixture(pub(super) PathBuf);

impl Fixture {
    pub(super) fn new() -> Self {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!(
            "halo-workspace-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&dir).unwrap();
        Self(dir)
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

fn key(root: &Path) -> Key {
    Key {
        root: root.to_owned(),
        revision: 0,
        ignore: vec!["build".into()],
    }
}

#[test]
fn breadth_first_names_paths_and_ignored_containers() {
    let fixture = Fixture::new();
    let root = &fixture.0;
    for dir in ["build/hidden", ".hidden/hidden", "src/深层/文档"] {
        fs::create_dir_all(root.join(dir)).unwrap();
    }
    fs::write(root.join("src/Ünicode 名.txt"), []).unwrap();
    let mut workspace = index::Workspace::default();
    let (tree, cached, scanned) = workspace.search(key(root), "").unwrap();
    assert!(!cached);
    assert_eq!(scanned, 6);
    assert_eq!(tree.len(), 6);
    assert!(tree[..3]
        .iter()
        .any(|v| v["name"] == "build" && v["dir"] == true));
    assert!(tree[..3].iter().any(|v| v["name"] == ".hidden"));
    assert_eq!(tree[5]["name"], "文档");
    let (tree, cached, _) = workspace.search(key(root), "üNICODE 名").unwrap();
    assert!(cached);
    assert_eq!(
        tree,
        [
            json!({"dir":false,"name":"Ünicode 名.txt","path":root.join("src").join("Ünicode 名.txt")})
        ]
    );
    let needle = format!("hidden {}", root.display());
    let visible = workspace.search(key(root), &needle).unwrap().0;
    assert_eq!(visible.len(), 1);
    assert_eq!(visible[0]["name"], ".hidden");
    let mut unignored = key(root);
    unignored.ignore.clear();
    let (tree, cached, _) = workspace.search(unignored, &needle).unwrap();
    assert!(!cached);
    assert_eq!(tree.len(), 2);
}

#[test]
fn stops_at_forty_then_resumes_without_duplicates() {
    let fixture = Fixture::new();
    let root = &fixture.0;
    for i in 0..97 {
        fs::write(root.join(format!("item-{i:03}")), []).unwrap();
    }
    fs::create_dir_all(root.join("child/nested")).unwrap();
    let mut workspace = index::Workspace::default();
    let (first, _, scanned) = workspace.search(key(root), "").unwrap();
    assert_eq!(first.len(), 40);
    assert_eq!(scanned, 40);
    assert_eq!(
        workspace.search(key(root), "").unwrap(),
        (first.clone(), true, scanned)
    );
    let needle = format!("nested {}", root.display());
    let (tree, cached, scanned) = workspace.search(key(root), &needle).unwrap();
    assert!(cached);
    assert_eq!(tree.len(), 1);
    assert_eq!(scanned, 99);
    assert_eq!(workspace.search(key(root), "").unwrap().0, first);
    assert_eq!(
        workspace.search(key(root), "no matching file").unwrap(),
        (vec![], true, 99)
    );
}

#[test]
fn changed_prefix_invalidates_a_suspended_search() {
    let fixture = Fixture::new();
    let root = &fixture.0;
    for i in 0..41 {
        fs::write(root.join(format!("row-{i}")), []).unwrap();
    }
    let mut workspace = index::Workspace::default();
    let (first, _, _) = workspace.search(key(root), "").unwrap();
    fs::remove_file(first[0]["path"].as_str().unwrap()).unwrap();
    assert_eq!(
        workspace.search(key(root), "not a match"),
        Err("tree_changed")
    );
    let (rows, cached, scanned) = workspace.search(key(root), "").unwrap();
    assert!(!cached);
    assert_eq!(scanned, 40);
    assert!(!rows.contains(&first[0]));
}

#[test]
fn identity_revision_and_root_change_invalidate() {
    let fixture = Fixture::new();
    let old = fixture.0.join("old");
    let root = fixture.0.join("current");
    let mut workspace = index::Workspace::default();
    fs::create_dir_all(root.join("first")).unwrap();
    workspace.search(key(&root), "").unwrap();
    fs::rename(&root, &old).unwrap();
    fs::create_dir_all(root.join("second")).unwrap();
    let (tree, cached, _) = workspace.search(key(&root), "").unwrap();
    assert!(!cached);
    assert_eq!(tree[0]["name"], "second");
    fs::create_dir(root.join("third")).unwrap();
    let mut revision = key(&root);
    revision.revision += 1;
    let (tree, cached, _) = workspace.search(revision, "").unwrap();
    assert!(!cached);
    assert_eq!(tree.len(), 2);
    let (tree, cached, _) = workspace.search(key(&old), "").unwrap();
    assert!(!cached);
    assert_eq!(tree[0]["name"], "first");
}

#[cfg(unix)]
#[test]
fn links_are_visible_but_never_descended() {
    let fixture = Fixture::new();
    let outside = Fixture::new();
    fs::create_dir(outside.0.join("outside")).unwrap();
    let link = fixture.0.join("link");
    std::os::unix::fs::symlink(&outside.0, &link).unwrap();
    let mut workspace = index::Workspace::default();
    assert_eq!(
        workspace.search(key(&fixture.0), "").unwrap().0,
        [json!({"dir":false,"name":"link","path":link})]
    );
    assert!(workspace.search(key(&link), "").is_err());
}

#[test]
fn watched_protocol_accepts_only_bounded_relative_change_lists() {
    let fixture = Fixture::new();
    let mut request = json!({"op":"searchWatched","id":2,"revision":0,
        "root":fixture.0,"query":"","ignore":[],"changes":[]});
    assert!(parse(&request).unwrap().changes.unwrap().is_empty());
    request["changes"] = json!(vec!["目录/新.txt"; 256]);
    assert_eq!(parse(&request).unwrap().changes.unwrap().len(), 256);
    for changes in [
        json!(null),
        json!("src/file"),
        json!(["valid", 1]),
        json!([""]),
        json!(["/private"]),
        json!([r"C:\private"]),
        json!([r"\\server\share"]),
        json!([r"src\..\private"]),
        json!(["src/./file"]),
        json!(["src//file"]),
        json!(["src/file:stream"]),
        json!(["src/\0file"]),
        json!(vec!["file"; 257]),
    ] {
        request["changes"] = changes;
        let mut out = Vec::new();
        serve(format!("{request}\n").as_bytes(), &mut out).unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&out).unwrap(),
            json!({"id":2,"ok":false,"error":"invalid_request"})
        );
    }
    request["changes"] = json!([]);
    request["op"] = json!("search");
    assert!(parse(&request).is_none());
    request["op"] = json!("searchWatched");
    request.as_object_mut().unwrap().remove("changes");
    assert!(parse(&request).is_none());
}

#[test]
fn private_protocol_rejects_bad_requests_without_disclosing_fields() {
    let fixture = Fixture::new();
    let valid = json!({"op":"search","id":1,"revision":0,"root":fixture.0,"query":"","ignore":[]});
    let mut input = format!("private\n{valid}\r\n");
    for (field, value) in [
        ("op", json!("private")),
        ("id", json!(0)),
        ("revision", json!(-1)),
        ("revision", json!(SAFE_INTEGER + 1)),
        ("root", json!("../private")),
        ("root", json!(fixture.0.join("../private"))),
        ("query", json!(null)),
        ("ignore", json!(["a/b"])),
        ("extra", json!("private")),
    ] {
        let mut bad = valid.clone();
        bad[field] = value;
        input.push_str(&format!("{bad}\n"));
    }
    let mut out = Vec::new();
    serve(input.as_bytes(), &mut out).unwrap();
    let response = String::from_utf8(out).unwrap();
    assert!(!response.contains("private"));
    let rows: Vec<Value> = response
        .lines()
        .map(|s| serde_json::from_str(s).unwrap())
        .collect();
    assert_eq!(rows.len(), 11);
    assert_eq!(
        rows[1],
        json!({"id":1,"ok":true,"cached":false,"scanned":0,"tree":[]})
    );
    assert!(rows
        .iter()
        .enumerate()
        .all(|(i, r)| i == 1 || r["error"] == "invalid_request"));
    for bad in [
        valid.to_string(),
        format!("{}\n{valid}\n", " ".repeat(MAX_LINE)),
    ] {
        let mut out = Vec::new();
        serve(bad.as_bytes(), &mut out).unwrap();
        assert!(out.is_empty());
    }
}
