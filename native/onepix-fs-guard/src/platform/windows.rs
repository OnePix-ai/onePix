use super::{windows_executable_allow_mask_is_dangerous, windows_open_status_error, FileIdentity, NativeError};
use std::collections::BTreeSet;
use std::ffi::CStr;
use std::fs::File;
use std::mem::{size_of, zeroed};
use std::os::windows::io::{AsRawHandle, FromRawHandle};
use std::path::{Component, Path, Prefix};
use windows_sys::Win32::Foundation::{
    CloseHandle, LocalFree, ERROR_ALREADY_EXISTS, ERROR_FILE_EXISTS, ERROR_SUCCESS, HANDLE,
    INVALID_HANDLE_VALUE,
};
use windows_sys::Win32::Security::Authorization::{GetSecurityInfo, SE_FILE_OBJECT};
use windows_sys::Win32::Security::{
    CreateWellKnownSid, GetAce, WinAuthenticatedUserSid, WinBuiltinUsersSid, WinWorldSid,
    ACCESS_ALLOWED_ACE, ACL, DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR,
    SECURITY_MAX_SID_SIZE,
};
use windows_sys::Win32::Storage::FileSystem::{
    CreateFileW, FileAttributeTagInfo, FileIdBothDirectoryInfo, FileIdBothDirectoryRestartInfo,
    FileIdInfo, FileRenameInfo, FileStandardInfo, GetFileInformationByHandleEx, GetFileType,
    SetFileInformationByHandle, GetVolumeInformationByHandleW, GetDriveTypeW, FILE_ATTRIBUTE_REPARSE_POINT, FILE_ATTRIBUTE_TAG_INFO,
    FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
    FILE_ID_BOTH_DIR_INFO, FILE_ID_INFO, FILE_RENAME_INFO, FILE_SHARE_DELETE,
    FILE_SHARE_READ, FILE_SHARE_WRITE, FILE_STANDARD_INFO, FILE_TYPE_DISK, OPEN_EXISTING,
    READ_CONTROL,
};
use windows_sys::Win32::System::LibraryLoader::GetModuleFileNameW;

const DRIVE_FIXED:u32=3;
const STATUS_SUCCESS: i32 = 0;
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
const ACCESS_ALLOWED_ACE_TYPE: u8 = 0;
const ACCESS_ALLOWED_COMPOUND_ACE_TYPE: u8 = 4;
const ACCESS_ALLOWED_OBJECT_ACE_TYPE: u8 = 5;
const ACCESS_ALLOWED_CALLBACK_ACE_TYPE: u8 = 9;
const ACCESS_ALLOWED_CALLBACK_OBJECT_ACE_TYPE: u8 = 11;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ExecutableInspection {
    pub acl_safe: bool,
    pub executable_type: bool,
    pub reparse_point: bool,
}

pub fn inspect_current_executable() -> Result<ExecutableInspection, NativeError> {
    let mut path = vec![0_u16; 32_768];
    let length = unsafe { GetModuleFileNameW(std::ptr::null_mut(), path.as_mut_ptr(), 32_768) };
    if length == 0 || length as usize >= path.len() {
        return Err(NativeError::Io);
    }
    path.truncate(length as usize);
    path.push(0);
    let handle = unsafe {
        CreateFileW(
            path.as_ptr(),
            READ_CONTROL | FILE_READ_ATTRIBUTES,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            std::ptr::null(),
            OPEN_EXISTING,
            FILE_FLAG_OPEN_REPARSE_POINT,
            std::ptr::null_mut(),
        )
    };
    if handle == INVALID_HANDLE_VALUE {
        return Err(NativeError::Io);
    }
    let result = inspect_executable_handle(handle);
    unsafe {
        CloseHandle(handle);
    }
    result
}

