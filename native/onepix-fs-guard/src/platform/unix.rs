use super::{FileIdentity, NativeError};
use std::collections::BTreeSet;
use std::ffi::{CStr, CString};
use std::fs::File;
use std::io;
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::path::{Component, Path};

pub fn open_root(path: &Path) -> Result<File, NativeError> {
    if !path.is_absolute() {
        return Err(NativeError::InvalidRoot);
    }
    let slash = CString::new("/").expect("fixed root path");
    let fd = unsafe {
        libc::open(
            slash.as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_CLOEXEC | libc::O_NOFOLLOW,
        )
    };
    if fd < 0 {
        return Err(NativeError::InvalidRoot);
    }
    let mut directory = unsafe { File::from_raw_fd(fd) };
    for component in path.components() {
        match component {
            Component::RootDir => {}
            Component::Normal(segment) => {
                let name =
                    CString::new(segment.as_bytes()).map_err(|_| NativeError::InvalidRoot)?;
                directory = open_dir_at(&directory, &name).map_err(|_| NativeError::InvalidRoot)?;
            }
            _ => return Err(NativeError::InvalidRoot),
        }
    }
    verify_directory(&directory)?;
    Ok(directory)
}

pub fn identity(file: &File) -> Result<FileIdentity, NativeError> {
    let metadata = file.metadata().map_err(|_| NativeError::Io)?;
    Ok(FileIdentity {
        volume: metadata.dev(),
        mount: mount_identity(file)?,
        file: (metadata.ino() as u128).to_be_bytes(),
    })
}

pub fn open_or_create_dir(parent: &File, name: &CStr) -> Result<File, NativeError> {
    let result = unsafe { libc::mkdirat(parent.as_raw_fd(), name.as_ptr(), 0o700) };
    if result != 0 && io::Error::last_os_error().raw_os_error() != Some(libc::EEXIST) {
        return Err(NativeError::Io);
    }
    open_dir_at(parent, name)
}

pub fn create_dir_exclusive(parent: &File, name: &CStr) -> Result<File, NativeError> {
    if unsafe { libc::mkdirat(parent.as_raw_fd(), name.as_ptr(), 0o700) } != 0 {
        return match io::Error::last_os_error().raw_os_error() {
            Some(libc::EEXIST) => Err(NativeError::Exists),
            _ => Err(NativeError::Io),
        };
    }
    #[cfg(test)]
    if TEST_BLOCK_AFTER_SLOT_MKDIR.swap(false, std::sync::atomic::Ordering::SeqCst) {
        TEST_BLOCK_AFTER_SLOT_MKDIR_ENTERED.store(true, std::sync::atomic::Ordering::SeqCst);
        std::thread::sleep(std::time::Duration::from_secs(30));
    }
    #[cfg(test)]
    if TEST_FAIL_SLOT_OPEN.with(|fail| fail.replace(false)) {
        return Err(NativeError::CreatedButUnopened);
    }
    open_dir_at(parent, name).map_err(|_| NativeError::CreatedButUnopened)
}

#[cfg(target_os = "linux")]
fn mount_identity(file: &File) -> Result<u64, NativeError> {
    let empty = CString::new("").expect("fixed empty path");
    let mut stat: libc::statx = unsafe { std::mem::zeroed() };
    let result = unsafe {
        libc::statx(
            file.as_raw_fd(),
            empty.as_ptr(),
            libc::AT_EMPTY_PATH | libc::AT_SYMLINK_NOFOLLOW,
            libc::STATX_MNT_ID,
            &mut stat,
        )
    };
    if result == 0 && stat.stx_mask & libc::STATX_MNT_ID != 0 {
        Ok(stat.stx_mnt_id)
    } else {
        Err(NativeError::Unsupported)
    }
}

#[cfg(target_os = "macos")]
fn mount_identity(file: &File) -> Result<u64, NativeError> {
    let mut stat: libc::statfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::fstatfs(file.as_raw_fd(), &mut stat) } != 0 {
        return Err(NativeError::Unsupported);
    }
    let fsid: [i32; 2] = unsafe { std::mem::transmute(stat.f_fsid) };
    Ok(((fsid[0] as u32 as u64) << 32) | fsid[1] as u32 as u64)
}

