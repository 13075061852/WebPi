//! Directory-only operations. Never hold open handles between search requests.
use super::Reply;
use std::{fs, path::Path};

pub fn linked(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & 0x400 != 0 // FILE_ATTRIBUTE_REPARSE_POINT, including junctions
    }
    #[cfg(not(windows))]
    meta.is_symlink()
}

// Hold a directory without delete sharing only while it is being enumerated.
// OPEN_REPARSE_POINT ensures a swapped directory cannot redirect the handle.
pub fn open(path: &Path) -> Reply<fs::File> {
    #[cfg(windows)]
    let file = {
        use std::os::windows::fs::OpenOptionsExt;
        const DIRECTORY: u32 = 0x02000000; // FILE_FLAG_BACKUP_SEMANTICS
        const NO_FOLLOW: u32 = 0x00200000; // FILE_FLAG_OPEN_REPARSE_POINT
        fs::OpenOptions::new()
            .access_mode(0x80) // FILE_READ_ATTRIBUTES
            .share_mode(1 | 2)
            .custom_flags(DIRECTORY | NO_FOLLOW)
            .open(path)
    };
    #[cfg(not(windows))]
    let file = {
        let meta = fs::symlink_metadata(path).map_err(|_| "unreadable")?;
        if !meta.is_dir() || linked(&meta) {
            return Err("tree_changed");
        }
        fs::File::open(path)
    };
    let file = file.map_err(|_| "unreadable")?;
    let meta = file.metadata().map_err(|_| "unreadable")?;
    if !meta.is_dir() || linked(&meta) {
        return Err("tree_changed");
    }
    Ok(file)
}

// Creation and modification timestamps can survive replacement, notably on NTFS.
// FileIdInfo includes both the volume serial and the file identifier.
#[cfg(windows)]
pub fn identity(file: &fs::File) -> Reply<[u64; 3]> {
    use std::{ffi::c_void, os::windows::io::AsRawHandle};
    #[link(name = "kernel32")]
    extern "system" {
        fn GetFileInformationByHandleEx(
            handle: *mut c_void,
            class: u32,
            buffer: *mut c_void,
            len: u32,
        ) -> i32;
    }
    const FILE_ID_INFO: u32 = 18;
    let mut id = [0_u64; 3];
    // SAFETY: the file owns the live handle, and id is an aligned, writable
    // FILE_ID_INFO-sized buffer (8-byte volume serial + 16-byte identifier).
    let ok = unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FILE_ID_INFO,
            id.as_mut_ptr().cast(),
            size_of_val(&id) as u32,
        )
    };
    if ok == 0 {
        Err("identity_unavailable")
    } else {
        Ok(id)
    }
}

#[cfg(unix)]
pub fn identity(file: &fs::File) -> Reply<[u64; 3]> {
    use std::os::unix::fs::MetadataExt;
    let meta = file.metadata().map_err(|_| "identity_unavailable")?;
    Ok([meta.dev(), meta.ino(), 0])
}