fn inspect_executable_handle(handle: HANDLE) -> Result<ExecutableInspection, NativeError> {
    let executable_type = unsafe { GetFileType(handle) } == FILE_TYPE_DISK;
    let mut attributes = FILE_ATTRIBUTE_TAG_INFO::default();
    if unsafe {
        GetFileInformationByHandleEx(
            handle,
            FileAttributeTagInfo,
            (&mut attributes as *mut FILE_ATTRIBUTE_TAG_INFO).cast(),
            size_of::<FILE_ATTRIBUTE_TAG_INFO>() as u32,
        )
    } == 0
    {
        return Err(NativeError::Io);
    }
    let reparse_point = attributes.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0;
    let acl_safe = executable_acl_is_safe(handle)?;
    Ok(ExecutableInspection {
        acl_safe,
        executable_type,
        reparse_point,
    })
}

fn executable_acl_is_safe(handle: HANDLE) -> Result<bool, NativeError> {
    let broad_sids = [
        well_known_sid(WinWorldSid)?,
        well_known_sid(WinAuthenticatedUserSid)?,
        well_known_sid(WinBuiltinUsersSid)?,
    ];
    let mut dacl: *mut ACL = std::ptr::null_mut();
    let mut descriptor: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
    let status = unsafe {
        GetSecurityInfo(
            handle,
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut dacl,
            std::ptr::null_mut(),
            &mut descriptor,
        )
    };
    if status != ERROR_SUCCESS || descriptor.is_null() {
        return Err(NativeError::Io);
    }
    let result = if dacl.is_null() {
        false
    } else {
        let mut safe = true;
        for index in 0..unsafe { (*dacl).AceCount } as u32 {
            let mut raw = std::ptr::null_mut();
            if unsafe { GetAce(dacl, index, &mut raw) } == 0 || raw.is_null() {
                safe = false;
                break;
            }
            let header = unsafe { &*(raw as *const windows_sys::Win32::Security::ACE_HEADER) };
            if matches!(
                header.AceType,
                ACCESS_ALLOWED_COMPOUND_ACE_TYPE
                    | ACCESS_ALLOWED_OBJECT_ACE_TYPE
                    | ACCESS_ALLOWED_CALLBACK_ACE_TYPE
                    | ACCESS_ALLOWED_CALLBACK_OBJECT_ACE_TYPE
            ) {
                safe = false;
                break;
            }
            if header.AceType != ACCESS_ALLOWED_ACE_TYPE {
                continue;
            }
            let sid_offset = size_of::<ACCESS_ALLOWED_ACE>() - size_of::<u32>();
            let ace_bytes = usize::from(header.AceSize);
            if ace_bytes < sid_offset + 8 {
                safe = false;
                break;
            }
            let ace = unsafe { &*(raw as *const ACCESS_ALLOWED_ACE) };
            let sid = (&ace.SidStart as *const u32).cast::<u8>();
            let available_sid_bytes = ace_bytes - sid_offset;
            let sub_authority_count = unsafe { *sid.add(1) } as usize;
            let sid_length = 8 + sub_authority_count * size_of::<u32>();
            if unsafe { *sid } != 1
                || sid_length > available_sid_bytes
                || sid_length > SECURITY_MAX_SID_SIZE as usize
            {
                safe = false;
                break;
            }
            let sid_bytes = unsafe { std::slice::from_raw_parts(sid, sid_length) };
            if windows_executable_allow_mask_is_dangerous(ace.Mask)
                && broad_sids.iter().any(|broad| broad.as_slice() == sid_bytes)
            {
                safe = false;
                break;
            }
        }
        safe
    };
    unsafe {
        LocalFree(descriptor);
    }
    Ok(result)
}

fn well_known_sid(kind: i32) -> Result<Vec<u8>, NativeError> {
    let mut bytes = vec![0_u8; SECURITY_MAX_SID_SIZE as usize];
    let mut length = bytes.len() as u32;
    if unsafe {
        CreateWellKnownSid(
            kind,
            std::ptr::null_mut(),
            bytes.as_mut_ptr().cast(),
            &mut length,
        )
    } == 0
    {
        return Err(NativeError::Io);
    }
    bytes.truncate(length as usize);
    Ok(bytes)
}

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
    fn NtFlushBuffersFile(handle: HANDLE, status: *mut IoStatusBlock) -> i32;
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

pub fn open_root(path: &Path) -> Result<File, NativeError> { retained_root(path).map(|(root,_)|root) }

