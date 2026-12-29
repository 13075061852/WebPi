use super::{directory, Key, Reply};
use serde_json::{json, Value};
use std::{
    borrow::Cow,
    collections::{HashMap, HashSet, VecDeque},
    fs,
    path::{is_separator, Component, Path, PathBuf},
    rc::Rc,
};

const LIMIT: usize = 40;
const MAX_ENTRIES: usize = 200_000;
const MAX_BYTES: usize = 64 * 1024 * 1024;
type Matches = (Vec<Value>, bool, usize);

#[derive(Default)]
pub struct Workspace {
    index: Option<Index>,
    refreshed: usize,
}

struct Index {
    key: Key,
    canonical: PathBuf,
    identity: [u64; 3],
    directories: HashMap<Rc<str>, Listing>,
    entries: usize,
    bytes: usize,
}

#[derive(Default)]
struct Listing {
    rows: Vec<Row>,
    // Resume at rows.len() after an early hit, without keeping an OS handle.
    complete: bool,
    bytes: usize,
}

struct Row {
    path: Rc<str>,
    label: Box<str>,
    name_at: usize,
    dir: bool,
    descend: bool,
}

impl Row {
    fn name(&self) -> &str {
        &self.path[self.name_at..]
    }
}

struct Search<'a> {
    needle: &'a str,
    pending: VecDeque<Rc<str>>,
    tree: Vec<Value>,
}

impl Search<'_> {
    fn collect(&mut self, row: &Row) -> bool {
        if row.descend {
            self.pending.push_back(row.path.clone());
        }
        if row.label.contains(self.needle) {
            self.tree
                .push(json!({"name":row.name(),"path":&*row.path,"dir":row.dir}));
        }
        self.tree.len() == LIMIT
    }
}

impl Workspace {
    pub fn refreshed(&self) -> usize {
        self.refreshed
    }

    pub fn apply_changes(&mut self, paths: &[PathBuf]) {
        if let Some(index) = &mut self.index {
            if !paths.is_empty() && index.invalidate(paths).is_none() {
                self.index = None;
            }
        }
    }

    pub fn search(&mut self, key: Key, query: &str) -> Reply<Matches> {
        // Drop the previous index on any failure. Never cache partial errors or mix roots.
        self.refreshed = 0;
        let previous = self.index.take();
        let root = directory::open(&key.root)?;
        let identity = directory::identity(&root)?;
        let canonical = fs::canonicalize(&key.root).map_err(|_| "invalid_root")?;
        let previous =
            previous.filter(|i| i.key == key && i.canonical == canonical && i.identity == identity);
        let cached = previous.is_some();
        let mut index = previous.unwrap_or_else(|| Index {
            key,
            canonical,
            identity,
            directories: HashMap::new(),
            entries: 0,
            bytes: 0,
        });
        let tree = index.find(&query.to_lowercase(), &mut self.refreshed)?;
        let scanned = index.entries;
        self.index = Some(index);
        Ok((tree, cached, scanned))
    }
}

// Only fold watcher paths for invalidation. Results and cache lookups always
// use the exact spelling from the parent listing, including after case renames.
fn event_key(path: &Path) -> Cow<'_, Path> {
    #[cfg(windows)]
    return Cow::Owned(PathBuf::from(path.to_string_lossy().to_uppercase()));
    #[cfg(not(windows))]
    Cow::Borrowed(path)
}

// Windows can report the DOS alias instead of the long name. The old path
// may no longer exist, so resolving it after a delete or rename is unreliable.
fn possible_short_name(part: &str) -> bool {
    let (stem, extension) = part.split_once('.').unwrap_or((part, ""));
    let Some((prefix, number)) = stem.rsplit_once('~') else {
        return false;
    };
    !prefix.is_empty()
        && !number.is_empty()
        && number.bytes().all(|b| b.is_ascii_digit())
        && stem.chars().count() <= 8
        && extension.chars().count() <= 3
        && !extension.contains('.')
        && !part.contains([' ', '+', ',', ';', '=', '[', ']'])
}

impl Index {
    fn invalidate(&mut self, paths: &[PathBuf]) -> Option<()> {
        // A changed item may have been a whole directory, even when a file
        // (or a different directory with the same name) now occupies its path.
        let mut changed = HashSet::new();
        let mut parents = HashSet::new();
        for path in paths {
            let raw = path.to_str()?;
            if raw.contains('\0')
                || (cfg!(windows) && raw.contains(':'))
                || raw.split(is_separator).any(|p| {
                    matches!(p, "" | "." | "..") || (cfg!(windows) && possible_short_name(p))
                })
                || !path.components().all(|c| matches!(c, Component::Normal(_)))
            {
                return None;
            }
            let path = event_key(path);
            parents.insert(path.parent()?.to_owned());
            changed.insert(path.into_owned());
        }
        // One pass over cached directories, even for a burst of duplicate
        // events. Keep unrelated descendants of a dirty parent available.
        self.directories.retain(|dir, listing| {
            let relative = Path::new(&**dir).strip_prefix(&self.key.root).unwrap();
            let key = event_key(relative);
            if parents.contains(&*key) || key.ancestors().any(|p| changed.contains(p)) {
                self.entries -= listing.rows.len();
                self.bytes -= listing.bytes;
                false
            } else {
                true
            }
        });
        Some(())
    }

