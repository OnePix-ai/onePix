use super::NativeError;
use std::ffi::CStr;
use std::fs::File;
use std::io;
use std::os::fd::AsRawFd;

pub fn rename_no_replace(
    staging: &File,
    slot_name: &CStr,
    output: &File,
    task_name: &CStr,
) -> Result<(), NativeError> {
    #[cfg(test)]
    if TEST_BLOCK_RENAME_PID.load(std::sync::atomic::Ordering::SeqCst) == std::process::id()
        && TEST_BLOCK_RENAME_PID
            .compare_exchange(
                std::process::id(),
                0,
                std::sync::atomic::Ordering::SeqCst,
                std::sync::atomic::Ordering::SeqCst,
            )
            .is_ok()
    {
        std::thread::sleep(std::time::Duration::from_secs(30));
    }
    #[cfg(test)]
    if TEST_UNSUPPORTED_RENAME.with(|fail| fail.replace(false)) {
        return Err(NativeError::Unsupported);
    }
    let result = unsafe {
        libc::syscall(
            libc::SYS_renameat2,
            staging.as_raw_fd(),
            slot_name.as_ptr(),
            output.as_raw_fd(),
            task_name.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    };
    if result == 0 {
        Ok(())
    } else {
        match io::Error::last_os_error().raw_os_error() {
            Some(libc::EEXIST) => Err(NativeError::Exists),
            Some(libc::ENOSYS) | Some(libc::ENOTSUP) | Some(libc::EINVAL) => {
                Err(NativeError::Unsupported)
            }
            _ => Err(NativeError::Io),
        }
    }
}

#[cfg(test)]
thread_local! {
    static TEST_UNSUPPORTED_RENAME: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

#[cfg(test)]
pub(crate) fn fail_next_rename_unsupported() {
    TEST_UNSUPPORTED_RENAME.with(|fail| fail.set(true));
}

#[cfg(test)]
static TEST_BLOCK_RENAME_PID: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

#[cfg(test)]
pub(crate) fn block_next_rename_inside_adapter() {
    TEST_BLOCK_RENAME_PID.store(std::process::id(), std::sync::atomic::Ordering::SeqCst);
}