pub fn retained_root(path: &Path) -> Result<(File, Vec<File>), NativeError> {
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
    if unsafe { GetDriveTypeW(root.as_ptr()) } != DRIVE_FIXED { return Err(NativeError::Unsupported); }
    let handle = unsafe {
        CreateFileW(
            root.as_ptr(),
            FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES | SYNCHRONIZE,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            std::ptr::null(),
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
            std::ptr::null_mut(),
        )
    };
    if handle == INVALID_HANDLE_VALUE {
        return Err(NativeError::InvalidRoot);
    }
    let mut directory = unsafe { File::from_raw_handle(handle as _) };
    verify_directory(&directory)?;
    require_ntfs(&directory)?;
    let mut ancestors=Vec::new();
    for component in components {
        let segment = match component {
            Component::Normal(segment) => segment,
            _ => return Err(NativeError::InvalidRoot),
        };
        let text = segment.to_str().ok_or(NativeError::InvalidRoot)?;
        let name = std::ffi::CString::new(text).map_err(|_| NativeError::InvalidRoot)?;
        let child=open_dir_at(&directory,&name)?;
        ancestors.push(pin_directory(&directory)?);
        directory=child;
    }
    ancestors.push(pin_directory(&directory)?);
    Ok((directory,ancestors))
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
    nt_open(parent, name, FILE_CREATE, FILE_DIRECTORY_FILE, false, true).map(|(file, _)| file)
}

/// Fixed control directory: it will never be renamed/deleted through this handle.
/// Its retained anti-replacement pin must be able to deny delete sharing.
pub fn create_dir_exclusive_unmoved(parent:&File,name:&CStr)->Result<File,NativeError>{
    nt_open(parent,name,FILE_CREATE,FILE_DIRECTORY_FILE,false,false).map(|(file,_)|file)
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
        true,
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
        false,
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
    if ok != 0 && !info.Directory && info.NumberOfLinks == 1 {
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
    // Reopen targets this admitted object, never a newly resolved current path.
    // Only directories whose namespace was mutated acquire metadata-write rights.
    let writable = reopen(directory, FILE_LIST_DIRECTORY | FILE_WRITE_DATA | FILE_APPEND_DATA | FILE_WRITE_ATTRIBUTES | 0x10 | FILE_READ_ATTRIBUTES | SYNCHRONIZE, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)?;
    let mut status=IoStatusBlock{status:0,information:0};
    let result=unsafe{NtFlushBuffersFile(writable.as_raw_handle() as HANDLE,&mut status)};
    if result!=0 {eprintln!("onepix-native-api NtFlushBuffersFile ntstatus=0x{:08x} access=metadata-write flags=full",result as u32);}
    nt_status(result)?;
    if identity(&writable)? != identity(directory)? {return Err(NativeError::IdentityChanged)}
    Ok(())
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
    let entries = enumerate_names(directory,16384)?;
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

fn enumerate_names(directory: &File, limit: usize) -> Result<Vec<String>, NativeError> {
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
            let name=String::from_utf16(wide).map_err(|_|NativeError::InvalidEntry)?;
            if name!="."&&name!=".." { if names.len()>=limit{return Err(NativeError::InvalidEntry)} names.push(name); }
            if info.NextEntryOffset == 0 {
                break;
            }
            offset = offset
                .checked_add(info.NextEntryOffset as usize)
                .ok_or(NativeError::InvalidEntry)?;
        }
    }
    names.sort_by(|a,b|a.as_bytes().cmp(b.as_bytes()));
    Ok(names)
}

fn rename_last_error(replace: bool, unexpected: NativeError) -> NativeError {
    let code = std::io::Error::last_os_error().raw_os_error().unwrap_or(0) as u32;
    if code == ERROR_ALREADY_EXISTS || code == ERROR_FILE_EXISTS {
        return NativeError::Exists;
    }
    eprintln!(
        "onepix-native-api SetFileInformationByHandleRename win32=0x{:08x} replace={}",
        code, u8::from(replace),
    );
    unexpected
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
        Err(rename_last_error(false, NativeError::Unsupported))
    }
}

