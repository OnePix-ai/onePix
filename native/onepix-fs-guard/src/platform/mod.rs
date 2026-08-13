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

#[cfg(target_os = "linux")]
pub use linux::rename_no_replace;
#[cfg(all(test, target_os = "linux"))]
pub(crate) use linux::{block_next_rename_inside_adapter, fail_next_rename_unsupported};
#[cfg(target_os = "macos")]
pub use macos::rename_no_replace;
#[cfg(all(test, target_os = "macos"))]
pub(crate) use macos::{block_next_rename_inside_adapter, fail_next_rename_unsupported};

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
    #[cfg(test)]
    block_output_write_if_requested();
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

#[cfg(test)]
static BLOCK_NEXT_OUTPUT_WRITE: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

#[cfg(test)]
pub(crate) fn block_next_output_write() {
    BLOCK_NEXT_OUTPUT_WRITE.store(true, std::sync::atomic::Ordering::SeqCst);
}

#[cfg(test)]
fn block_output_write_if_requested() {
    if BLOCK_NEXT_OUTPUT_WRITE.swap(false, std::sync::atomic::Ordering::SeqCst) {
        std::thread::sleep(Duration::from_secs(30));
    }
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
pub fn validate_control_handle(handle: isize) -> Result<(), NativeError> {
    use windows_sys::Win32::Foundation::{HANDLE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Storage::FileSystem::{GetFileType, FILE_TYPE_PIPE};

    if handle == 0 || handle == INVALID_HANDLE_VALUE as isize {
        return Err(NativeError::Unsupported);
    }
    if unsafe { GetFileType(handle as HANDLE) } != FILE_TYPE_PIPE {
        return Err(NativeError::Unsupported);
    }
    if control_handle_is_synchronous(handle as HANDLE)? {
        return Err(NativeError::Unsupported);
    }
    Ok(())
}

#[cfg(windows)]
pub fn prepare_output(output_handle: isize) -> Result<(), NativeError> {
    validate_control_handle(output_handle)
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
        )
        .map_err(|_| NativeError::Io)?;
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
) -> Result<usize, InputReadError> {
    match windows_overlapped_io(
        input_handle,
        buffer.as_mut_ptr(),
        buffer.len(),
        timeout,
        true,
    ) {
        Ok(read) => Ok(read),
        Err(WindowsIoError::Eof) => Ok(0),
        Err(WindowsIoError::TimedOut) => Err(InputReadError::TimedOut),
        Err(WindowsIoError::Io) => Err(InputReadError::Io),
    }
}

#[cfg(windows)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InputReadError {
    TimedOut,
    Io,
}

#[cfg(windows)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WindowsIoError {
    Eof,
    TimedOut,
    Io,
}

#[cfg(windows)]
fn windows_overlapped_io(
    handle: isize,
    buffer: *mut u8,
    length: usize,
    timeout: Duration,
    reading: bool,
) -> Result<usize, WindowsIoError> {
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_IO_PENDING, ERROR_NOT_FOUND, ERROR_OPERATION_ABORTED,
        HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT,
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
        return Err(WindowsIoError::Io);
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
    if started == 0 {
        let error = unsafe { GetLastError() };
        if error != ERROR_IO_PENDING {
            return map_windows_io_error(error, reading, false);
        }
    }
    let milliseconds = duration_millis(timeout);
    let waited = unsafe { WaitForSingleObject(event.0, milliseconds) };
    if waited == WAIT_TIMEOUT {
        unsafe {
            let cancelled = CancelIoEx(handle as HANDLE, &overlapped);
            if cancelled == 0 && GetLastError() != ERROR_NOT_FOUND {
                return Err(WindowsIoError::Io);
            }
        }
        if unsafe { WaitForSingleObject(event.0, 100) } != WAIT_OBJECT_0 {
            terminate_timed_out_process();
        }
        let mut cancelled = 0_u32;
        let completed =
            unsafe { GetOverlappedResult(handle as HANDLE, &overlapped, &mut cancelled, 0) };
        if completed == 0 && unsafe { GetLastError() } != ERROR_OPERATION_ABORTED {
            return Err(WindowsIoError::Io);
        }
        return Err(WindowsIoError::TimedOut);
    }
    if waited != WAIT_OBJECT_0 {
        return Err(WindowsIoError::Io);
    }
    let mut transferred = 0_u32;
    if unsafe { GetOverlappedResult(handle as HANDLE, &overlapped, &mut transferred, 0) } == 0 {
        map_windows_io_error(unsafe { GetLastError() }, reading, false)
    } else {
        Ok(transferred as usize)
    }
}

