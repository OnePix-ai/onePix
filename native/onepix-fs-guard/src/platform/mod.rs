use std::fmt;
use std::fs::File;
use std::path::Path;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(any(target_os = "linux", target_os = "macos"))]
mod unix;
#[cfg(windows)]
mod windows;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct FileIdentity {
    pub volume: u64,
    pub file: [u8; 16],
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NativeError {
    InvalidRoot,
    InvalidEntry,
    Exists,
    NotFound,
    IdentityChanged,
    Unsupported,
    Io,
}

impl fmt::Display for NativeError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("native filesystem operation failed")
    }
}

impl std::error::Error for NativeError {}

#[cfg(any(target_os = "linux", target_os = "macos"))]
pub use unix::{
    create_dir_exclusive, create_file_exclusive, identity, open_dir_at, open_or_create_dir,
    open_or_create_regular, open_regular_at, open_root, revalidate_at, sync_dir, verify_regular,
};

#[cfg(target_os = "linux")]
pub use linux::rename_no_replace;
#[cfg(target_os = "macos")]
pub use macos::rename_no_replace;

#[cfg(windows)]
pub use windows::{
    create_dir_exclusive, create_file_exclusive, identity, open_dir_at, open_or_create_dir,
    open_or_create_regular, open_regular_at, open_root, rename_no_replace, revalidate_at, sync_dir,
    verify_regular,
};

pub fn opaque(identity: FileIdentity) -> String {
    use std::fmt::Write as _;
    let mut file = String::with_capacity(32);
    for byte in identity.file {
        write!(&mut file, "{byte:02x}").expect("writing to String cannot fail");
    }
    format!("{:x}-{file}", identity.volume)
}

pub fn open_project_root(path: &Path) -> Result<File, NativeError> {
    open_root(path)
}
