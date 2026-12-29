//! Recursive name notifications. The caller checks the root's identity on each
//! request because Windows only reports changes *below* the opened directory.
use std::{
    io,
    path::{Path, PathBuf},
};

#[derive(Debug, PartialEq)]
pub enum Changes {
    Paths(Vec<PathBuf>),
    Reset,
}

#[cfg(not(windows))]
pub struct Watcher(std::convert::Infallible);

#[cfg(not(windows))]
impl Watcher {
    pub fn new(_: &Path) -> io::Result<Self> {
        Err(io::ErrorKind::Unsupported.into())
    }
    pub fn identity(&self) -> [u64; 3] {
        match self.0 {}
    }
    pub fn drain(&mut self) -> io::Result<Changes> {
        match self.0 {}
    }
}

#[cfg(windows)]
pub use win::Watcher;

#[cfg(windows)]
mod win {
    use super::*;
    use crate::directory;
    use std::{
        ffi::c_void,
        fs,
        os::windows::{
            fs::OpenOptionsExt,
            io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle},
        },
        ptr::{null, null_mut},
    };

    const CAPACITY: usize = 64 * 1024; // Also the maximum over SMB.
    const ERROR_NOTIFY_ENUM_DIR: i32 = 1022;
    const ERROR_IO_PENDING: i32 = 997;
    const WAIT_OBJECT_0: u32 = 0;
    const WAIT_TIMEOUT: u32 = 258;

    #[repr(C)]
    struct Overlapped {
        internal: usize,
        internal_high: usize,
        offset: [u32; 2],
        event: RawHandle,
    }

    // OVERLAPPED and its DWORD-aligned buffer share a stable allocation even
    // when a live watcher moves between requests.
    #[repr(C)]
    struct Request {
        op: Overlapped,
        bytes: [u8; CAPACITY],
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateEventW(
            attributes: *const c_void,
            manual: i32,
            signaled: i32,
            name: *const u16,
        ) -> RawHandle;
        fn WaitForSingleObject(event: RawHandle, timeout: u32) -> u32;
        fn ReadDirectoryChangesW(
            directory: RawHandle,
            buffer: *mut c_void,
            size: u32,
            subtree: i32,
            filter: u32,
            returned: *mut u32,
            op: *mut Overlapped,
            callback: *const c_void,
        ) -> i32;
        fn GetOverlappedResult(
            directory: RawHandle,
            op: *mut Overlapped,
            transferred: *mut u32,
            wait: i32,
        ) -> i32;
        fn CancelIoEx(directory: RawHandle, op: *mut Overlapped) -> i32;
    }

    pub struct Watcher {
        file: fs::File,
        identity: [u64; 3],
        event: OwnedHandle,
        request: *mut Request,
        size: u32,
        pending: bool,
    }

    impl Watcher {
        pub fn new(root: &Path) -> io::Result<Self> {
            Self::start(root, CAPACITY as u32)
        }

        fn start(root: &Path, size: u32) -> io::Result<Self> {
            assert!(size > 0 && size as usize <= CAPACITY);
            const BACKUP_SEMANTICS: u32 = 0x02000000;
            const OPEN_REPARSE_POINT: u32 = 0x00200000;
            const OVERLAPPED: u32 = 0x40000000;
            let file = fs::OpenOptions::new()
                .access_mode(1 | 0x80) // FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES
                .share_mode(1 | 2 | 4) // Read, write and delete (including rename).
                .custom_flags(BACKUP_SEMANTICS | OPEN_REPARSE_POINT | OVERLAPPED)
                .open(root)?;
            let meta = file.metadata()?;
            if !meta.is_dir() || directory::linked(&meta) {
                return Err(io::ErrorKind::InvalidInput.into());
            }
            let identity = directory::identity(&file).map_err(io::Error::other)?;
            // SAFETY: unnamed manual-reset event, owned exclusively by this watcher.
            let handle = unsafe { CreateEventW(null(), 1, 0, null()) };
            if handle.is_null() {
                return Err(io::Error::last_os_error());
            }
            let event = unsafe { OwnedHandle::from_raw_handle(handle) };
            let request = Box::into_raw(Box::new(Request {
                op: Overlapped {
                    internal: 0,
                    internal_high: 0,
                    offset: [0; 2],
                    event: handle,
                },
                bytes: [0; CAPACITY],
            }));
            let mut watcher = Self {
                file,
                identity,
                event,
                request,
                size,
                pending: false,
            };
            watcher.arm()?;
            Ok(watcher)
        }

        pub fn identity(&self) -> [u64; 3] {
            self.identity
        }

        fn arm(&mut self) -> io::Result<()> {
            debug_assert!(!self.pending);
            // SAFETY: no previous I/O remains. Windows resets the event and
            // holds both pointers until completion. Drop waits before freeing.
            let ok = unsafe {
                ReadDirectoryChangesW(
                    self.file.as_raw_handle(),
                    (&raw mut (*self.request).bytes).cast(),
                    self.size,
                    1,
                    1 | 2, // FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_DIR_NAME
                    null_mut(),
                    &raw mut (*self.request).op,
                    null(),
                )
            };
            if ok == 0 {
                let error = io::Error::last_os_error();
                if error.raw_os_error() != Some(ERROR_IO_PENDING) {
                    return Err(error);
                }
            }
            self.pending = true;
            Ok(())
        }

        pub fn drain(&mut self) -> io::Result<Changes> {
            if !self.pending {
                return Err(io::ErrorKind::NotConnected.into());
            }
            let mut paths = Vec::new();
            // The kernel queues intervening changes on the same directory handle.
            // Bound work even under continuous writes from another process.
            for _ in 0..32 {
                // SAFETY: one event per request, held until the operation ends.
                match unsafe { WaitForSingleObject(self.event.as_raw_handle(), 0) } {
                    WAIT_TIMEOUT => return Ok(Changes::Paths(paths)),
                    WAIT_OBJECT_0 => self.pending = false,
                    _ => return Err(io::Error::last_os_error()),
                }
                let mut count = 0;
                // SAFETY: the event signaled completion. Do not arm again until
                // the final reference into this batch has gone out of scope.
                let ok = unsafe {
                    GetOverlappedResult(
                        self.file.as_raw_handle(),
                        &raw mut (*self.request).op,
                        &mut count,
                        0,
                    )
                };
                if ok == 0 {
                    let error = io::Error::last_os_error();
                    if error.raw_os_error() != Some(ERROR_NOTIFY_ENUM_DIR) {
                        return Err(error);
                    }
                    count = 0;
                }
                // SAFETY: completed buffer, bounded by the size passed to Windows.
                let bytes = unsafe { &(*self.request).bytes };
                let reset =
                    count > self.size || records(&bytes[..count as usize], &mut paths).is_none();
                if let Err(error) = self.arm() {
                    if error.raw_os_error() != Some(ERROR_NOTIFY_ENUM_DIR) {
                        return Err(error);
                    }
                    self.arm()?;
                    return Ok(Changes::Reset);
                }
                if reset {
                    return Ok(Changes::Reset);
                }
            }
            Ok(Changes::Reset)
        }
    }

    impl Drop for Watcher {
        fn drop(&mut self) {
            // SAFETY: CancelIoEx only requests cancellation. Wait even if the
            // operation won the race. Never free memory still visible to Windows.
            unsafe {
                if self.pending {
                    CancelIoEx(self.file.as_raw_handle(), &raw mut (*self.request).op);
                    if WaitForSingleObject(self.event.as_raw_handle(), u32::MAX) != WAIT_OBJECT_0 {
                        return;
                    }
                }
                drop(Box::from_raw(self.request));
            }
        }
    }

    // FILE_NOTIFY_INFORMATION is a chain of byte offsets. A zero-byte completion
    // signals overflow. Reject a malformed batch as a whole, never a partial diff.
    fn records(mut bytes: &[u8], paths: &mut Vec<PathBuf>) -> Option<()> {
        loop {
            let header = bytes.get(..12)?;
            let word = |i| u32::from_le_bytes(header[i..i + 4].try_into().unwrap()) as usize;
            let next = word(0);
            let length = word(8);
            // Added, removed, renamed from, renamed to. Keep both rename ends.
            if !matches!(word(4), 1 | 2 | 4 | 5) || length % 2 != 0 {
                return None;
            }
            let name = bytes[12..].get(..length)?;
            let units = name
                .as_chunks::<2>()
                .0
                .iter()
                .copied()
                .map(u16::from_le_bytes);
            let path = char::decode_utf16(units)
                .collect::<Result<String, _>>()
                .ok()?;
            if path.contains(['\0', '/', ':'])
                || path.split('\\').any(|part| matches!(part, "" | "." | ".."))
            {
                return None;
            }
            paths.push(PathBuf::from(path));
            if next == 0 {
                return Some(());
            }
            if next < 12 + length || next % 4 != 0 {
                return None;
            }
            bytes = bytes.get(next..)?;
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use crate::tests::Fixture;

        #[test]
        fn tracks_bursts_and_both_ends_of_moves_but_not_content() {
            let fixture = Fixture::new();
            let root = &fixture.0;
            fs::create_dir_all(root.join("src/深层")).unwrap();
            fs::write(root.join("existing"), []).unwrap();
            let mut watcher = Watcher::new(root).unwrap();
            fs::write(root.join("existing"), b"changed").unwrap();
            assert_eq!(watcher.drain().unwrap(), Changes::Paths(vec![]));

            let old = PathBuf::from("src/深层/文档🦀");
            let new = PathBuf::from("src/renamed");
            fs::write(root.join(&old), []).unwrap();
            fs::rename(root.join(&old), root.join(&new)).unwrap();
            fs::remove_file(root.join(&new)).unwrap();
            fs::create_dir(root.join("child")).unwrap();
            fs::rename(root.join("child"), root.join("moved")).unwrap();
            fs::remove_dir(root.join("moved")).unwrap();
            assert_eq!(
                watcher.drain().unwrap(),
                Changes::Paths(vec![
                    old.clone(),
                    old,
                    new.clone(),
                    new,
                    "child".into(),
                    "child".into(),
                    "moved".into(),
                    "moved".into(),
                ])
            );
            for _ in 0..8 {
                fs::write(root.join("next"), []).unwrap();
                fs::remove_file(root.join("next")).unwrap();
                assert_eq!(
                    watcher.drain().unwrap(),
                    Changes::Paths(vec!["next".into(), "next".into()])
                );
            }
            assert_eq!(watcher.drain().unwrap(), Changes::Paths(vec![]));
        }

        #[test]
        fn kernel_overflow_requires_reset_and_rearms() {
            let fixture = Fixture::new();
            let root = &fixture.0;
            let mut watcher = Watcher::start(root, 64).unwrap();
            for i in 0..32 {
                fs::write(root.join(format!("item-{i}")), []).unwrap();
            }
            assert_eq!(watcher.drain().unwrap(), Changes::Reset);
            fs::write(root.join("after"), []).unwrap();
            assert_eq!(
                watcher.drain().unwrap(),
                Changes::Paths(vec!["after".into()])
            );
        }

        #[test]
        fn identity_follows_the_handle_without_blocking_root_replacement() {
            let fixture = Fixture::new();
            let root = fixture.0.join("root");
            let old = fixture.0.join("old");
            fs::create_dir(&root).unwrap();
            let watcher = Watcher::new(&root).unwrap();
            fs::rename(&root, &old).unwrap();
            fs::create_dir(&root).unwrap();
            assert_eq!(
                watcher.identity(),
                directory::identity(&directory::open(&old).unwrap()).unwrap()
            );
            assert_ne!(watcher.identity(), Watcher::new(&root).unwrap().identity());
            fs::remove_dir(&old).unwrap();
            drop(watcher);
            fs::write(&old, []).unwrap();
            assert!(Watcher::new(&old).is_err());
        }

        #[test]
        fn a_junction_is_neither_a_watch_root_nor_a_subtree() {
            use std::os::windows::process::CommandExt;
            let fixture = Fixture::new();
            let root = fixture.0.join("root");
            let outside = fixture.0.join("outside");
            fs::create_dir(&root).unwrap();
            fs::create_dir(&outside).unwrap();
            // Unlike directory symlinks, a junction needs no developer mode.
            let result = std::process::Command::new("cmd.exe")
                .creation_flags(0x08000000) // CREATE_NO_WINDOW
                .current_dir(&fixture.0)
                .args(["/d", "/c", "mklink", "/J", r"root\link", "outside"])
                .output()
                .unwrap();
            assert!(result.status.success());
            assert!(Watcher::new(&root.join("link")).is_err());
            let mut watcher = Watcher::new(&root).unwrap();
            fs::write(outside.join("private"), []).unwrap();
            fs::write(root.join("visible"), []).unwrap();
            assert_eq!(
                watcher.drain().unwrap(),
                Changes::Paths(vec!["visible".into()])
            );
        }

        #[test]
        fn a_cancelled_operation_cannot_be_mistaken_for_an_unchanged_tree() {
            let fixture = Fixture::new();
            let mut watcher = Watcher::new(&fixture.0).unwrap();
            // SAFETY: cancel the outstanding request as Drop would. Its storage
            // stays alive while the real completion is consumed by drain.
            unsafe {
                assert_ne!(
                    CancelIoEx(watcher.file.as_raw_handle(), &raw mut (*watcher.request).op),
                    0
                );
                assert_eq!(
                    WaitForSingleObject(watcher.event.as_raw_handle(), 5000),
                    WAIT_OBJECT_0
                );
            }
            assert_eq!(watcher.drain().unwrap_err().raw_os_error(), Some(995)); // ERROR_OPERATION_ABORTED
            assert!(watcher.drain().is_err());
        }

        #[test]
        fn malformed_records_cannot_escape_the_root_or_hide_a_partial_batch() {
            for input in [
                &[][..],
                &[0; 11],
                &[0, 0, 0, 0, 1, 0, 0, 0, 3, 0, 0, 0, 97, 0, 0],
                &[0, 0, 0, 0, 1, 0, 0, 0, 4, 0, 0, 0, 46, 0, 46, 0],
                &[16, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0, 97, 0, 0, 0],
                &[0, 0, 0, 0, 1, 0, 0, 0, 255, 255, 255, 255],
            ] {
                assert!(records(input, &mut Vec::new()).is_none());
            }
        }
    }
}