#[cfg(test)]
thread_local! {
    static TEST_FAIL_SLOT_OPEN: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

#[cfg(test)]
pub(crate) fn fail_next_created_directory_open() {
    TEST_FAIL_SLOT_OPEN.with(|fail| fail.set(true));
}

#[cfg(test)]
static TEST_BLOCK_AFTER_SLOT_MKDIR: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);
#[cfg(test)]
static TEST_BLOCK_AFTER_SLOT_MKDIR_ENTERED: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

#[cfg(test)]
pub(crate) fn block_after_next_created_directory() {
    TEST_BLOCK_AFTER_SLOT_MKDIR_ENTERED.store(false, std::sync::atomic::Ordering::SeqCst);
    TEST_BLOCK_AFTER_SLOT_MKDIR.store(true, std::sync::atomic::Ordering::SeqCst);
}

#[cfg(test)]
pub(crate) fn created_directory_block_entered() -> bool {
    TEST_BLOCK_AFTER_SLOT_MKDIR_ENTERED.load(std::sync::atomic::Ordering::SeqCst)
}

pub fn open_dir_at(parent: &File, name: &CStr) -> Result<File, NativeError> {
    let fd = unsafe {
        libc::openat(
            parent.as_raw_fd(),
            name.as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_CLOEXEC | libc::O_NOFOLLOW,
        )
    };
    if fd < 0 {
        return match io::Error::last_os_error().raw_os_error() {
            Some(libc::ENOENT) => Err(NativeError::NotFound),
            Some(libc::ELOOP) | Some(libc::ENOTDIR) => Err(NativeError::InvalidEntry),
            _ => Err(NativeError::Io),
        };
    }
    let file = unsafe { File::from_raw_fd(fd) };
    verify_directory(&file)?;
    Ok(file)
}

pub fn create_file_exclusive(parent: &File, name: &CStr) -> Result<File, NativeError> {
    let fd = unsafe {
        libc::openat(
            parent.as_raw_fd(),
            name.as_ptr(),
            libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_CLOEXEC | libc::O_NOFOLLOW,
            0o600,
        )
    };
    if fd < 0 {
        return match io::Error::last_os_error().raw_os_error() {
            Some(libc::EEXIST) => Err(NativeError::Exists),
            Some(libc::ELOOP) => Err(NativeError::InvalidEntry),
            _ => Err(NativeError::Io),
        };
    }
    let file = unsafe { File::from_raw_fd(fd) };
    verify_regular(&file)?;
    Ok(file)
}

pub fn open_or_create_regular(parent: &File, name: &CStr) -> Result<File, NativeError> {
    let fd = unsafe {
        libc::openat(
            parent.as_raw_fd(),
            name.as_ptr(),
            libc::O_RDWR | libc::O_CREAT | libc::O_EXCL | libc::O_CLOEXEC | libc::O_NOFOLLOW,
            0o600,
        )
    };
    // Separate first creation from opening the winner's file: concurrent
    // O_CREAT | O_NOFOLLOW opens can return ENOENT on an unchanged macOS parent.
    let fd = if fd < 0 && io::Error::last_os_error().raw_os_error() == Some(libc::EEXIST) {
        unsafe {
            libc::openat(
                parent.as_raw_fd(),
                name.as_ptr(),
                libc::O_RDWR | libc::O_CLOEXEC | libc::O_NOFOLLOW,
            )
        }
    } else {
        fd
    };
    if fd < 0 {
        return match io::Error::last_os_error().raw_os_error() {
            Some(libc::ELOOP) => Err(NativeError::InvalidEntry),
            _ => Err(NativeError::Io),
        };
    }
    let file = unsafe { File::from_raw_fd(fd) };
    verify_regular(&file)?;
    Ok(file)
}

pub fn open_regular_at(parent: &File, name: &CStr) -> Result<File, NativeError> {
    let fd = unsafe {
        libc::openat(
            parent.as_raw_fd(),
            name.as_ptr(),
            libc::O_RDONLY | libc::O_CLOEXEC | libc::O_NOFOLLOW | libc::O_NONBLOCK,
        )
    };
    if fd < 0 {
        return match io::Error::last_os_error().raw_os_error() {
            Some(libc::ENOENT) => Err(NativeError::NotFound),
            Some(libc::ELOOP) => Err(NativeError::InvalidEntry),
            _ => Err(NativeError::Io),
        };
    }
    let file = unsafe { File::from_raw_fd(fd) };
    verify_regular(&file)?;
    Ok(file)
}

