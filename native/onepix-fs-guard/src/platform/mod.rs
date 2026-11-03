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

#[cfg(any(windows, test))]
fn windows_executable_allow_mask_is_dangerous(mask: u32) -> bool {
    const FILE_WRITE_DATA: u32 = 0x0000_0002;
    const FILE_APPEND_DATA: u32 = 0x0000_0004;
    const FILE_WRITE_EA: u32 = 0x0000_0010;
    const FILE_WRITE_ATTRIBUTES: u32 = 0x0000_0100;
    const FILE_DELETE_CHILD: u32 = 0x0000_0040;
    const DELETE: u32 = 0x0001_0000;
    const WRITE_DAC: u32 = 0x0004_0000;
    const WRITE_OWNER: u32 = 0x0008_0000;
    const GENERIC_WRITE: u32 = 0x4000_0000;
    const GENERIC_ALL: u32 = 0x1000_0000;
    // FILE_GENERIC_WRITE includes READ_CONTROL and SYNCHRONIZE, which are
    // shared with read/execute. Test modifying rights and unmapped grants only.
    const DANGEROUS: u32 = FILE_WRITE_DATA
        | FILE_APPEND_DATA
        | FILE_WRITE_EA
        | FILE_WRITE_ATTRIBUTES
        | FILE_DELETE_CHILD
        | DELETE
        | WRITE_DAC
        | WRITE_OWNER
        | GENERIC_WRITE
        | GENERIC_ALL;
    mask & DANGEROUS != 0
}

#[cfg(test)]
mod windows_executable_acl_tests {
    use super::windows_executable_allow_mask_is_dangerous;

    #[test]
    fn accepts_read_execute_and_shared_standard_rights() {
        for (name, mask) in [
            ("no granted rights", 0),
            ("FILE_READ_DATA", 0x0000_0001),
            ("FILE_READ_EA", 0x0000_0008),
            ("FILE_EXECUTE", 0x0000_0020),
            ("FILE_READ_ATTRIBUTES", 0x0000_0080),
            ("READ_CONTROL", 0x0002_0000),
            ("SYNCHRONIZE", 0x0010_0000),
            ("FILE_GENERIC_READ", 0x0012_0089),
            ("FILE_GENERIC_EXECUTE", 0x0012_00a0),
            ("mapped read and execute", 0x0012_00a9),
            ("GENERIC_READ", 0x8000_0000),
            ("GENERIC_EXECUTE", 0x2000_0000),
            ("unmapped read and execute", 0xa000_0000),
        ] {
            assert!(
                !windows_executable_allow_mask_is_dangerous(mask),
                "non-modifying {name} mask {mask:#010x} must be safe for a broad SID"
            );
        }
    }

    #[test]
    fn rejects_each_modifying_right_alone_and_with_read_execute() {
        for (name, modifying) in [
            ("FILE_WRITE_DATA", 0x0000_0002),
            ("FILE_APPEND_DATA", 0x0000_0004),
            ("FILE_WRITE_EA", 0x0000_0010),
            ("FILE_WRITE_ATTRIBUTES", 0x0000_0100),
            ("FILE_DELETE_CHILD", 0x0000_0040),
            ("DELETE", 0x0001_0000),
            ("WRITE_DAC", 0x0004_0000),
            ("WRITE_OWNER", 0x0008_0000),
            ("GENERIC_WRITE", 0x4000_0000),
            ("GENERIC_ALL", 0x1000_0000),
        ] {
            for readable in [0, 0x0012_00a9, 0xa000_0000] {
                let mask = modifying | readable;
                assert!(
                    windows_executable_allow_mask_is_dangerous(mask),
                    "modifying {name} mask {mask:#010x} must be unsafe for a broad SID"
                );
            }
        }
    }

    #[test]
    fn rejects_mapped_write_modify_and_full_control_masks() {
        for (name, mask) in [
            ("FILE_GENERIC_WRITE", 0x0012_0116),
            ("file modify", 0x0013_01bf),
            ("FILE_ALL_ACCESS", 0x001f_01ff),
            ("unmapped read write and execute", 0xe000_0000),
            ("all access bits", u32::MAX),
        ] {
            assert!(
                windows_executable_allow_mask_is_dangerous(mask),
                "modifying {name} mask {mask:#010x} must be unsafe for a broad SID"
            );
        }
    }