#[cfg(windows)]
fn map_windows_io_error(
    error: u32,
    reading: bool,
    cancelled: bool,
) -> Result<usize, WindowsIoError> {
    use windows_sys::Win32::Foundation::{
        ERROR_BROKEN_PIPE, ERROR_HANDLE_EOF, ERROR_OPERATION_ABORTED,
    };

    if reading && matches!(error, ERROR_BROKEN_PIPE | ERROR_HANDLE_EOF) {
        Err(WindowsIoError::Eof)
    } else if cancelled && error == ERROR_OPERATION_ABORTED {
        Err(WindowsIoError::TimedOut)
    } else {
        Err(WindowsIoError::Io)
    }
}

#[cfg(windows)]
fn control_handle_is_synchronous(
    handle: windows_sys::Win32::Foundation::HANDLE,
) -> Result<bool, NativeError> {
    #[repr(C)]
    struct IoStatusBlock {
        status: usize,
        information: usize,
    }

    #[repr(C)]
    struct FileModeInformation {
        mode: u32,
    }

    #[link(name = "ntdll")]
    extern "system" {
        fn NtQueryInformationFile(
            file_handle: windows_sys::Win32::Foundation::HANDLE,
            io_status_block: *mut IoStatusBlock,
            file_information: *mut std::ffi::c_void,
            length: u32,
            file_information_class: u32,
        ) -> i32;
    }

    const FILE_MODE_INFORMATION: u32 = 16;
    const FILE_SYNCHRONOUS_IO_ALERT: u32 = 0x10;
    const FILE_SYNCHRONOUS_IO_NONALERT: u32 = 0x20;
    let mut status = IoStatusBlock {
        status: 0,
        information: 0,
    };
    let mut mode = FileModeInformation { mode: 0 };
    let result = unsafe {
        NtQueryInformationFile(
            handle,
            &mut status,
            (&mut mode as *mut FileModeInformation).cast(),
            std::mem::size_of::<FileModeInformation>() as u32,
            FILE_MODE_INFORMATION,
        )
    };
    if result != 0 {
        return Err(NativeError::Unsupported);
    }
    Ok(mode.mode & (FILE_SYNCHRONOUS_IO_ALERT | FILE_SYNCHRONOUS_IO_NONALERT) != 0)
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

#[cfg(all(test, windows))]
mod windows_tests {
    use super::*;
    use windows_sys::Win32::Foundation::{
        ERROR_BROKEN_PIPE, ERROR_HANDLE_EOF, ERROR_OPERATION_ABORTED,
    };

    #[test]
    fn pipe_eof_is_not_an_io_failure_for_reads() {
        assert_eq!(
            map_windows_io_error(ERROR_BROKEN_PIPE, true, false),
            Err(WindowsIoError::Eof)
        );
        assert_eq!(
            map_windows_io_error(ERROR_HANDLE_EOF, true, false),
            Err(WindowsIoError::Eof)
        );
    }

    #[test]
    fn cancelled_overlapped_operation_is_timed_out() {
        assert_eq!(
            map_windows_io_error(ERROR_OPERATION_ABORTED, false, true),
            Err(WindowsIoError::TimedOut)
        );
    }

    #[test]
    fn unrelated_windows_error_is_io() {
        assert_eq!(
            map_windows_io_error(5, true, false),
            Err(WindowsIoError::Io)
        );
    }
}