pub fn verify_regular(file: &File) -> Result<(), NativeError> {
    let metadata = file.metadata().map_err(|_| NativeError::Io)?;
    if metadata.file_type().is_file() && metadata.nlink() == 1 {
        Ok(())
    } else {
        Err(NativeError::InvalidEntry)
    }
}

pub fn revalidate_at(
    parent: &File,
    name: &CStr,
    expected: FileIdentity,
    directory: bool,
) -> Result<(), NativeError> {
    let opened = if directory {
        open_dir_at(parent, name)?
    } else {
        open_regular_at(parent, name)?
    };
    if identity(&opened)? == expected {
        Ok(())
    } else {
        Err(NativeError::IdentityChanged)
    }
}

pub fn sync_dir(directory: &File) -> Result<(), NativeError> {
    directory
        .sync_all()
        .map_err(|error| match error.raw_os_error() {
            Some(libc::EINVAL) | Some(libc::ENOTSUP) => NativeError::Unsupported,
            _ => NativeError::Io,
        })
}

pub fn tree_contains_exactly(
    root: &File,
    expected_artifacts: &[&str],
    marker: &str,
) -> Result<bool, NativeError> {
    let mut expected_files = expected_artifacts
        .iter()
        .map(|path| (*path).to_owned())
        .collect::<BTreeSet<_>>();
    expected_files.insert(marker.to_owned());
    let mut expected_directories = BTreeSet::new();
    for path in expected_artifacts {
        let mut prefix = String::new();
        let segments = path.split('/').collect::<Vec<_>>();
        for segment in &segments[..segments.len().saturating_sub(1)] {
            if !prefix.is_empty() {
                prefix.push('/');
            }
            prefix.push_str(segment);
            expected_directories.insert(prefix.clone());
        }
    }
    let mut files = BTreeSet::new();
    let mut directories = BTreeSet::new();
    walk_tree(root, identity(root)?, "", &mut files, &mut directories)?;
    Ok(files == expected_files && directories == expected_directories)
}

fn walk_tree(
    directory: &File,
    root_identity: FileIdentity,
    prefix: &str,
    files: &mut BTreeSet<String>,
    directories: &mut BTreeSet<String>,
) -> Result<(), NativeError> {
    let duplicate = unsafe { libc::dup(directory.as_raw_fd()) };
    if duplicate < 0 {
        return Err(NativeError::Io);
    }
    let stream = unsafe { libc::fdopendir(duplicate) };
    if stream.is_null() {
        unsafe { libc::close(duplicate) };
        return Err(NativeError::Io);
    }
    let result = (|| {
        loop {
            let entry = unsafe { libc::readdir(stream) };
            if entry.is_null() {
                break;
            }
            let name = unsafe { CStr::from_ptr((*entry).d_name.as_ptr()) };
            if name.to_bytes() == b"." || name.to_bytes() == b".." {
                continue;
            }
            let text = name.to_str().map_err(|_| NativeError::InvalidEntry)?;
            let path = if prefix.is_empty() {
                text.to_owned()
            } else {
                format!("{prefix}/{text}")
            };
            match open_dir_at(directory, name) {
                Ok(child) => {
                    let child_identity = identity(&child)?;
                    if child_identity.volume != root_identity.volume
                        || child_identity.mount != root_identity.mount
                    {
                        return Err(NativeError::Unsupported);
                    }
                    directories.insert(path.clone());
                    walk_tree(&child, root_identity, &path, files, directories)?;
                }
                Err(NativeError::InvalidEntry) | Err(NativeError::Io) => {
                    let file = open_regular_at(directory, name)?;
                    let file_identity = identity(&file)?;
                    if file_identity.volume != root_identity.volume
                        || file_identity.mount != root_identity.mount
                    {
                        return Err(NativeError::Unsupported);
                    }
                    files.insert(path);
                }
                Err(error) => return Err(error),
            }
        }
        Ok(())
    })();
    unsafe { libc::closedir(stream) };
    result
}

fn verify_directory(file: &File) -> Result<(), NativeError> {
    let metadata = file.metadata().map_err(|_| NativeError::Io)?;
    if metadata.file_type().is_dir() {
        Ok(())
    } else {
        Err(NativeError::InvalidEntry)
    }
}