    #[cfg(windows)]
    #[test]
    fn accepts_native_sdk_read_execute_and_rejects_native_sdk_write() {
        use windows_sys::Win32::Foundation::{
            GENERIC_ALL, GENERIC_EXECUTE, GENERIC_READ, GENERIC_WRITE,
        };
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_ALL_ACCESS, FILE_GENERIC_EXECUTE, FILE_GENERIC_READ, FILE_GENERIC_WRITE,
        };
        for mask in [
            FILE_GENERIC_READ,
            FILE_GENERIC_EXECUTE,
            FILE_GENERIC_READ | FILE_GENERIC_EXECUTE,
            GENERIC_READ,
            GENERIC_EXECUTE,
            GENERIC_READ | GENERIC_EXECUTE,
        ] {
            assert!(!windows_executable_allow_mask_is_dangerous(mask));
        }
        for mask in [FILE_GENERIC_WRITE, FILE_ALL_ACCESS, GENERIC_WRITE, GENERIC_ALL] {
            assert!(windows_executable_allow_mask_is_dangerous(mask));
        }
    }
}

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

#[cfg(any(windows, test))]
fn windows_open_status_error(status: i32, create: bool) -> NativeError {
    match status as u32 {
        0xc000_0035 if create => NativeError::Exists,
        0xc000_0034 | 0xc000_003a => NativeError::NotFound,
        // Only type mismatches admit a second, fully verified opposite-kind
        // probe in Held::new. Access/sharing failures must remain failures.
        0xc000_0103 | 0xc000_00ba => NativeError::InvalidEntry,
        _ => NativeError::Io,
    }
}

#[cfg(any(windows, test))]
fn windows_rename_buffer_len(header: usize, structure_size: usize, utf16_units: usize) -> usize {
    structure_size.max(header + utf16_units * std::mem::size_of::<u16>())
}

#[cfg(test)]
mod windows_rename_buffer_tests {
    use super::windows_rename_buffer_len;

    #[test]
    fn a_short_name_still_has_a_complete_native_header_structure() {
        assert_eq!(windows_rename_buffer_len(20, 24, 1), 24);
    }

    #[test]
    fn publication_names_include_every_utf16_code_unit() {
        assert_eq!(windows_rename_buffer_len(20, 24, 13), 46);
        let name = "原文-🎞-media-original.bin";
        assert_eq!(windows_rename_buffer_len(20, 24, name.encode_utf16().count()), 68);
    }
}

#[cfg(test)]
mod windows_open_status_tests {
    use super::{windows_open_status_error, NativeError};

    #[test]
    fn ordinary_type_mismatches_are_invalid_entries_for_verified_opposite_probe() {
        for status in [0xc000_0103_u32, 0xc000_00ba_u32] {
            for create in [false, true] {
                assert_eq!(windows_open_status_error(status as i32, create), NativeError::InvalidEntry);
            }
        }
    }

    #[test]
    fn access_sharing_and_other_failures_do_not_become_ordinary_type_mismatches() {
        for status in [0_u32, 0xc000_0022, 0xc000_0043, 0xc000_000d, 0xc000_00bb, u32::MAX] {
            assert_eq!(windows_open_status_error(status as i32, false), NativeError::Io);
        }
        assert_eq!(windows_open_status_error(0xc000_0035_u32 as i32, true), NativeError::Exists);
        assert_eq!(windows_open_status_error(0xc000_0035_u32 as i32, false), NativeError::Io);
        for status in [0xc000_0034_u32, 0xc000_003a_u32] {
            assert_eq!(windows_open_status_error(status as i32, false), NativeError::NotFound);
        }
    }
}

impl fmt::Display for NativeError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("native filesystem operation failed")
    }
}

impl std::error::Error for NativeError {}

#[cfg(all(test, any(target_os = "linux", target_os = "macos")))]
pub(crate) use unix::{
    block_after_next_created_directory, created_directory_block_entered,
    fail_next_created_directory_open,
};
#[cfg(any(target_os = "linux", target_os = "macos"))]
pub use unix::{
    create_dir_exclusive, create_file_exclusive, entry_absent, identity, open_dir_at,
    open_or_create_dir, open_or_create_regular, open_regular_at, open_root, revalidate_at,
    sync_dir, tree_contains_exactly, verify_regular, workspace_entries, rename_record, rename_record_no_replace, move_record_no_replace, remove_record_directory, record_entry_exists, unlink_record,
};

