use super::{FileIdentity, NativeError};
use std::ffi::{CStr, CString};
use std::fs::File;
use std::io;
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::path::{Component, Path};

pub fn open_root(path: &Path) -> Result<File, NativeError> {
    if !path.is_absolute() {
        return Err(NativeError::InvalidRoot);
    }
    let slash = CString::new("/").expect("fixed root path");
    let fd = unsafe {
        libc::open(
            slash.as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_CLOEXEC | libc::O_NOFOLLOW,
        )
    };
    if fd < 0 {
        return Err(NativeError::InvalidRoot);
    }
    let mut directory = unsafe { File::from_raw_fd(fd) };
    for component in path.components() {
        match component {
            Component::RootDir => {}
            Component::Normal(segment) => {
                let name =
                    CString::new(segment.as_bytes()).map_err(|_| NativeError::InvalidRoot)?;
                directory = open_dir_at(&directory, &name).map_err(|_| NativeError::InvalidRoot)?;
            }
            _ => return Err(NativeError::InvalidRoot),
        }
    }
    verify_directory(&directory)?;
    Ok(directory)
}

pub fn identity(file: &File) -> Result<FileIdentity, NativeError> {
    let metadata = file.metadata().map_err(|_| NativeError::Io)?;
    Ok(FileIdentity {
        volume: metadata.dev(),
        file: (metadata.ino() as u128).to_be_bytes(),
    })
}

pub fn open_or_create_dir(parent: &File, name: &CStr) -> Result<File, NativeError> {
    let result = unsafe { libc::mkdirat(parent.as_raw_fd(), name.as_ptr(), 0o700) };
    if result != 0 && io::Error::last_os_error().raw_os_error() != Some(libc::EEXIST) {
        return Err(NativeError::Io);
    }
    open_dir_at(parent, name)
}

pub fn create_dir_exclusive(parent: &File, name: &CStr) -> Result<File, NativeError> {
    if unsafe { libc::mkdirat(parent.as_raw_fd(), name.as_ptr(), 0o700) } != 0 {
        return match io::Error::last_os_error().raw_os_error() {
            Some(libc::EEXIST) => Err(NativeError::Exists),
            _ => Err(NativeError::Io),
        };
    }
    open_dir_at(parent, name)
}

pub fn open_dir_at(parent: &File, name: &CStr) -> Result<File, NativeError> {
    let fd = unsafe {
        libc::openat(
            parent.as_raw_fd(),
            name.as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_CLOEXEC | libc::O_NOFOLLOW,
        )
    };
    if fd < 0 {
        return match io::Error::last_os_error().raw_os_error() {
            Some(libc::ENOENT) => Err(NativeError::NotFound),
            Some(libc::ELOOP) | Some(libc::ENOTDIR) => Err(NativeError::InvalidEntry),
            _ => Err(NativeError::Io),
        };
    }
    let file = unsafe { File::from_raw_fd(fd) };
    verify_directory(&file)?;
    Ok(file)
}

pub fn create_file_exclusive(parent: &File, name: &CStr) -> Result<File, NativeError> {
    let fd = unsafe {
        libc::openat(
            parent.as_raw_fd(),
            name.as_ptr(),
            libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_CLOEXEC | libc::O_NOFOLLOW,
            0o600,
        )
    };
    if fd < 0 {
        return match io::Error::last_os_error().raw_os_error() {
            Some(libc::EEXIST) => Err(NativeError::Exists),
            Some(libc::ELOOP) => Err(NativeError::InvalidEntry),
            _ => Err(NativeError::Io),
        };
    }
    let file = unsafe { File::from_raw_fd(fd) };
    verify_regular(&file)?;
    Ok(file)
}

pub fn open_or_create_regular(parent: &File, name: &CStr) -> Result<File, NativeError> {
    let fd = unsafe {
        libc::openat(
            parent.as_raw_fd(),
            name.as_ptr(),
            libc::O_RDWR | libc::O_CREAT | libc::O_CLOEXEC | libc::O_NOFOLLOW,
            0o600,
        )
    };
    if fd < 0 {
        return match io::Error::last_os_error().raw_os_error() {
            Some(libc::ELOOP) => Err(NativeError::InvalidEntry),
            _ => Err(NativeError::Io),
        };
    }
    let file = unsafe { File::from_raw_fd(fd) };
    verify_regular(&file)?;
    Ok(file)
}

pub fn open_regular_at(parent: &File, name: &CStr) -> Result<File, NativeError> {
    let fd = unsafe {
        libc::openat(
            parent.as_raw_fd(),
            name.as_ptr(),
            libc::O_RDONLY | libc::O_CLOEXEC | libc::O_NOFOLLOW | libc::O_NONBLOCK,
        )
    };
    if fd < 0 {
        return match io::Error::last_os_error().raw_os_error() {
            Some(libc::ENOENT) => Err(NativeError::NotFound),
            Some(libc::ELOOP) => Err(NativeError::InvalidEntry),
            _ => Err(NativeError::Io),
        };
    }
    let file = unsafe { File::from_raw_fd(fd) };
    verify_regular(&file)?;
    Ok(file)
}

pub fn verify_regular(file: &File) -> Result<(), NativeError> {
    let metadata = file.metadata().map_err(|_| NativeError::Io)?;
    if metadata.file_type().is_file() && metadata.nlink() == 1 {
        Ok(())
    } else {
        Err(NativeError::InvalidEntry)
    }
}

pub fn revalidate_at(
    parent: &File,
    name: &CStr,
    expected: FileIdentity,
    directory: bool,
) -> Result<(), NativeError> {
    let opened = if directory {
        open_dir_at(parent, name)?
    } else {
        open_regular_at(parent, name)?
    };
    if identity(&opened)? == expected {
        Ok(())
    } else {
        Err(NativeError::IdentityChanged)
    }
}

pub fn sync_dir(directory: &File) -> Result<(), NativeError> {
    directory
        .sync_all()
        .map_err(|error| match error.raw_os_error() {
            Some(libc::EINVAL) | Some(libc::ENOTSUP) => NativeError::Unsupported,
            _ => NativeError::Io,
        })
}

fn verify_directory(file: &File) -> Result<(), NativeError> {
    let metadata = file.metadata().map_err(|_| NativeError::Io)?;
    if metadata.file_type().is_dir() {
        Ok(())
    } else {
        Err(NativeError::InvalidEntry)
    }
}
