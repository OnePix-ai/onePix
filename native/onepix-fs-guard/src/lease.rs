use crate::platform;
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
        if !valid_id(project_id) {
            return Err(LeaseError::InvalidProjectId);
        }
        let root = platform::open_root(lease_root).map_err(|_| LeaseError::InvalidRoot)?;
        let name = CString::new(lock_name(project_id)).map_err(|_| LeaseError::InvalidProjectId)?;
        let file =
            platform::open_or_create_regular(&root, &name).map_err(|_| LeaseError::Failed)?;
        let identity = platform::opaque(platform::identity(&file).map_err(|_| LeaseError::Failed)?);
        imp::lock(&file)?;
        Ok(Self { file, identity })
    }

    pub fn identity(&self) -> &str {
        &self.identity
    }

    pub fn as_file(&self) -> &File {
        &self.file
    }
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