/// Existence inspection never follows the final entry, including dangling links.
pub fn entry_absent(parent: &File, name: &CStr) -> Result<(), NativeError> {
    let mut stat: libc::stat = unsafe { std::mem::zeroed() };
    if unsafe {
        libc::fstatat(
            parent.as_raw_fd(),
            name.as_ptr(),
            &mut stat,
            libc::AT_SYMLINK_NOFOLLOW,
        )
    } == 0
    {
        return Err(NativeError::Exists);
    }
    if io::Error::last_os_error().raw_os_error() == Some(libc::ENOENT) {
        Ok(())
    } else {
        Err(NativeError::Io)
    }
}

/// A fresh directory description avoids sharing the caller's enumeration offset.
pub fn workspace_entries(directory: &File, limit: usize) -> Result<Vec<String>, NativeError> {
    let dot = CString::new(".").expect("constant");
    let descriptor = unsafe {
        libc::openat(
            directory.as_raw_fd(),
            dot.as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        )
    };
    if descriptor < 0 {
        return Err(NativeError::Io);
    }
    let stream = unsafe { libc::fdopendir(descriptor) };
    if stream.is_null() {
        unsafe {
            libc::close(descriptor);
        }
        return Err(NativeError::Io);
    }
    let result = (|| {
        let mut names = Vec::new();
        loop {
            #[cfg(target_os = "macos")]
            unsafe {
                *libc::__error() = 0;
            }
            #[cfg(target_os = "linux")]
            unsafe {
                *libc::__errno_location() = 0;
            }
            let entry = unsafe { libc::readdir(stream) };
            if entry.is_null() {
                if io::Error::last_os_error().raw_os_error().unwrap_or(0) != 0 {
                    return Err(NativeError::Io);
                }
                break;
            }
            let name = unsafe { CStr::from_ptr((*entry).d_name.as_ptr()) };
            if name.to_bytes() == b"." || name.to_bytes() == b".." {
                continue;
            }
            if names.len() == limit {
                return Err(NativeError::InvalidEntry);
            }
            names.push(
                name.to_str()
                    .map_err(|_| NativeError::InvalidEntry)?
                    .to_owned(),
            );
        }
        names.sort();
        Ok(names)
    })();
    unsafe {
        libc::closedir(stream);
    }
    result
}

/// Called only by the record session while it owns the namespace OS lock.
pub fn rename_record(parent: &File, source: &CStr, target: &CStr) -> Result<(), NativeError> {
    if unsafe { libc::renameat(parent.as_raw_fd(), source.as_ptr(), parent.as_raw_fd(), target.as_ptr()) } == 0 {
        Ok(())
    } else { Err(NativeError::Io) }
}
pub fn unlink_record(parent: &File, name: &CStr) -> Result<(), NativeError> {
    if unsafe { libc::unlinkat(parent.as_raw_fd(), name.as_ptr(), 0) } == 0 {
        Ok(())
    } else { Err(NativeError::Io) }
}

pub fn rename_record_no_replace(parent: &File, source: &CStr, target: &CStr) -> Result<(), NativeError> {
    super::rename_no_replace(parent, source, parent, target)
}

pub fn move_record_no_replace(source_dir: &File, source: &CStr, target_dir: &File, target: &CStr) -> Result<(), NativeError> {
    super::rename_no_replace(source_dir, source, target_dir, target)
}
pub fn remove_record_directory(parent: &File, name: &CStr) -> Result<(), NativeError> {
    if unsafe { libc::unlinkat(parent.as_raw_fd(), name.as_ptr(), libc::AT_REMOVEDIR) } == 0 { Ok(()) }
    else { Err(NativeError::Io) }
}

pub fn record_entry_exists(parent: &File, name: &CStr) -> Result<bool, NativeError> {
    let mut metadata = std::mem::MaybeUninit::<libc::stat>::uninit();
    if unsafe { libc::fstatat(parent.as_raw_fd(), name.as_ptr(), metadata.as_mut_ptr(), libc::AT_SYMLINK_NOFOLLOW) } == 0 { return Ok(true); }
    if io::Error::last_os_error().raw_os_error() == Some(libc::ENOENT) { Ok(false) } else { Err(NativeError::Io) }
}
