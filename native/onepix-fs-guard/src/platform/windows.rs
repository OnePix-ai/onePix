use super::{FileIdentity, NativeError};
use std::collections::BTreeSet;
use std::ffi::CStr;
use std::fs::File;
use std::mem::{size_of, zeroed};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle};
use std::path::{Component, Path, Prefix};
use windows_sys::Win32::Foundation::{
    ERROR_ALREADY_EXISTS, ERROR_FILE_EXISTS, HANDLE, INVALID_HANDLE_VALUE,
};
use windows_sys::Win32::Storage::FileSystem::{
    CreateFileW, FileAttributeTagInfo, FileIdBothDirectoryInfo, FileIdBothDirectoryRestartInfo,
    FileIdInfo, FileRenameInfo, FileStandardInfo, GetFileInformationByHandleEx,
    SetFileInformationByHandle, FILE_ATTRIBUTE_REPARSE_POINT, FILE_ATTRIBUTE_TAG_INFO,
    FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_ID_BOTH_DIR_INFO, FILE_ID_INFO,
    FILE_RENAME_INFO, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, FILE_STANDARD_INFO,
    OPEN_EXISTING,
};

const STATUS_SUCCESS: i32 = 0;
const STATUS_OBJECT_NAME_COLLISION: i32 = 0xC000_0035_u32 as i32;
const FILE_CREATED: usize = 2;
const FILE_OPENED: usize = 1;
const FILE_SUPERSEDED: usize = 0;
const FILE_CREATE: u32 = 2;
const FILE_OPEN: u32 = 1;
const FILE_OPEN_IF: u32 = 3;
const FILE_DIRECTORY_FILE: u32 = 0x0000_0001;
const FILE_NON_DIRECTORY_FILE: u32 = 0x0000_0040;
const FILE_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
const FILE_SYNCHRONOUS_IO_NONALERT: u32 = 0x0000_0020;
const OBJ_CASE_INSENSITIVE: u32 = 0x40;
const SYNCHRONIZE: u32 = 0x0010_0000;
const FILE_READ_ATTRIBUTES: u32 = 0x80;
const FILE_READ_DATA: u32 = 0x1;
const FILE_WRITE_DATA: u32 = 0x2;
const FILE_APPEND_DATA: u32 = 0x4;
const FILE_WRITE_ATTRIBUTES: u32 = 0x100;
const FILE_LIST_DIRECTORY: u32 = 0x1;
const DELETE: u32 = 0x0001_0000;

#[repr(C)]
struct UnicodeString {
    length: u16,
    maximum_length: u16,
    buffer: *mut u16,
}

#[repr(C)]
struct ObjectAttributes {
    length: u32,
    root_directory: HANDLE,
    object_name: *mut UnicodeString,
    attributes: u32,
    security_descriptor: *mut std::ffi::c_void,
    security_quality_of_service: *mut std::ffi::c_void,
}

#[repr(C)]
struct IoStatusBlock {
    status: usize,
    information: usize,
}

#[link(name = "ntdll")]
extern "system" {
    fn NtCreateFile(
        file_handle: *mut HANDLE,
        desired_access: u32,
        object_attributes: *mut ObjectAttributes,
        io_status_block: *mut IoStatusBlock,
        allocation_size: *mut i64,
        file_attributes: u32,
        share_access: u32,
        create_disposition: u32,
        create_options: u32,
        ea_buffer: *mut std::ffi::c_void,
        ea_length: u32,
    ) -> i32;
}

pub fn open_root(path: &Path) -> Result<File, NativeError> {
    if !path.is_absolute() {
        return Err(NativeError::InvalidRoot);
    }
    let mut components = path.components();
    let prefix = match components.next() {
        Some(Component::Prefix(prefix)) => match prefix.kind() {
            Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) => letter,
            _ => return Err(NativeError::Unsupported),
        },
        _ => return Err(NativeError::InvalidRoot),
    };
    if !matches!(components.next(), Some(Component::RootDir)) {
        return Err(NativeError::InvalidRoot);
    }
    let root_text = format!("{}:\\", prefix as char);
    let mut root: Vec<u16> = root_text.encode_utf16().collect();
    root.push(0);
    let handle = unsafe {
        CreateFileW(
            root.as_ptr(),
            FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES | SYNCHRONIZE,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            std::ptr::null(),
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
            0,
        )
    };
    if handle == INVALID_HANDLE_VALUE {
        return Err(NativeError::InvalidRoot);
    }
    let mut directory = unsafe { File::from_raw_handle(handle as _) };
    verify_directory(&directory)?;
    for component in components {
        let segment = match component {
            Component::Normal(segment) => segment,
            _ => return Err(NativeError::InvalidRoot),
        };
        let text = segment.to_str().ok_or(NativeError::InvalidRoot)?;
        let name = std::ffi::CString::new(text).map_err(|_| NativeError::InvalidRoot)?;
        directory = open_dir_at(&directory, &name).map_err(|_| NativeError::InvalidRoot)?;
    }
    Ok(directory)
}