pub fn rename_record(
    staging: &File,
    slot_name: &CStr,
    task_name: &CStr,
) -> Result<(), NativeError> {
    let (slot, _) = nt_open(
        staging,
        slot_name,
        FILE_OPEN,
        FILE_NON_DIRECTORY_FILE,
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
        (*info).Anonymous.ReplaceIfExists = true;
        (*info).RootDirectory = staging.as_raw_handle() as HANDLE;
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
        Err(rename_last_error(true, NativeError::Unsupported))
    }
}

pub fn rename_record_no_replace(
    staging: &File,
    slot_name: &CStr,
    task_name: &CStr,
) -> Result<(), NativeError> {
    let (slot, _) = nt_open(
        staging,
        slot_name,
        FILE_OPEN,
        0,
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
        (*info).RootDirectory = staging.as_raw_handle() as HANDLE;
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
        Err(rename_last_error(false, NativeError::Unsupported))
    }
}

pub fn move_record_no_replace(
    staging: &File,
    slot_name: &CStr,
    output: &File,
    task_name: &CStr,
) -> Result<(), NativeError> {
    let (slot, _) = nt_open(
        staging,
        slot_name,
        FILE_OPEN,
        FILE_NON_DIRECTORY_FILE,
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
        Err(rename_last_error(false, NativeError::Unsupported))
    }
}

pub fn unlink_record(parent: &File, name: &CStr) -> Result<(), NativeError> {
    use windows_sys::Win32::Storage::FileSystem::{FILE_DISPOSITION_INFO, FileDispositionInfo};
    let (file, _) = nt_open(parent, name, FILE_OPEN, FILE_NON_DIRECTORY_FILE, false, true)?;
    let disposition = FILE_DISPOSITION_INFO { DeleteFile: true };
    let ok = unsafe { SetFileInformationByHandle(file.as_raw_handle() as HANDLE,
        FileDispositionInfo, &disposition as *const _ as *const _, size_of::<FILE_DISPOSITION_INFO>() as u32) };
    if ok != 0 { Ok(()) } else { Err(NativeError::Io) }
}

pub fn remove_record_directory(parent: &File, name: &CStr) -> Result<(), NativeError> {
    use windows_sys::Win32::Storage::FileSystem::{FILE_DISPOSITION_INFO, FileDispositionInfo};
    let (file, _) = nt_open(parent, name, FILE_OPEN, FILE_DIRECTORY_FILE, false, true)?;
    let disposition = FILE_DISPOSITION_INFO { DeleteFile: true };
    let ok = unsafe { SetFileInformationByHandle(file.as_raw_handle() as HANDLE,
        FileDispositionInfo, &disposition as *const _ as *const _, size_of::<FILE_DISPOSITION_INFO>() as u32) };
    if ok != 0 { Ok(()) } else { Err(NativeError::Io) }
}