#[cfg(target_os = "linux")]
pub use linux::rename_no_replace;
#[cfg(all(test, target_os = "linux"))]
pub(crate) use linux::{block_next_rename_inside_adapter, fail_next_rename_unsupported};
#[cfg(target_os = "macos")]
pub use macos::rename_no_replace;
#[cfg(target_os = "macos")]
pub use macos::directory_continuity;
#[cfg(not(target_os = "macos"))]
pub fn directory_continuity(_file: &File) -> Result<String, NativeError> { Err(NativeError::Unsupported) }
#[cfg(all(test, target_os = "macos"))]
pub(crate) use macos::{block_next_rename_inside_adapter, fail_next_rename_unsupported};

#[cfg(windows)]
pub use windows::{
    create_dir_exclusive, create_file_exclusive, entry_absent, workspace_entries, identity, inspect_current_executable, open_dir_at,
    open_or_create_dir, open_or_create_regular, open_regular_at, open_root, rename_no_replace,
    revalidate_at, sync_dir, tree_contains_exactly, verify_regular, rename_record, rename_record_no_replace, move_record_no_replace, remove_record_directory, record_entry_exists, unlink_record,
};

pub fn opaque(identity: FileIdentity) -> String {
    use std::fmt::Write as _;
    let mut file = String::with_capacity(32);
    for byte in identity.file {
        write!(&mut file, "{byte:02x}").expect("writing to String cannot fail");
    }
    #[cfg(windows)]
    { format!("nfi1:windows:{:016x}:{file}", identity.volume) }
    #[cfg(target_os = "macos")]
    { format!("nfi1:darwin:{:016x}:{:016x}:{file}", identity.volume, identity.mount) }
    #[cfg(target_os = "linux")]
    { format!("nfi1:linux:{:016x}:{:016x}:{file}", identity.volume, identity.mount) }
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
    write_output_with_start(output_handle, bytes, timeout, || true)
}

#[cfg(unix)]
pub fn write_output_with_start(
    output_handle: isize,
    bytes: &[u8],
    timeout: Duration,
    start: impl FnOnce() -> bool,
) -> Result<(), NativeError> {
    #[cfg(test)]
    block_output_write_if_requested();
    if !start() {
        return Err(NativeError::Io);
    }
    #[cfg(test)]
    if partial_fail_started_output_if_requested(output_handle as i32) {
        return Err(NativeError::Io);
    }
    #[cfg(test)]
    block_started_output_write_if_requested();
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
static BLOCK_NEXT_STARTED_OUTPUT_WRITE: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

#[cfg(test)]
pub(crate) fn block_next_started_output_write() {
    BLOCK_NEXT_STARTED_OUTPUT_WRITE.store(true, std::sync::atomic::Ordering::SeqCst);
}

#[cfg(test)]
static PARTIAL_FAIL_NEXT_STARTED_OUTPUT_WRITE: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

#[cfg(test)]
pub(crate) fn partial_fail_next_started_output_write() {
    PARTIAL_FAIL_NEXT_STARTED_OUTPUT_WRITE.store(true, std::sync::atomic::Ordering::SeqCst);
}

#[cfg(test)]
fn partial_fail_started_output_if_requested(descriptor: i32) -> bool {
    if !PARTIAL_FAIL_NEXT_STARTED_OUTPUT_WRITE.swap(false, std::sync::atomic::Ordering::SeqCst) {
        return false;
    }
    let prefix = b"{\"type";
    assert_eq!(
        unsafe { libc::write(descriptor, prefix.as_ptr().cast(), prefix.len() as _) as isize },
        prefix.len() as isize
    );
    std::thread::sleep(Duration::from_millis(40));
    true
}

#[cfg(test)]
fn block_started_output_write_if_requested() {
    if BLOCK_NEXT_STARTED_OUTPUT_WRITE.swap(false, std::sync::atomic::Ordering::SeqCst) {
        std::thread::sleep(Duration::from_secs(30));
    }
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
    write_output_with_start(output_handle, bytes, timeout, || true)
}

#[cfg(windows)]
pub fn write_output_with_start(
    output_handle: isize,
    bytes: &[u8],
    timeout: Duration,
    start: impl FnOnce() -> bool,
) -> Result<(), NativeError> {
    if !start() {
        return Err(NativeError::Io);
    }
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
        CloseHandle, GetLastError, ERROR_IO_PENDING, HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT,
    };
    use windows_sys::Win32::Storage::FileSystem::{ReadFile, WriteFile};
    use windows_sys::Win32::System::Threading::{CreateEventW, WaitForSingleObject};
    use windows_sys::Win32::System::IO::OVERLAPPED;

    struct Event(HANDLE);
    impl Drop for Event {
        fn drop(&mut self) {
            unsafe { CloseHandle(self.0) };
        }
    }
    let event = Event(unsafe { CreateEventW(std::ptr::null(), 1, 0, std::ptr::null()) });
    if event.0.is_null() {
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
    let wait = if waited == WAIT_OBJECT_0 {
        PendingWait::Completed
    } else if waited == WAIT_TIMEOUT {
        PendingWait::TimedOut
    } else {
        PendingWait::WaitFailed
    };
    resolve_pending_windows_io(handle as HANDLE, &mut overlapped, wait, reading)
}

#[cfg(any(windows, test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PendingWait {
    Completed,
    TimedOut,
    WaitFailed,
}