pub fn identity(file: &File) -> Result<FileIdentity, NativeError> {
    let mut info: FILE_ID_INFO = unsafe { zeroed() };
    let ok = unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle() as HANDLE,
            FileIdInfo,
            &mut info as *mut _ as *mut _,
            size_of::<FILE_ID_INFO>() as u32,
        )
    };
    if ok == 0 {
        Err(NativeError::Io)
    } else {
        Ok(FileIdentity {
            volume: info.VolumeSerialNumber,
            mount: info.VolumeSerialNumber,
            file: info.FileId.Identifier,
        })
    }
}

pub fn open_or_create_dir(parent: &File, name: &CStr) -> Result<File, NativeError> {
    nt_open(
        parent,
        name,
        FILE_OPEN_IF,
        FILE_DIRECTORY_FILE,
        false,
        false,
    )
    .map(|(file, _)| file)
}

pub fn create_dir_exclusive(parent: &File, name: &CStr) -> Result<File, NativeError> {
    nt_open(parent, name, FILE_CREATE, FILE_DIRECTORY_FILE, false, false).map(|(file, _)| file)
}

pub fn open_dir_at(parent: &File, name: &CStr) -> Result<File, NativeError> {
    nt_open(parent, name, FILE_OPEN, FILE_DIRECTORY_FILE, false, false).map(|(file, _)| file)
}

pub fn create_file_exclusive(parent: &File, name: &CStr) -> Result<File, NativeError> {
    let (file, _) = nt_open(
        parent,
        name,
        FILE_CREATE,
        FILE_NON_DIRECTORY_FILE,
        true,
        false,
    )?;
    verify_regular(&file)?;
    Ok(file)
}

pub fn open_or_create_regular(parent: &File, name: &CStr) -> Result<File, NativeError> {
    let (file, _) = nt_open(
        parent,
        name,
        FILE_OPEN_IF,
        FILE_NON_DIRECTORY_FILE,
        true,
        false,
    )?;
    verify_regular(&file)?;
    Ok(file)
}

pub fn open_regular_at(parent: &File, name: &CStr) -> Result<File, NativeError> {
    let (file, _) = nt_open(
        parent,
        name,
        FILE_OPEN,
        FILE_NON_DIRECTORY_FILE,
        true,
        false,
    )?;
    verify_regular(&file)?;
    Ok(file)
}

pub fn verify_regular(file: &File) -> Result<(), NativeError> {
    verify_not_reparse(file)?;
    let mut info: FILE_STANDARD_INFO = unsafe { zeroed() };
    let ok = unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle() as HANDLE,
            FileStandardInfo,
            &mut info as *mut _ as *mut _,
            size_of::<FILE_STANDARD_INFO>() as u32,
        )
    };
    if ok != 0 && info.Directory == 0 && info.NumberOfLinks == 1 {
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
    directory.sync_all().map_err(|_| NativeError::Unsupported)
}

pub fn tree_contains_exactly(
    root: &File,
    expected_artifacts: &[&str],
    marker: &str,
) -> Result<bool, NativeError> {
    let mut expected_files = expected_artifacts
        .iter()
        .map(|path| (*path).to_owned())
        .collect::<BTreeSet<_>>();
    expected_files.insert(marker.to_owned());
    let mut expected_directories = BTreeSet::new();
    for path in expected_artifacts {
        let mut prefix = String::new();
        let segments = path.split('/').collect::<Vec<_>>();
        for segment in &segments[..segments.len().saturating_sub(1)] {
            if !prefix.is_empty() {
                prefix.push('/');
            }
            prefix.push_str(segment);
            expected_directories.insert(prefix.clone());
        }
    }
    let mut files = BTreeSet::new();
    let mut directories = BTreeSet::new();
    walk_tree(root, identity(root)?, "", &mut files, &mut directories)?;
    Ok(files == expected_files && directories == expected_directories)
}