fn nt_open(
    parent: &File,
    name: &CStr,
    disposition: u32,
    kind: u32,
    writable: bool,
    delete_access: bool,
) -> Result<(File, usize), NativeError> {
    nt_open_shared(parent,name,disposition,kind,writable,delete_access,if disposition==FILE_CREATE && kind==FILE_NON_DIRECTORY_FILE { FILE_SHARE_READ } else { FILE_SHARE_READ|FILE_SHARE_WRITE|FILE_SHARE_DELETE })
}
fn nt_open_shared(parent:&File,name:&CStr,disposition:u32,kind:u32,writable:bool,delete_access:bool,share:u32)->Result<(File,usize),NativeError>{
    let text = name.to_str().map_err(|_| NativeError::InvalidEntry)?;
    validate_component(text)?;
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
    let mut handle: HANDLE = std::ptr::null_mut();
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
            share,
            disposition,
            kind | FILE_OPEN_REPARSE_POINT | FILE_SYNCHRONOUS_IO_NONALERT,
            std::ptr::null_mut(),
            0,
        )
    };
    if result != STATUS_SUCCESS || handle.is_null() || handle == INVALID_HANDLE_VALUE {
        let error = windows_open_status_error(result, disposition == FILE_CREATE);
        if error == NativeError::Io {
            eprintln!(
                "onepix-native-api NtCreateFileChild ntstatus=0x{:08x} access=0x{:08x} share=0x{:08x} disposition=0x{:08x} kind=0x{:08x}",
                result as u32, access, share, disposition, kind,
            );
        }
        return Err(error);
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
    if ok != 0 && info.Directory {
        use windows_sys::Win32::Storage::FileSystem::{FileCaseSensitiveInfo,FILE_CASE_SENSITIVE_INFO};
        let mut case:FILE_CASE_SENSITIVE_INFO=unsafe{zeroed()};
        if unsafe{GetFileInformationByHandleEx(file.as_raw_handle() as HANDLE,FileCaseSensitiveInfo,(&mut case as *mut FILE_CASE_SENSITIVE_INFO).cast(),size_of::<FILE_CASE_SENSITIVE_INFO>() as u32)}==0 || case.Flags&1!=0 {return Err(NativeError::Unsupported)}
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

pub fn record_entry_exists(parent: &File, name: &CStr) -> Result<bool, NativeError> {
    match nt_open(parent, name, FILE_OPEN, 0, false, false) {
        Ok(_) => Ok(true), Err(NativeError::NotFound) => Ok(false), Err(error) => Err(error),
    }
}

fn nt_status(status:i32)->Result<(),NativeError>{
    match status as u32 {0=>Ok(()),0xc0000034|0xc000003a=>Err(NativeError::NotFound),0xc0000035=>Err(NativeError::Exists),0xc00000bb|0xc0000010=>Err(NativeError::Unsupported),_=>Err(NativeError::Io)}
}
fn reopen(file: &File, access: u32, share: u32) -> Result<File, NativeError> {
    // ReOpenFile forces FILE_NON_DIRECTORY_FILE, even with BACKUP_SEMANTICS.
    // An empty name reopens this admitted object without resolving a path.
    // See https://github.com/libuv/libuv/pull/5321.
    let mut name = UnicodeString {
        length: 0,
        maximum_length: 0,
        buffer: std::ptr::null_mut(),
    };
    let mut attributes = ObjectAttributes {
        length: size_of::<ObjectAttributes>() as u32,
        root_directory: file.as_raw_handle() as HANDLE,
        object_name: &mut name,
        attributes: 0,
        security_descriptor: std::ptr::null_mut(),
        security_quality_of_service: std::ptr::null_mut(),
    };
    let mut status = IoStatusBlock { status: 0, information: 0 };
    let mut handle: HANDLE = std::ptr::null_mut();
    let result = unsafe {
        NtCreateFile(
            &mut handle,
            access,
            &mut attributes,
            &mut status,
            std::ptr::null_mut(),
            0,
            share,
            FILE_OPEN,
            FILE_OPEN_REPARSE_POINT | FILE_SYNCHRONOUS_IO_NONALERT,
            std::ptr::null_mut(),
            0,
        )
    };
    if result != STATUS_SUCCESS || handle.is_null() || handle == INVALID_HANDLE_VALUE {
        eprintln!(
            "onepix-native-api NtCreateFileReopen ntstatus=0x{:08x} access=0x{:08x} share=0x{:08x}",
            result as u32, access, share,
        );
        return Err(NativeError::Io);
    }
    let opened = unsafe { File::from_raw_handle(handle) };
    if status.information != FILE_OPENED {
        return Err(NativeError::Io);
    }
    if identity(file)? != identity(&opened)? {
        return Err(NativeError::IdentityChanged);
    }
    verify_not_reparse(&opened)?;
    Ok(opened)
}
pub fn pin_directory(file:&File)->Result<File,NativeError>{
    reopen(file,FILE_LIST_DIRECTORY|FILE_READ_ATTRIBUTES|SYNCHRONIZE,FILE_SHARE_READ|FILE_SHARE_WRITE)
}

#[cfg(test)]
mod windows_same_object_reopen_tests {
    use super::*;
    use std::os::windows::ffi::OsStrExt;
    use std::sync::atomic::{AtomicU64, Ordering};

    struct Fixture {
        original_path: std::path::PathBuf,
        moved_path: std::path::PathBuf,
    }

    impl Fixture {
        fn new() -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let path = std::env::temp_dir().join(format!(
                "onepix-same-object-reopen-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed),
            ));
            std::fs::create_dir(&path).unwrap();
            let original_path = std::fs::canonicalize(path).unwrap();
            let moved_path = original_path.with_extension("moved");
            Self { original_path, moved_path }
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.original_path);
            let _ = std::fs::remove_dir_all(&self.moved_path);
        }
    }

    fn admit_directory(path: &Path) -> File {
        let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
        let handle = unsafe {
            CreateFileW(
                wide.as_ptr(),
                FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES | SYNCHRONIZE,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                std::ptr::null(),
                OPEN_EXISTING,
                FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
                std::ptr::null_mut(),
            )
        };
        assert_ne!(handle, INVALID_HANDLE_VALUE, "directory admission: {:?}", std::io::Error::last_os_error());
        let directory = unsafe { File::from_raw_handle(handle) };
        verify_directory(&directory).unwrap();
        require_ntfs(&directory).unwrap();
        directory
    }

    #[test]
    fn drive_root_and_private_directory_pins_keep_identity_and_deny_rename() {
        let fixture = Fixture::new();
        let letter = match fixture.original_path.components().next().unwrap() {
            Component::Prefix(prefix) => match prefix.kind() {
                Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) => letter,
                _ => panic!("fixed local NTFS drive is required"),
            },
            _ => panic!("absolute local directory is required"),
        };
        let drive = admit_directory(Path::new(&format!("{}:\\", letter as char)));
        let drive_pin = pin_directory(&drive).expect("same-object drive-root pin must work");
        assert_eq!(identity(&drive).unwrap(), identity(&drive_pin).unwrap());

        std::fs::write(fixture.original_path.join("original.txt"), b"original").unwrap();
        let original = admit_directory(&fixture.original_path);
        let original_identity = identity(&original).unwrap();
        let pin = pin_directory(&original).expect("same-object private-directory pin must work");
        assert_eq!(identity(&pin).unwrap(), original_identity);
        assert!(std::fs::rename(&fixture.original_path, &fixture.moved_path).is_err());
        drop(pin);

        std::fs::rename(&fixture.original_path, &fixture.moved_path).unwrap();
        std::fs::create_dir(&fixture.original_path).unwrap();
        std::fs::write(fixture.original_path.join("replacement.txt"), b"replacement").unwrap();
        let replacement = admit_directory(&fixture.original_path);
        assert_ne!(identity(&replacement).unwrap(), original_identity);
        let original_pin = pin_directory(&original).expect("pin must retain the renamed admitted directory");
        assert_eq!(identity(&original_pin).unwrap(), original_identity);
        assert_eq!(std::fs::read(fixture.moved_path.join("original.txt")).unwrap(), b"original");
        assert_eq!(std::fs::read(fixture.original_path.join("replacement.txt")).unwrap(), b"replacement");
    }

    #[test]
    fn directory_sync_reopens_the_original_after_rename_and_path_replacement() {
        let fixture = Fixture::new();
        std::fs::write(fixture.original_path.join("original.txt"), b"original").unwrap();
        let original = admit_directory(&fixture.original_path);
        let original_identity = identity(&original).unwrap();
        std::fs::rename(&fixture.original_path, &fixture.moved_path).unwrap();
        std::fs::create_dir(&fixture.original_path).unwrap();
        std::fs::write(fixture.original_path.join("replacement.txt"), b"replacement").unwrap();

        sync_dir(&original).expect("flush must reopen the original directory without resolving its old path");

        assert_eq!(identity(&original).unwrap(), original_identity);
        assert_ne!(identity(&admit_directory(&fixture.original_path)).unwrap(), original_identity);
        assert_eq!(std::fs::read(fixture.moved_path.join("original.txt")).unwrap(), b"original");
        assert_eq!(std::fs::read(fixture.original_path.join("replacement.txt")).unwrap(), b"replacement");
    }

    #[test]
    fn ordinary_entry_type_probes_allow_only_the_verified_opposite_kind() {
        let fixture = Fixture::new();
        std::fs::write(fixture.original_path.join("original.txt"), b"original").unwrap();
        std::fs::create_dir(fixture.original_path.join("directory")).unwrap();
        let parent = admit_directory(&fixture.original_path);
        let file_name = std::ffi::CString::new("original.txt").unwrap();
        let directory_name = std::ffi::CString::new("directory").unwrap();

        assert_eq!(open_dir_at(&parent, &file_name).unwrap_err(), NativeError::InvalidEntry);
        let original = open_regular_at(&parent, &file_name).expect("ordinary opposite-kind probe must verify");
        assert_eq!(open_regular_at(&parent, &directory_name).unwrap_err(), NativeError::InvalidEntry);
        open_dir_at(&parent, &directory_name).expect("ordinary directory must still verify");
        drop(original);

        std::fs::hard_link(fixture.original_path.join("original.txt"), fixture.original_path.join("hard.txt")).unwrap();
        assert_eq!(open_dir_at(&parent, &file_name).unwrap_err(), NativeError::InvalidEntry);
        assert_eq!(open_regular_at(&parent, &file_name).unwrap_err(), NativeError::InvalidEntry);
    }

    fn assert_handle_relative_renames(file_destination: &str, directory_destination: &str) {
        let fixture = Fixture::new();
        let parent = admit_directory(&fixture.original_path);
        std::fs::create_dir(fixture.original_path.join("target")).unwrap();
        let target = open_dir_at(&parent, &std::ffi::CString::new("target").unwrap()).unwrap();
        for (source_name, destination_name, directory) in [("file", file_destination, false), ("directory", directory_destination, true)] {
            let source_path = fixture.original_path.join(source_name);
            let destination_path = fixture.original_path.join("target").join(destination_name);
            if directory { std::fs::create_dir(&source_path).unwrap(); }
            else { std::fs::write(&source_path, b"original").unwrap(); }
            let source_name = std::ffi::CString::new(source_name).unwrap();
            let destination_name = std::ffi::CString::new(destination_name).unwrap();
            let source = open_mutation_at(&parent, &source_name, directory).unwrap();
            let expected = identity(&source).unwrap();
            rename_open_no_replace(&source, &parent, &source_name, &target, &destination_name)
                .expect("admitted relative rename must succeed without a pathname fallback");
            revalidate_at(&target, &destination_name, expected, directory).unwrap();
            drop(source);

            if directory { std::fs::create_dir(&source_path).unwrap(); }
            else { std::fs::write(&source_path, b"second").unwrap(); }
            let second = open_mutation_at(&parent, &source_name, directory).unwrap();
            assert_eq!(rename_open_no_replace(&second, &parent, &source_name, &target, &destination_name), Err(NativeError::Exists));
            revalidate_at(&target, &destination_name, expected, directory).unwrap();
            if !directory {
                assert_eq!(std::fs::read(&destination_path).unwrap(), b"original");
                assert_eq!(std::fs::read(&source_path).unwrap(), b"second");
            }
        }
    }

    #[test]
    fn handle_relative_short_names_keep_identity_and_refuse_collision() {
        assert_handle_relative_renames("文", "d");
    }

    #[test]
    fn handle_relative_publication_length_names_keep_identity_and_refuse_collision() {
        assert_handle_relative_renames("原文-media-original.bin", "task-original");
    }
}