#[cfg(any(windows, test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PendingCancel {
    Requested,
    AlreadyCompleted,
    Failed,
}

#[cfg(any(windows, test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PendingResolution {
    Drain,
    Terminate,
}

#[cfg(any(windows, test))]
fn pending_resolution(
    wait: PendingWait,
    cancel: PendingCancel,
    drain_signaled: bool,
) -> PendingResolution {
    if wait == PendingWait::Completed || (cancel != PendingCancel::Failed && drain_signaled) {
        PendingResolution::Drain
    } else {
        PendingResolution::Terminate
    }
}

#[cfg(windows)]
fn resolve_pending_windows_io(
    handle: windows_sys::Win32::Foundation::HANDLE,
    overlapped: &mut windows_sys::Win32::System::IO::OVERLAPPED,
    wait: PendingWait,
    reading: bool,
) -> Result<usize, WindowsIoError> {
    use windows_sys::Win32::Foundation::{
        GetLastError, ERROR_NOT_FOUND, ERROR_OPERATION_ABORTED, WAIT_OBJECT_0,
    };
    use windows_sys::Win32::System::Threading::WaitForSingleObject;
    use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult};

    if wait != PendingWait::Completed {
        let cancel = unsafe {
            if CancelIoEx(handle, overlapped) != 0 {
                PendingCancel::Requested
            } else if GetLastError() == ERROR_NOT_FOUND {
                PendingCancel::AlreadyCompleted
            } else {
                PendingCancel::Failed
            }
        };
        let drain_signaled = cancel != PendingCancel::Failed
            && unsafe { WaitForSingleObject(overlapped.hEvent, 100) } == WAIT_OBJECT_0;
        if pending_resolution(wait, cancel, drain_signaled) == PendingResolution::Terminate {
            terminate_timed_out_process();
        }
    }

    let mut transferred = 0_u32;
    if unsafe { GetOverlappedResult(handle, overlapped, &mut transferred, 0) } != 0 {
        if wait == PendingWait::TimedOut {
            Err(WindowsIoError::TimedOut)
        } else if wait == PendingWait::WaitFailed {
            Err(WindowsIoError::Io)
        } else {
            Ok(transferred as usize)
        }
    } else {
        let error = unsafe { GetLastError() };
        if wait == PendingWait::TimedOut && error == ERROR_OPERATION_ABORTED {
            Err(WindowsIoError::TimedOut)
        } else if wait == PendingWait::WaitFailed && error == ERROR_OPERATION_ABORTED {
            Err(WindowsIoError::Io)
        } else {
            map_windows_io_error(error, reading, false)
        }
    }
}

#[cfg(test)]
mod pending_resolution_tests {
    use super::{pending_resolution, PendingCancel, PendingResolution, PendingWait};

    #[test]
    fn cancel_failure_terminates_before_pending_state_can_unwind() {
        assert_eq!(
            pending_resolution(PendingWait::TimedOut, PendingCancel::Failed, false),
            PendingResolution::Terminate
        );
        assert_eq!(
            pending_resolution(PendingWait::TimedOut, PendingCancel::AlreadyCompleted, true),
            PendingResolution::Drain
        );
    }