fn walk_tree(
    directory: &File,
    root_identity: FileIdentity,
    prefix: &str,
    files: &mut BTreeSet<String>,
    directories: &mut BTreeSet<String>,
) -> Result<(), NativeError> {
    let entries = enumerate_names(directory)?;
    for text in entries {
        if text == "." || text == ".." {
            continue;
        }
        let name = std::ffi::CString::new(text.as_str()).map_err(|_| NativeError::InvalidEntry)?;
        let path = if prefix.is_empty() {
            text
        } else {
            format!("{prefix}/{text}")
        };
        match open_dir_at(directory, &name) {
            Ok(child) => {
                let child_identity = identity(&child)?;
                if child_identity.volume != root_identity.volume
                    || child_identity.mount != root_identity.mount
                {
                    return Err(NativeError::Unsupported);
                }
                directories.insert(path.clone());
                walk_tree(&child, root_identity, &path, files, directories)?;
            }
            Err(_) => {
                let file = open_regular_at(directory, &name)?;
                let file_identity = identity(&file)?;
                if file_identity.volume != root_identity.volume
                    || file_identity.mount != root_identity.mount
                {
                    return Err(NativeError::Unsupported);
                }
                files.insert(path);
            }
        }
    }
    Ok(())
}

fn enumerate_names(directory: &File) -> Result<Vec<String>, NativeError> {
    const BUFFER_BYTES: usize = 64 * 1024;
    let mut storage = vec![0_usize; BUFFER_BYTES.div_ceil(size_of::<usize>())];
    let buffer =
        unsafe { std::slice::from_raw_parts_mut(storage.as_mut_ptr().cast::<u8>(), BUFFER_BYTES) };
    let mut restart = true;
    let mut names = Vec::new();
    loop {
        let class = if restart {
            FileIdBothDirectoryRestartInfo
        } else {
            FileIdBothDirectoryInfo
        };
        let ok = unsafe {
            GetFileInformationByHandleEx(
                directory.as_raw_handle() as HANDLE,
                class,
                buffer.as_mut_ptr().cast(),
                buffer.len() as u32,
            )
        };
        if ok == 0 {
            let raw = std::io::Error::last_os_error().raw_os_error();
            if raw == Some(windows_sys::Win32::Foundation::ERROR_NO_MORE_FILES as i32) {
                break;
            }
            return Err(NativeError::Unsupported);
        }
        restart = false;
        let mut offset = 0_usize;
        loop {
            if offset + size_of::<FILE_ID_BOTH_DIR_INFO>() > buffer.len() {
                return Err(NativeError::InvalidEntry);
            }
            let info = unsafe { &*(buffer.as_ptr().add(offset) as *const FILE_ID_BOTH_DIR_INFO) };
            let name_bytes = info.FileNameLength as usize;
            let fixed = std::mem::offset_of!(FILE_ID_BOTH_DIR_INFO, FileName);
            if name_bytes % 2 != 0 || offset + fixed + name_bytes > buffer.len() {
                return Err(NativeError::InvalidEntry);
            }
            let wide = unsafe {
                std::slice::from_raw_parts(
                    (buffer.as_ptr().add(offset + fixed)).cast::<u16>(),
                    name_bytes / 2,
                )
            };
            names.push(String::from_utf16(wide).map_err(|_| NativeError::InvalidEntry)?);
            if info.NextEntryOffset == 0 {
                break;
            }
            offset = offset
                .checked_add(info.NextEntryOffset as usize)
                .ok_or(NativeError::InvalidEntry)?;
        }
    }
    Ok(names)
}

pub fn rename_no_replace(
    staging: &File,
    slot_name: &CStr,
    output: &File,
    task_name: &CStr,
) -> Result<(), NativeError> {
    let (slot, _) = nt_open(
        staging,
        slot_name,
        FILE_OPEN,
        FILE_DIRECTORY_FILE,
        false,
        true,
    )?;
    let name = task_name
        .to_str()
        .map_err(|_| NativeError::InvalidEntry)?
        .encode_utf16()
        .collect::<Vec<_>>();
    let header = std::mem::offset_of!(FILE_RENAME_INFO, FileName);
    let byte_len = header + name.len() * size_of::<u16>();
    // Use machine-word storage so the typed FILE_RENAME_INFO access is aligned.
    let mut storage = vec![0_usize; byte_len.div_ceil(size_of::<usize>())];
    let info = storage.as_mut_ptr() as *mut FILE_RENAME_INFO;
    unsafe {
        (*info).Anonymous.ReplaceIfExists = false;
        (*info).RootDirectory = output.as_raw_handle() as HANDLE;
        (*info).FileNameLength = (name.len() * size_of::<u16>()) as u32;
        std::ptr::copy_nonoverlapping(
            name.as_ptr(),
            (info as *mut u8).add(header).cast::<u16>(),
            name.len(),
        );
    }
    let ok = unsafe {
        SetFileInformationByHandle(
            slot.as_raw_handle() as HANDLE,
            FileRenameInfo,
            storage.as_ptr() as *const _,
            byte_len as u32,
        )
    };
    if ok != 0 {
        Ok(())
    } else {
        match std::io::Error::last_os_error().raw_os_error() {
            Some(code)
                if code == ERROR_ALREADY_EXISTS as i32 || code == ERROR_FILE_EXISTS as i32 =>
            {
                Err(NativeError::Exists)
            }
            _ => Err(NativeError::Unsupported),
        }
    }
}