pub fn open_mutation_at(parent:&File,name:&CStr,directory:bool)->Result<File,NativeError>{
    let (held,_)=nt_open_shared(parent,name,FILE_OPEN,if directory{FILE_DIRECTORY_FILE}else{FILE_NON_DIRECTORY_FILE},!directory,true,if directory{FILE_SHARE_READ|FILE_SHARE_WRITE}else{FILE_SHARE_READ})?;
    if directory{verify_directory(&held)?}else{verify_regular(&held)?}Ok(held)
}
pub fn rename_open_no_replace(source:&File,parent:&File,name:&CStr,target:&File,target_name:&CStr)->Result<(),NativeError>{
    revalidate_at(parent,name,identity(source)?,source.metadata().map_err(|_|NativeError::Io)?.is_dir())?;
    validate_component(target_name.to_str().map_err(|_|NativeError::InvalidEntry)?)?;
    let name=target_name.to_str().map_err(|_|NativeError::InvalidEntry)?.encode_utf16().collect::<Vec<_>>();
    let header=std::mem::offset_of!(FILE_RENAME_INFO,FileName);let bytes=header+name.len()*2;
    let mut storage=vec![0_usize;bytes.div_ceil(size_of::<usize>())];let info=storage.as_mut_ptr().cast::<FILE_RENAME_INFO>();
    unsafe{(*info).Anonymous.ReplaceIfExists=false;(*info).RootDirectory=target.as_raw_handle() as HANDLE;(*info).FileNameLength=(name.len()*2) as u32;std::ptr::copy_nonoverlapping(name.as_ptr(),(info as *mut u8).add(header).cast::<u16>(),name.len());}
    if unsafe{SetFileInformationByHandle(source.as_raw_handle() as HANDLE,FileRenameInfo,storage.as_ptr().cast(),bytes as u32)}!=0{Ok(())}else{Err(rename_last_error(false,NativeError::Io))}
}
pub fn workspace_entries(directory:&File,limit:usize)->Result<Vec<String>,NativeError>{enumerate_names(directory,limit)}
pub fn entry_absent(parent:&File,name:&CStr)->Result<(),NativeError>{if record_entry_exists(parent,name)?{Err(NativeError::Exists)}else{Ok(())}}
fn validate_component(name:&str)->Result<(),NativeError>{
    let stem=name.split('.').next().unwrap_or("").to_ascii_uppercase();
    if name.is_empty()||name.encode_utf16().count()>255||name.contains(['/', '\\', ':', '\0', '<', '>', '"', '|', '?', '*'])||name.chars().any(char::is_control)||name.ends_with([' ','.'])||matches!(stem.as_str(),"CON"|"PRN"|"AUX"|"NUL"|"CLOCK$"|"CONIN$"|"CONOUT$")||["COM¹","COM²","COM³","LPT¹","LPT²","LPT³"].contains(&stem.as_str())||(stem.len()==4&&(stem.starts_with("COM")||stem.starts_with("LPT"))&&stem.as_bytes()[3].is_ascii_digit()) {return Err(NativeError::InvalidEntry)}
    Ok(())
}
fn require_ntfs(file:&File)->Result<(),NativeError>{
    let mut name=[0_u16;32];
    if unsafe{GetVolumeInformationByHandleW(file.as_raw_handle() as HANDLE,std::ptr::null_mut(),0,std::ptr::null_mut(),std::ptr::null_mut(),std::ptr::null_mut(),name.as_mut_ptr(),name.len() as u32)}==0{return Err(NativeError::Io)}
    if String::from_utf16_lossy(&name[..name.iter().position(|v|*v==0).unwrap_or(name.len())])!="NTFS"{return Err(NativeError::Unsupported)}Ok(())
}

