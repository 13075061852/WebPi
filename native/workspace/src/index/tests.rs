use super::*;
use crate::tests::Fixture;

fn key(root: &Path) -> Key {
    Key {
        root: root.to_owned(),
        ignore: vec!["build".into()],
        revision: 0,
    }
}

// A complete incremental scan must have the same order, row count and
// accounting as a fresh one. A second identical query must not enumerate.
fn compare(workspace: &mut Workspace, root: &Path, changed: &[&str], refreshed: usize) {
    workspace.apply_changes(&changed.iter().map(PathBuf::from).collect::<Vec<_>>());
    let mut fresh = Workspace::default();
    let (tree, _, scanned) = fresh.search(key(root), "").unwrap();
    assert!(tree.len() < LIMIT);
    let expected = (tree, true, scanned);
    assert_eq!(workspace.search(key(root), "").unwrap(), expected);
    assert_eq!(workspace.refreshed(), refreshed);
    assert_eq!(
        workspace.index.as_ref().unwrap().bytes,
        fresh.index.unwrap().bytes
    );
    assert_eq!(workspace.search(key(root), "").unwrap(), expected);
    assert_eq!(workspace.refreshed(), 0);
}

#[test]
fn file_events_refresh_only_the_parent_even_at_root() {
    let fixture = Fixture::new();
    let root = &fixture.0;
    for dir in ["src/nested", "sibling", "build", ".hidden"] {
        fs::create_dir_all(root.join(dir)).unwrap();
        fs::write(root.join(dir).join("keep.txt"), []).unwrap();
    }
    let mut workspace = Workspace::default();
    assert_eq!(workspace.search(key(root), "").unwrap().2, 7);
    assert_eq!(workspace.refreshed(), 4);
    fs::write(root.join("src/新.txt"), []).unwrap();
    compare(&mut workspace, root, &["src/新.txt", "src/新.txt"], 1);
    fs::rename(root.join("src/新.txt"), root.join("src/new")).unwrap();
    compare(&mut workspace, root, &["src/新.txt", "src/new"], 1);
    fs::remove_file(root.join("src/new")).unwrap();
    compare(&mut workspace, root, &["src/new"], 1);
    fs::write(root.join("root.txt"), []).unwrap();
    compare(&mut workspace, root, &["root.txt"], 1);
    fs::write(root.join("build/ignored"), []).unwrap();
    compare(&mut workspace, root, &["build/ignored", ".hidden/sub"], 0);
    fs::create_dir(root.join(".generated")).unwrap();
    compare(&mut workspace, root, &[".generated"], 1);
}

#[test]
fn directory_moves_case_renames_and_replacements_drop_old_descendants() {
    let fixture = Fixture::new();
    let root = &fixture.0;
    for dir in ["a/tree/deep", "a/treehouse/deep", "b/keep"] {
        fs::create_dir_all(root.join(dir)).unwrap();
        fs::write(root.join(dir).join("original"), []).unwrap();
    }
    let mut workspace = Workspace::default();
    workspace.search(key(root), "").unwrap();
    fs::rename(root.join("a/tree"), root.join("b/TREE")).unwrap();
    compare(
        &mut workspace,
        root,
        &["a/tree", "a/tree/deep", "b/TREE"],
        4,
    );
    fs::rename(root.join("b/TREE"), root.join("b/stage")).unwrap();
    fs::rename(root.join("b/stage"), root.join("b/tree")).unwrap();
    compare(&mut workspace, root, &["b/TREE", "b/tree"], 3);
    fs::rename(root.join("b/tree"), root.join(".retired")).unwrap();
    fs::create_dir_all(root.join("b/tree/deep")).unwrap();
    fs::write(root.join("b/tree/deep/replacement"), []).unwrap();
    compare(&mut workspace, root, &["b/tree", ".retired"], 4);
    fs::rename(root.join("b/tree"), root.join(".retired/second")).unwrap();
    fs::write(root.join("b/tree"), []).unwrap();
    compare(&mut workspace, root, &["b/tree"], 1);
    fs::remove_file(root.join("b/tree")).unwrap();
    fs::create_dir_all(root.join("b/tree/new")).unwrap();
    compare(&mut workspace, root, &["b/tree"], 3);
}

