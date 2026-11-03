use super::NativeError;
use std::ffi::CStr;
use std::fs::File;
use std::io;
use std::os::fd::AsRawFd;
use std::os::macos::fs::MetadataExt;
use std::os::unix::ffi::OsStrExt;
use std::path::Path;
use sha2::{Digest, Sha256};

/// Persistent volume UUID + file ID + birth time. Device/mount numbers are boot-local.
pub fn directory_continuity(file: &File) -> Result<String, NativeError> {
    let metadata = file.metadata().map_err(|_| NativeError::Io)?;
    if !metadata.is_dir() { return Err(NativeError::InvalidEntry); }
    let mut stat: libc::statfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::fstatfs(file.as_raw_fd(), &mut stat) } != 0 { return Err(NativeError::Unsupported); }
    let mount_path = unsafe { CStr::from_ptr(stat.f_mntonname.as_ptr()) };
    let mount = super::open_root(Path::new(std::ffi::OsStr::from_bytes(mount_path.to_bytes())))?;
    let root_id=super::identity(file)?;
    let mount_id=super::identity(&mount)?;
    if root_id.volume!=mount_id.volume || root_id.mount!=mount_id.mount { return Err(NativeError::IdentityChanged); }
    let mut attributes: libc::attrlist = unsafe { std::mem::zeroed() };
    attributes.bitmapcount=libc::ATTR_BIT_MAP_COUNT as u16;
    attributes.volattr=libc::ATTR_VOL_INFO | libc::ATTR_VOL_UUID;
    let mut bytes=[0u8;20];
    if unsafe { libc::fgetattrlist(mount.as_raw_fd(), (&mut attributes as *mut libc::attrlist).cast(), bytes.as_mut_ptr().cast(), bytes.len(), 0) } != 0
        || u32::from_ne_bytes(bytes[..4].try_into().map_err(|_|NativeError::Io)?)!=20
        || bytes[4..].iter().all(|byte|*byte==0) { return Err(NativeError::Unsupported); }
    let mut hash=Sha256::new();
    hash.update(b"onepix-directory-continuity-v1\0");hash.update(&bytes[4..]);
    hash.update(root_id.file);hash.update(metadata.st_birthtime().to_be_bytes());hash.update(metadata.st_birthtime_nsec().to_be_bytes());
    if super::identity(file)?!=root_id || super::identity(&mount)?!=mount_id { return Err(NativeError::IdentityChanged); }
    Ok(format!("{:x}",hash.finalize()))
}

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
        libc::renameatx_np(
            staging.as_raw_fd(),
            slot_name.as_ptr(),
            output.as_raw_fd(),
            task_name.as_ptr(),
            libc::RENAME_EXCL,
        )
    };
    if result == 0 {
        Ok(())
    } else {
        match io::Error::last_os_error().raw_os_error() {
            Some(libc::EEXIST) => Err(NativeError::Exists),
            Some(libc::ENOTSUP) | Some(libc::EINVAL) => Err(NativeError::Unsupported),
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