pub fn rename_open_replace(slot:&File,staging:&File,slot_name:&CStr,task_name:&CStr)->Result<(),NativeError>{
    revalidate_at(staging,slot_name,identity(slot)?,false)?;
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
        (*info).Anonymous.ReplaceIfExists = true;
        (*info).RootDirectory = staging.as_raw_handle() as HANDLE;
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
        Err(rename_last_error(true, NativeError::Unsupported))
    }
}


pub fn sync_file(file:&File)->Result<(),NativeError>{
 if file.sync_all().is_ok(){return Ok(())}
 let writable=reopen(file,FILE_READ_DATA|FILE_WRITE_DATA|FILE_READ_ATTRIBUTES|SYNCHRONIZE,FILE_SHARE_READ|FILE_SHARE_WRITE|FILE_SHARE_DELETE)?;
 verify_regular(&writable)?;
 writable.sync_all().map_err(|_|NativeError::Io)
}

pub fn unlink_open_record(file:&File,parent:&File,name:&CStr,directory:bool)->Result<(),NativeError>{
 use windows_sys::Win32::Storage::FileSystem::{FILE_DISPOSITION_INFO,FileDispositionInfo};
 revalidate_at(parent,name,identity(file)?,directory)?;
 let disposition=FILE_DISPOSITION_INFO{DeleteFile:true};
 if unsafe{SetFileInformationByHandle(file.as_raw_handle() as HANDLE,FileDispositionInfo,&disposition as *const _ as *const _,size_of::<FILE_DISPOSITION_INFO>() as u32)}!=0{Ok(())}else{Err(NativeError::Io)}
}