    fn find(&mut self, needle: &str, refreshed: &mut usize) -> Reply<Vec<Value>> {
        // Replay the current parent order on every search. A rename or a new
        // sibling can change BFS order even for entirely unchanged listings.
        let root = self.key.root.to_str().ok_or("invalid_name")?;
        let mut search = Search {
            needle,
            pending: VecDeque::from([Rc::from(root)]),
            tree: Vec::new(),
        };
        while let Some(dir) = search.pending.pop_front() {
            if let Some(listing) = self.directories.get(&dir) {
                if listing.rows.iter().any(|row| search.collect(row)) {
                    break;
                }
                if listing.complete {
                    continue;
                }
            }
            self.extend(dir, &mut search, refreshed)?;
            if search.tree.len() == LIMIT {
                break;
            }
        }
        Ok(search.tree)
    }

    fn extend(
        &mut self,
        path: Rc<str>,
        search: &mut Search<'_>,
        refreshed: &mut usize,
    ) -> Reply<()> {
        let dir = Path::new(&*path);
        let _guard = directory::open(dir)?;
        let relative = dir
            .strip_prefix(&self.key.root)
            .map_err(|_| "invalid_path")?;
        let expected = self.canonical.join(relative);
        if !fs::canonicalize(dir).is_ok_and(|real| real == expected) {
            return Err("tree_changed");
        }
        let entries = fs::read_dir(dir).map_err(|_| "unreadable")?;
        *refreshed += 1;
        let listing = self.directories.entry(path).or_insert_with_key(|path| {
            // Include map capacity and key storage even if its parent is
            // invalidated and this directory retains the only path reference.
            let bytes = path.len() + 2 * (size_of::<(Rc<str>, Listing)>() + size_of::<usize>());
            self.bytes += bytes;
            Listing {
                bytes,
                ..Default::default()
            }
        });
        if self.bytes > MAX_BYTES {
            return Err("index_limit");
        }
        let offset = listing.rows.len();
        // libuv preserves Windows enumeration order. Unix scandir sorts bytewise.
        #[cfg(not(windows))]
        let entries = {
            let mut entries = entries
                .take(MAX_ENTRIES + 1)
                .collect::<Result<Vec<_>, _>>()
                .map_err(|_| "unreadable")?;
            if entries.len() > MAX_ENTRIES {
                return Err("index_limit");
            }
            entries.sort_unstable_by_key(|entry| entry.file_name());
            entries.into_iter().map(Ok::<_, std::io::Error>)
        };
        let mut count = 0;
        for entry in entries {
            let entry = entry.map_err(|_| "unreadable")?;
            let name = entry
                .file_name()
                .into_string()
                .map_err(|_| "invalid_name")?;
            let mut directory = entry.file_type().map_err(|_| "unreadable")?.is_dir();
            if directory {
                directory = !directory::linked(&entry.metadata().map_err(|_| "unreadable")?);
            }
            count += 1;
            if count <= offset {
                let previous = &listing.rows[count - 1];
                if previous.name() != name || previous.dir != directory {
                    return Err("tree_changed");
                }
                continue;
            }
            let path = entry
                .path()
                .into_os_string()
                .into_string()
                .map_err(|_| "invalid_name")?;
            let mut label = format!("{name} {path}");
            if label.is_ascii() {
                label.make_ascii_lowercase();
            } else {
                label = label.to_lowercase();
            }
            let descend = directory && !name.starts_with('.') && !self.key.ignore.contains(&name);
            let bytes = path.len()
                + label.len()
                + 2 * (size_of::<Row>() + size_of::<usize>())
                + if descend { 2 * size_of::<Rc<str>>() } else { 0 };
            if self.entries >= MAX_ENTRIES || self.bytes + bytes > MAX_BYTES {
                return Err("index_limit");
            }
            self.entries += 1;
            listing.bytes += bytes;
            self.bytes += bytes;
            let row = Row {
                name_at: path.len() - name.len(),
                path: path.into(),
                label: label.into(),
                dir: directory,
                descend,
            };
            let full = search.collect(&row);
            listing.rows.push(row);
            if full {
                return Ok(());
            }
        }
        if count < offset {
            return Err("tree_changed");
        }
        listing.complete = true;
        Ok(())
    }
}

#[cfg(test)]
mod tests;
