//! One lazily armed structural watcher per search process. File contents and
//! renderer refreshes are independent of this private name index.
use super::{
    directory,
    index::Workspace,
    watcher::{Changes, Watcher},
    Key, Reply, Request,
};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

#[derive(Default)]
pub struct Service {
    index: Workspace,
    watch: Option<(PathBuf, Watcher)>,
}

impl Service {
    pub fn search(&mut self, id: u64, request: Request<'_>) -> Reply<Value> {
        let Request {
            key,
            query,
            changes,
        } = request;
        let Some(hints) = changes else {
            // Preserve the original revision-only protocol. Never carry its
            // entries across an interval without a structural watch.
            if self.watch.take().is_some() {
                self.index = Workspace::default();
            }
            let (tree, cached, scanned) = self.index.search(key, query)?;
            return Ok(json!({"id":id,"ok":true,"tree":tree,"cached":cached,"scanned":scanned}));
        };

        // Check the handle, not just the spelling of a root that could have
        // been moved away and recreated while the process was idle.
        let root = directory::open(&key.root)?;
        let identity = directory::identity(&root)?;
        if !self
            .watch
            .as_ref()
            .is_some_and(|(path, watcher)| path == &key.root && watcher.identity() == identity)
        {
            self.index = Workspace::default();
            self.watch = Watcher::new(&key.root)
                .ok()
                .filter(|watcher| watcher.identity() == identity)
                .map(|watcher| (key.root.clone(), watcher));
        }

        self.drain(&key, hints);
        let mut refreshed = 0;
        // Recheck after walking: a rename during a cold scan can otherwise
        // leave a plausible but incomplete result, especially a negative hit.
        for _ in 0..2 {
            let watching = self.watch.is_some();
            if !watching {
                self.index = Workspace::default();
            }
            let (tree, cached, scanned) = self.index.search(key.clone(), query)?;
            refreshed += self.index.refreshed();
            if !watching {
                self.index = Workspace::default();
            } else if self.drain(&key, Vec::new()) {
                continue;
            }
            return Ok(
                json!({"id":id,"ok":true,"tree":tree,"cached":cached,"scanned":scanned,
                "watching":watching,"refreshed":refreshed}),
            );
        }
        // A busy tree is safer to read through the uncached JS path.
        self.index = Workspace::default();
        Err("tree_changed")
    }

    fn drain(&mut self, key: &Key, hints: Vec<PathBuf>) -> bool {
        let Some((_, watcher)) = &mut self.watch else {
            return false;
        };
        match watcher.drain() {
            Ok(Changes::Paths(mut paths)) => {
                // Apply duplicate Node and native events in one pass over the index.
                paths.extend(hints);
                paths.retain(|path| visible_parent(path, key));
                if paths.is_empty() {
                    return false;
                }
                self.index.apply_changes(&paths);
            }
            Ok(Changes::Reset) => self.index = Workspace::default(),
            Err(_) => {
                self.watch = None;
                self.index = Workspace::default();
            }
        }
        true
    }
}

// A generated or hidden directory is searchable; its contents are not.
fn visible_parent(path: &Path, key: &Key) -> bool {
    !path.parent().is_some_and(|parent| {
        parent.iter().any(|part| {
            part.to_str()
                .is_some_and(|name| name.starts_with('.') || key.ignore.iter().any(|s| s == name))
        })
    })
}