#[test]
fn changed_branches_replay_in_bfs_order_and_resume_at_the_correct_row() {
    let fixture = Fixture::new();
    let root = &fixture.0;
    for dir in ["a", "b", "c"] {
        fs::create_dir(root.join(dir)).unwrap();
    }
    for i in 0..70 {
        fs::write(root.join(format!("b/hit-{i:02}")), []).unwrap();
    }
    let mut workspace = Workspace::default();
    let (first, _, scanned) = workspace.search(key(root), "hit-").unwrap();
    assert_eq!(scanned, 3 + LIMIT);
    assert_eq!(workspace.refreshed(), 3);
    fs::write(root.join("a/hit-new"), []).unwrap();
    fs::write(root.join("c/hit-late"), []).unwrap();
    workspace.apply_changes(&["a/hit-new".into(), "c/hit-late".into()]);
    let (rows, cached, scanned) = workspace.search(key(root), "hit-").unwrap();
    assert!(cached);
    assert_eq!(rows[0]["name"], "hit-new");
    assert_eq!(rows[1..], first[..LIMIT - 1]);
    assert_eq!(scanned, 3 + LIMIT + 1);
    assert_eq!(workspace.refreshed(), 1);
    let removed = Path::new(first[0]["path"].as_str().unwrap());
    fs::remove_file(removed).unwrap();
    workspace.apply_changes(&[removed.strip_prefix(root).unwrap().into()]);
    let (rows, _, scanned) = workspace.search(key(root), "hit-").unwrap();
    assert_eq!(rows[1..], first[1..]);
    assert_eq!(scanned, 3 + LIMIT);
    assert_eq!(workspace.refreshed(), 1);
    let (tail, _, scanned) = workspace.search(key(root), "hit-late").unwrap();
    assert_eq!(tail.len(), 1);
    assert_eq!(scanned, 3 + 69 + 2);
    assert_eq!(workspace.refreshed(), 2);
    assert_eq!(workspace.search(key(root), "hit-").unwrap().0, rows);
    assert_eq!(workspace.refreshed(), 0);
}

#[test]
fn invalid_change_drops_the_cache() {
    let fixture = Fixture::new();
    let root = &fixture.0;
    let mut workspace = Workspace::default();
    workspace.search(key(root), "").unwrap();
    for invalid in ["", ".", "..", "/root", "a/../b", "a/./b", "a//b", "a\0b"] {
        workspace.apply_changes(&["valid".into(), invalid.into()]);
        assert!(!workspace.search(key(root), "").unwrap().1, "{invalid:?}");
    }
}

#[test]
#[cfg(windows)]
fn short_alias_in_any_component_forces_rebuild_but_ordinary_tildes_do_not() {
    let fixture = Fixture::new();
    let root = &fixture.0;
    fs::create_dir(root.join("Long directory")).unwrap();
    let mut workspace = Workspace::default();
    workspace.search(key(root), "").unwrap();
    fs::write(root.join("Long directory/new.txt"), []).unwrap();
    workspace.apply_changes(&["LONGDI~1/new.txt".into()]);
    let (rows, cached, scanned) = workspace.search(key(root), "new.txt").unwrap();
    assert!(!cached);
    assert_eq!((rows.len(), scanned, workspace.refreshed()), (1, 2, 2));
    for alias in ["ABCDEF~1", "src/ab12cd~2.TXT", "a~123456"] {
        workspace.apply_changes(&[alias.into()]);
        assert!(!workspace.search(key(root), "").unwrap().1, "{alias:?}");
    }
    for ordinary in [
        "draft~",
        "alpha~beta",
        "too-long~1",
        "file~1.json",
        "a~1.more.txt",
        "x~2b",
    ] {
        fs::write(root.join(ordinary), []).unwrap();
        compare(&mut workspace, root, &[ordinary], 1);
    }
}

#[test]
fn limits_do_not_return_or_reuse_incomplete_results() {
    let fixture = Fixture::new();
    let root = &fixture.0;
    for i in 0..41 {
        fs::write(root.join(format!("item-{i}")), []).unwrap();
    }
    for memory_limit in [true, false] {
        let mut workspace = Workspace::default();
        workspace.search(key(root), "").unwrap();
        let index = workspace.index.as_mut().unwrap();
        if memory_limit {
            index.bytes = MAX_BYTES;
        } else {
            index.entries = MAX_ENTRIES;
        }
        assert_eq!(workspace.search(key(root), "no match"), Err("index_limit"));
        assert!(workspace.index.is_none());
        assert_eq!(
            workspace.search(key(root), "no match").unwrap(),
            (vec![], false, 41)
        );
    }
}