    #[test]
    fn wait_failure_must_drain_a_cancelled_operation_or_terminate() {
        assert_eq!(
            pending_resolution(PendingWait::WaitFailed, PendingCancel::Requested, true),
            PendingResolution::Drain
        );
        assert_eq!(
            pending_resolution(PendingWait::WaitFailed, PendingCancel::Requested, false),
            PendingResolution::Terminate
        );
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

/// The host alone supplies reserved descriptor 3. Duplicate it; the CRT/host owns
/// the borrowed descriptor and its lifetime is independent of our RAII handle.
#[cfg(unix)]
pub fn duplicate_original_handle() -> Result<File, NativeError> {
    use std::os::fd::FromRawFd;
    let descriptor = unsafe { libc::fcntl(3, libc::F_DUPFD_CLOEXEC, 4) };
    if descriptor < 0 { return Err(NativeError::InvalidEntry); }
    Ok(unsafe { File::from_raw_fd(descriptor) })
}

#[cfg(windows)]
pub fn duplicate_original_handle() -> Result<File, NativeError> {
    use std::os::windows::io::FromRawHandle;
    use windows_sys::Win32::Foundation::{DuplicateHandle, DUPLICATE_SAME_ACCESS, HANDLE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Threading::GetCurrentProcess;
    type InvalidHandler = Option<unsafe extern "C" fn(*const u16, *const u16, *const u16, u32, usize)>;
    extern "C" {
        fn _get_osfhandle(fd: i32) -> isize;
        fn _set_thread_local_invalid_parameter_handler(handler: InvalidHandler) -> InvalidHandler;
    }
    unsafe extern "C" fn invalid(_: *const u16, _: *const u16, _: *const u16, _: u32, _: usize) {}
    let borrowed = unsafe {
        let previous = _set_thread_local_invalid_parameter_handler(Some(invalid));
        let raw = _get_osfhandle(3);
        _set_thread_local_invalid_parameter_handler(previous);
        raw
    };
    if borrowed == 0 || borrowed == -1 || borrowed == -2 { return Err(NativeError::InvalidEntry); }
    let mut owned: HANDLE = std::ptr::null_mut();
    let process = unsafe { GetCurrentProcess() };
    if unsafe { DuplicateHandle(process, borrowed as HANDLE, process, &mut owned, 0, 0, DUPLICATE_SAME_ACCESS) } == 0
        || owned.is_null() || owned == INVALID_HANDLE_VALUE {
        return Err(NativeError::InvalidEntry);
    }
    Ok(unsafe { File::from_raw_handle(owned) })
}

#[cfg(unix)]
pub fn retained_root(path: &Path) -> Result<(File, Vec<File>), NativeError> { Ok((open_root(path)?, Vec::new())) }
#[cfg(windows)]
pub use windows::{retained_root, pin_directory, open_mutation_at, rename_open_no_replace};
#[cfg(unix)]
pub fn pin_directory(directory: &File) -> Result<File, NativeError> { directory.try_clone().map_err(|_|NativeError::Io) }
#[cfg(unix)]
pub fn open_mutation_at(parent:&File,name:&std::ffi::CStr,directory:bool)->Result<File,NativeError> { if directory {open_dir_at(parent,name)} else {open_regular_at(parent,name)} }
#[cfg(unix)]
pub fn rename_open_no_replace(source:&File,parent:&File,name:&std::ffi::CStr,target:&File,target_name:&std::ffi::CStr)->Result<(),NativeError>{
    revalidate_at(parent,name,identity(source)?,source.metadata().map_err(|_|NativeError::Io)?.is_dir())?;
    rename_no_replace(parent,name,target,target_name)
}

#[cfg(unix)]
pub fn rename_open_replace(source:&File,parent:&File,name:&std::ffi::CStr,target:&std::ffi::CStr)->Result<(),NativeError>{
 revalidate_at(parent,name,identity(source)?,false)?;
 rename_record(parent,name,target)
}
#[cfg(windows)]
pub use windows::rename_open_replace;

#[cfg(unix)]
pub fn sync_file(file:&File)->Result<(),NativeError>{file.sync_all().map_err(|_|NativeError::Io)}
#[cfg(windows)]
pub use windows::sync_file;

#[cfg(unix)]
pub fn unlink_open_record(file:&File,parent:&File,name:&std::ffi::CStr,directory:bool)->Result<(),NativeError>{
 revalidate_at(parent,name,identity(file)?,directory)?;
 if directory{remove_record_directory(parent,name)}else{unlink_record(parent,name)}
}
#[cfg(windows)]
pub use windows::unlink_open_record;

#[cfg(windows)]
pub use windows::create_dir_exclusive_unmoved;
#[cfg(not(windows))]
pub fn create_dir_exclusive_unmoved(parent:&File,name:&std::ffi::CStr)->Result<File,NativeError>{create_dir_exclusive(parent,name)}