fn nt_open(
    parent: &File,
    name: &CStr,
    disposition: u32,
    kind: u32,
    writable: bool,
    delete_access: bool,
) -> Result<(File, usize), NativeError> {
    let text = name.to_str().map_err(|_| NativeError::InvalidEntry)?;
    let mut wide = text.encode_utf16().collect::<Vec<_>>();
    let mut unicode = UnicodeString {
        length: (wide.len() * size_of::<u16>()) as u16,
        maximum_length: (wide.len() * size_of::<u16>()) as u16,
        buffer: wide.as_mut_ptr(),
    };
    let mut attributes = ObjectAttributes {
        length: size_of::<ObjectAttributes>() as u32,
        root_directory: parent.as_raw_handle() as HANDLE,
        object_name: &mut unicode,
        attributes: OBJ_CASE_INSENSITIVE,
        security_descriptor: std::ptr::null_mut(),
        security_quality_of_service: std::ptr::null_mut(),
    };
    let mut status = IoStatusBlock {
        status: 0,
        information: 0,
    };
    let mut handle: HANDLE = 0;
    let access = FILE_READ_ATTRIBUTES
        | SYNCHRONIZE
        | if delete_access { DELETE } else { 0 }
        | if kind == FILE_DIRECTORY_FILE {
            FILE_LIST_DIRECTORY
        } else {
            FILE_READ_DATA
                | if writable {
                    FILE_WRITE_DATA | FILE_APPEND_DATA | FILE_WRITE_ATTRIBUTES
                } else {
                    0
                }
        };
    let result = unsafe {
        NtCreateFile(
            &mut handle,
            access,
            &mut attributes,
            &mut status,
            std::ptr::null_mut(),
            0,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            disposition,
            kind | FILE_OPEN_REPARSE_POINT | FILE_SYNCHRONOUS_IO_NONALERT,
            std::ptr::null_mut(),
            0,
        )
    };
    if result != STATUS_SUCCESS || handle == 0 || handle == INVALID_HANDLE_VALUE {
        return if disposition == FILE_CREATE && result == STATUS_OBJECT_NAME_COLLISION {
            Err(NativeError::Exists)
        } else {
            Err(NativeError::Io)
        };
    }
    let file = unsafe { File::from_raw_handle(handle as _) };
    if !matches!(
        status.information,
        FILE_CREATED | FILE_OPENED | FILE_SUPERSEDED
    ) {
        return Err(NativeError::Io);
    }
    verify_not_reparse(&file)?;
    if kind == FILE_DIRECTORY_FILE {
        verify_directory(&file)?;
    }
    Ok((file, status.information))
}

fn verify_directory(file: &File) -> Result<(), NativeError> {
    verify_not_reparse(file)?;
    let mut info: FILE_STANDARD_INFO = unsafe { zeroed() };
    let ok = unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle() as HANDLE,
            FileStandardInfo,
            &mut info as *mut _ as *mut _,
            size_of::<FILE_STANDARD_INFO>() as u32,
        )
    };
    if ok != 0 && info.Directory != 0 {
        Ok(())
    } else {
        Err(NativeError::InvalidEntry)
    }
}

fn verify_not_reparse(file: &File) -> Result<(), NativeError> {
    let mut info: FILE_ATTRIBUTE_TAG_INFO = unsafe { zeroed() };
    let ok = unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle() as HANDLE,
            FileAttributeTagInfo,
            &mut info as *mut _ as *mut _,
            size_of::<FILE_ATTRIBUTE_TAG_INFO>() as u32,
        )
    };
    if ok != 0 && info.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT == 0 {
        Ok(())
    } else {
        Err(NativeError::InvalidEntry)
    }
}
