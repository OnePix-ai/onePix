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
