use crate::platform::{self, NativeError};
use sha2::{Digest, Sha256};
use std::ffi::CString;
use std::fmt;
use std::fs::File;
use std::io;
use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LeaseError {
    InvalidRoot,
    InvalidProjectId,
    Busy,
    Unsupported,
    IdentityChanged,
    Failed,
}

impl fmt::Display for LeaseError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("project mutation lease unavailable")
    }
}

impl std::error::Error for LeaseError {}

pub struct ProjectLease {
    file: File,
    identity: String,
}

impl ProjectLease {
    pub fn acquire(lease_root: &Path, project_id: &str) -> Result<Self, LeaseError> {
        Self::acquire_inner(lease_root, project_id, |_| Ok(()))
    }

    fn acquire_inner(
        lease_root: &Path,
        project_id: &str,
        mut hook: impl FnMut(LeaseHook) -> Result<(), LeaseError>,
    ) -> Result<Self, LeaseError> {
        if !valid_id(project_id) {
            return Err(LeaseError::InvalidProjectId);
        }
        let root = platform::open_root(lease_root).map_err(map_root_error)?;
        let name = CString::new(lock_name(project_id)).map_err(|_| LeaseError::InvalidProjectId)?;
        let file = platform::open_or_create_regular(&root, &name).map_err(map_entry_error)?;
        let root_identity = platform::identity(&root).map_err(map_entry_error)?;
        let file_identity = platform::identity(&file).map_err(map_entry_error)?;
        if root_identity.volume != file_identity.volume
            || root_identity.mount != file_identity.mount
        {
            return Err(LeaseError::Unsupported);
        }
        let identity = platform::opaque(file_identity);
        hook(LeaseHook::Opened)?;
        test_block_lease();
        imp::lock(&file)?;
        hook(LeaseHook::Locked)?;
        platform::revalidate_at(&root, &name, file_identity, false).map_err(map_entry_error)?;
        Ok(Self { file, identity })
    }

    pub fn identity(&self) -> &str {
        &self.identity
    }

    pub fn as_file(&self) -> &File {
        &self.file
    }
}

#[cfg(test)]
static TEST_BLOCK_LEASE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[cfg(test)]
pub(crate) fn block_next_acquire() {
    TEST_BLOCK_LEASE.store(true, std::sync::atomic::Ordering::SeqCst);
}

#[cfg(test)]
pub(crate) fn exercise_blocked_acquire() {
    block_next_acquire();
    test_block_lease();
}

#[cfg(test)]
fn test_block_lease() {
    if TEST_BLOCK_LEASE.swap(false, std::sync::atomic::Ordering::SeqCst) {
        std::thread::sleep(std::time::Duration::from_secs(30));
    }
}

#[cfg(not(test))]
fn test_block_lease() {}

fn map_root_error(error: NativeError) -> LeaseError {
    match error {
        NativeError::InvalidRoot | NativeError::InvalidEntry | NativeError::NotFound => {
            LeaseError::InvalidRoot
        }
        NativeError::Unsupported => LeaseError::Unsupported,
        NativeError::IdentityChanged | NativeError::CreatedButUnopened => {
            LeaseError::IdentityChanged
        }
        NativeError::Exists | NativeError::Io => LeaseError::Failed,
    }
}

fn map_entry_error(error: NativeError) -> LeaseError {
    match error {
        NativeError::Unsupported => LeaseError::Unsupported,
        NativeError::IdentityChanged | NativeError::CreatedButUnopened => {
            LeaseError::IdentityChanged
        }
        NativeError::InvalidRoot
        | NativeError::InvalidEntry
        | NativeError::Exists
        | NativeError::NotFound
        | NativeError::Io => LeaseError::Failed,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LeaseHook {
    Opened,
    Locked,
}

fn valid_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 255
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

fn lock_name(project_id: &str) -> String {
    format!("lease-{:x}.lock", Sha256::digest(project_id.as_bytes()))
}

#[cfg(unix)]
mod imp {
    use super::*;
    use std::os::fd::AsRawFd;

    pub(super) fn lock(file: &File) -> Result<(), LeaseError> {
        if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0 {
            Ok(())
        } else {
            match io::Error::last_os_error().raw_os_error() {
                Some(libc::EWOULDBLOCK) => Err(LeaseError::Busy),
                _ => Err(LeaseError::Failed),
            }
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;
    use std::path::PathBuf;
    use std::process;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    static TEST_DIRECTORY_SEQUENCE: AtomicU64 = AtomicU64::new(0);

    struct TestDir(PathBuf);
    impl TestDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "onepix-lease-race-{}-{}-{}",
                process::id(),
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap()
                    .as_nanos(),
                TEST_DIRECTORY_SEQUENCE.fetch_add(1, Ordering::Relaxed)
            ));
            std::fs::create_dir(&path).unwrap();
            Self(std::fs::canonicalize(path).unwrap())
        }
    }
    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn lock_entry_replacement_after_open_or_lock_fails_closed() {
        for replacement_at in [LeaseHook::Opened, LeaseHook::Locked] {
            let root = TestDir::new();
            let name = root.0.join(lock_name("project-a"));
            let error = ProjectLease::acquire_inner(&root.0, "project-a", |point| {
                if point == replacement_at {
                    std::fs::remove_file(&name).unwrap();
                    std::fs::write(&name, b"replacement").unwrap();
                }
                Ok(())
            })
            .err();
            assert_eq!(error, Some(LeaseError::IdentityChanged));
            ProjectLease::acquire(&root.0, "project-a").unwrap();
        }
    }

    #[test]
    fn symlink_and_hardlinked_lock_entries_fail_closed() {
        let root = TestDir::new();
        let outside = root.0.join("outside");
        std::fs::write(&outside, b"x").unwrap();
        let name = root.0.join(lock_name("project-a"));
        symlink(&outside, &name).unwrap();
        assert!(ProjectLease::acquire(&root.0, "project-a").is_err());
        std::fs::remove_file(&name).unwrap();
        std::fs::hard_link(&outside, &name).unwrap();
        assert!(ProjectLease::acquire(&root.0, "project-a").is_err());
    }

    #[test]
    fn lease_native_errors_preserve_unsupported_and_io_categories() {
        assert_eq!(
            map_root_error(NativeError::Unsupported),
            LeaseError::Unsupported
        );
        assert_eq!(
            map_entry_error(NativeError::Unsupported),
            LeaseError::Unsupported
        );
        assert_eq!(
            map_entry_error(NativeError::IdentityChanged),
            LeaseError::IdentityChanged
        );
        assert_eq!(map_entry_error(NativeError::Io), LeaseError::Failed);
    }
}

#[cfg(windows)]
mod imp {
    use super::*;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::{ERROR_LOCK_VIOLATION, HANDLE};
    use windows_sys::Win32::Storage::FileSystem::{
        LockFileEx, LOCKFILE_EXCLUSIVE_LOCK, LOCKFILE_FAIL_IMMEDIATELY,
    };
    use windows_sys::Win32::System::IO::OVERLAPPED;

    pub(super) fn lock(file: &File) -> Result<(), LeaseError> {
        let mut overlapped: OVERLAPPED = unsafe { std::mem::zeroed() };
        let locked = unsafe {
            LockFileEx(
                file.as_raw_handle() as HANDLE,
                LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY,
                0,
                1,
                0,
                &mut overlapped,
            )
        };
        if locked != 0 {
            Ok(())
        } else if io::Error::last_os_error().raw_os_error() == Some(ERROR_LOCK_VIOLATION as i32) {
            Err(LeaseError::Busy)
        } else {
            Err(LeaseError::Failed)
        }
    }
}
