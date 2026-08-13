use std::fmt;
use std::fs::File;
use std::path::Path;
use std::time::Duration;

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
    pub mount: u64,
    pub file: [u8; 16],
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NativeError {
    InvalidRoot,
    InvalidEntry,
    Exists,
    NotFound,
    IdentityChanged,
    CreatedButUnopened,
    Unsupported,
    Io,
}

impl fmt::Display for NativeError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("native filesystem operation failed")
    }
}

impl std::error::Error for NativeError {}

#[cfg(all(test, any(target_os = "linux", target_os = "macos")))]
pub(crate) use unix::fail_next_created_directory_open;
#[cfg(any(target_os = "linux", target_os = "macos"))]
pub use unix::{
    create_dir_exclusive, create_file_exclusive, identity, open_dir_at, open_or_create_dir,
    open_or_create_regular, open_regular_at, open_root, revalidate_at, sync_dir,
    tree_contains_exactly, verify_regular,
};

#[cfg(all(test, target_os = "linux"))]
pub(crate) use linux::fail_next_rename_unsupported;
#[cfg(target_os = "linux")]
pub use linux::rename_no_replace;
#[cfg(all(test, target_os = "macos"))]
pub(crate) use macos::fail_next_rename_unsupported;
#[cfg(target_os = "macos")]
pub use macos::rename_no_replace;

#[cfg(windows)]
pub use windows::{
    create_dir_exclusive, create_file_exclusive, identity, open_dir_at, open_or_create_dir,
    open_or_create_regular, open_regular_at, open_root, rename_no_replace, revalidate_at, sync_dir,
    tree_contains_exactly, verify_regular,
};

pub fn opaque(identity: FileIdentity) -> String {
    use std::fmt::Write as _;
    let mut file = String::with_capacity(32);
    for byte in identity.file {
        write!(&mut file, "{byte:02x}").expect("writing to String cannot fail");
    }
    format!("{:x}-{:x}-{file}", identity.volume, identity.mount)
}

pub fn open_project_root(path: &Path) -> Result<File, NativeError> {
    open_root(path)
}

pub fn wait_readable(input_handle: isize, timeout: Duration) -> Result<bool, NativeError> {
    imp_wait_readable(input_handle, timeout)
}

#[cfg(unix)]
pub fn read_input(input_handle: isize, buffer: &mut [u8]) -> Result<usize, NativeError> {
    let read = unsafe {
        libc::read(
            input_handle as i32,
            buffer.as_mut_ptr().cast(),
            buffer.len(),
        )
    };
    if read >= 0 {
        Ok(read as usize)
    } else {
        Err(NativeError::Io)
    }
}

#[cfg(windows)]
pub fn read_input(input_handle: isize, buffer: &mut [u8]) -> Result<usize, NativeError> {
    use windows_sys::Win32::Storage::FileSystem::ReadFile;
    let mut read = 0_u32;
    let ok = unsafe {
        ReadFile(
            input_handle as _,
            buffer.as_mut_ptr().cast(),
            buffer.len().min(u32::MAX as usize) as u32,
            &mut read,
            std::ptr::null_mut(),
        )
    };
    if ok != 0 {
        Ok(read as usize)
    } else {
        Err(NativeError::Io)
    }
}

#[cfg(unix)]
fn imp_wait_readable(input_handle: isize, timeout: Duration) -> Result<bool, NativeError> {
    let milliseconds = timeout
        .as_millis()
        .saturating_add(u128::from(timeout.subsec_nanos() % 1_000_000 != 0))
        .min(i32::MAX as u128) as i32;
    let mut descriptor = libc::pollfd {
        fd: input_handle as i32,
        events: libc::POLLIN,
        revents: 0,
    };
    loop {
        let result = unsafe { libc::poll(&mut descriptor, 1, milliseconds) };
        if result > 0 {
            return Ok(true);
        }
        if result == 0 {
            return Ok(false);
        }
        if std::io::Error::last_os_error().raw_os_error() != Some(libc::EINTR) {
            return Err(NativeError::Io);
        }
    }
}

#[cfg(windows)]
fn imp_wait_readable(input_handle: isize, timeout: Duration) -> Result<bool, NativeError> {
    use windows_sys::Win32::Foundation::{WAIT_FAILED, WAIT_OBJECT_0, WAIT_TIMEOUT};
    use windows_sys::Win32::System::Threading::WaitForSingleObject;

    let milliseconds = timeout
        .as_millis()
        .saturating_add(u128::from(timeout.subsec_nanos() % 1_000_000 != 0))
        .min(u32::MAX as u128) as u32;
    match unsafe { WaitForSingleObject(input_handle as _, milliseconds) } {
        WAIT_OBJECT_0 => Ok(true),
        WAIT_TIMEOUT => Ok(false),
        WAIT_FAILED | _ => Err(NativeError::Io),
    }
}
