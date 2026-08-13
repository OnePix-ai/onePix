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

#[cfg(unix)]
pub fn prepare_output(output_handle: isize) -> Result<(), NativeError> {
    let descriptor = output_handle as i32;
    let flags = unsafe { libc::fcntl(descriptor, libc::F_GETFL) };
    if flags < 0 || unsafe { libc::fcntl(descriptor, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0
    {
        Err(NativeError::Io)
    } else {
        Ok(())
    }
}

#[cfg(unix)]
pub fn write_output(
    output_handle: isize,
    bytes: &[u8],
    timeout: Duration,
) -> Result<(), NativeError> {
    let descriptor = output_handle as i32;
    let started = std::time::Instant::now();
    let mut written = 0_usize;
    while written < bytes.len() {
        let remaining = timeout
            .checked_sub(started.elapsed())
            .ok_or(NativeError::Io)?;
        if !poll_handle(descriptor, libc::POLLOUT, remaining)? {
            return Err(NativeError::Io);
        }
        let result = unsafe {
            libc::write(
                descriptor,
                bytes[written..].as_ptr().cast(),
                bytes.len() - written,
            )
        };
        if result > 0 {
            written += result as usize;
        } else if result < 0
            && matches!(
                std::io::Error::last_os_error().raw_os_error(),
                Some(libc::EAGAIN) | Some(libc::EINTR)
            )
        {
            continue;
        } else {
            return Err(NativeError::Io);
        }
    }
    Ok(())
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
pub fn read_input(_input_handle: isize, _buffer: &mut [u8]) -> Result<usize, NativeError> {
    Err(NativeError::Unsupported)
}

#[cfg(unix)]
fn imp_wait_readable(input_handle: isize, timeout: Duration) -> Result<bool, NativeError> {
    poll_handle(input_handle as i32, libc::POLLIN, timeout)
}

#[cfg(unix)]
fn poll_handle(descriptor: i32, events: i16, timeout: Duration) -> Result<bool, NativeError> {
    let milliseconds = timeout
        .as_millis()
        .saturating_add(u128::from(timeout.subsec_nanos() % 1_000_000 != 0))
        .min(i32::MAX as u128) as i32;
    let mut descriptor = libc::pollfd {
        fd: descriptor,
        events,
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
    let _ = (input_handle, timeout);
    Err(NativeError::Unsupported)
}

#[cfg(windows)]
pub fn prepare_output(_output_handle: isize) -> Result<(), NativeError> {
    Ok(())
}

#[cfg(windows)]
pub fn write_output(
    output_handle: isize,
    bytes: &[u8],
    timeout: Duration,
) -> Result<(), NativeError> {
    let started = std::time::Instant::now();
    let mut written = 0_usize;
    while written < bytes.len() {
        let remaining = timeout
            .checked_sub(started.elapsed())
            .ok_or(NativeError::Io)?;
        let count = windows_overlapped_io(
            output_handle,
            bytes[written..].as_ptr() as *mut u8,
            bytes.len() - written,
            remaining,
            false,
        )?;
        if count == 0 {
            return Err(NativeError::Io);
        }
        written = written.checked_add(count).ok_or(NativeError::Io)?;
    }
    Ok(())
}

#[cfg(windows)]
pub fn read_input_deadline(
    input_handle: isize,
    buffer: &mut [u8],
    timeout: Duration,
) -> Result<usize, NativeError> {
    windows_overlapped_io(
        input_handle,
        buffer.as_mut_ptr(),
        buffer.len(),
        timeout,
        true,
    )
}

#[cfg(windows)]
fn windows_overlapped_io(
    handle: isize,
    buffer: *mut u8,
    length: usize,
    timeout: Duration,
    reading: bool,
) -> Result<usize, NativeError> {
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_IO_PENDING, HANDLE, WAIT_OBJECT_0,
    };
    use windows_sys::Win32::Storage::FileSystem::{ReadFile, WriteFile};
    use windows_sys::Win32::System::Threading::{CreateEventW, WaitForSingleObject};
    use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};

    struct Event(HANDLE);
    impl Drop for Event {
        fn drop(&mut self) {
            unsafe { CloseHandle(self.0) };
        }
    }
    let event = Event(unsafe { CreateEventW(std::ptr::null(), 1, 0, std::ptr::null()) });
    if event.0 == 0 {
        return Err(NativeError::Io);
    }
    let mut overlapped = OVERLAPPED {
        hEvent: event.0,
        ..Default::default()
    };
    let count = length.min(u32::MAX as usize) as u32;
    let started = if reading {
        unsafe {
            ReadFile(
                handle as HANDLE,
                buffer.cast(),
                count,
                std::ptr::null_mut(),
                &mut overlapped,
            )
        }
    } else {
        unsafe {
            WriteFile(
                handle as HANDLE,
                buffer.cast_const(),
                count,
                std::ptr::null_mut(),
                &mut overlapped,
            )
        }
    };
    if started == 0 && unsafe { GetLastError() } != ERROR_IO_PENDING {
        return Err(NativeError::Io);
    }
    let milliseconds = duration_millis(timeout);
    if unsafe { WaitForSingleObject(event.0, milliseconds) } != WAIT_OBJECT_0 {
        unsafe {
            CancelIoEx(handle as HANDLE, &overlapped);
        }
        if unsafe { WaitForSingleObject(event.0, 100) } != WAIT_OBJECT_0 {
            terminate_timed_out_process();
        }
        let mut ignored = 0_u32;
        unsafe { GetOverlappedResult(handle as HANDLE, &overlapped, &mut ignored, 0) };
        return Err(NativeError::Io);
    }
    let mut transferred = 0_u32;
    if unsafe { GetOverlappedResult(handle as HANDLE, &overlapped, &mut transferred, 0) } == 0 {
        Err(NativeError::Io)
    } else {
        Ok(transferred as usize)
    }
}

#[cfg(windows)]
fn terminate_timed_out_process() -> ! {
    unsafe { windows_sys::Win32::System::Threading::ExitProcess(1) }
}

#[cfg(windows)]
fn duration_millis(duration: Duration) -> u32 {
    duration
        .as_millis()
        .saturating_add(u128::from(duration.subsec_nanos() % 1_000_000 != 0))
        .min(u32::MAX as u128) as u32
}
