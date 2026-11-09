use onepix_fs_guard::{platform, source::{Frame, Session}};
use serde_json::json;
use std::fs::File;
use std::sync::atomic::{AtomicU64,Ordering};
static NEXT:AtomicU64=AtomicU64::new(0);
fn fixture()->std::path::PathBuf {
    let path=std::env::temp_dir().join(format!("onepix-source-{}-{}",std::process::id(),NEXT.fetch_add(1,Ordering::Relaxed)));
    std::fs::create_dir(&path).unwrap();std::fs::canonicalize(path).unwrap()
}
fn frame(v:serde_json::Value)->Frame {serde_json::from_value(v).unwrap()}
#[test]
fn native_source_attests_original_handle_and_reads_bounded_original_bytes() {
    let root=fixture();std::fs::write(root.join("你好.txt"),b"original").unwrap();
    let identity=platform::opaque(platform::identity(&platform::open_root(&root).unwrap()).unwrap());
    let mut session=Session::new(&root,File::open(root.join("你好.txt")).unwrap());
    let opened=session.handle(frame(json!({"schema_version":2,"type":"open","root_identity":identity,"path":"你好.txt","max_bytes":8}))).unwrap().unwrap();
    assert!(opened["identity"].as_str().unwrap().starts_with("nfi1:"));
    assert_eq!(opened["byte_count"],8);
    assert_eq!(session.handle(frame(json!({"schema_version":2,"type":"read","offset":0,"length":8}))).unwrap().unwrap()["data_base64"],"b3JpZ2luYWw=");
    assert!(session.handle(frame(json!({"schema_version":2,"type":"read","offset":8,"length":1}))).is_err());
}
#[test]
fn same_byte_replacement_cannot_rebind_original_source() {
    let root=fixture();std::fs::write(root.join("file"),b"same").unwrap();
    let original=File::open(root.join("file")).unwrap();
    std::fs::rename(root.join("file"),root.join("original")).unwrap();std::fs::write(root.join("file"),b"same").unwrap();
    let identity=platform::opaque(platform::identity(&platform::open_root(&root).unwrap()).unwrap());
    let mut session=Session::new(&root,original);
    assert!(session.handle(frame(json!({"schema_version":2,"type":"open","root_identity":identity,"path":"file","max_bytes":4}))).is_err());
}
#[test]
fn root_registration_attests_original_opened_directory_and_no_numeric_identity() {
    let root=fixture();let original=platform::open_root(&root).unwrap();
    let identity=platform::opaque(platform::identity(&original).unwrap());
    let mut session=Session::new(&root,original);
    assert_eq!(session.handle(frame(json!({"schema_version":2,"type":"open","root_identity":null,"path":null,"max_bytes":0}))).unwrap().unwrap()["identity"],identity);
}
#[cfg(target_os = "macos")]
#[test]
fn root_continuity_uses_the_volume_uuid_and_original_directory_without_mount_numbers() {
    let root=fixture();
    let observe=|| {
        let mut session=Session::new(&root,platform::open_root(&root).unwrap());
        session.handle(frame(json!({"schema_version":2,"type":"open","root_identity":null,"path":null,"max_bytes":0}))).unwrap();
        session.handle(frame(json!({"schema_version":2,"type":"continuity"}))).unwrap().unwrap()["digest"].as_str().unwrap().to_owned()
    };
    let first=observe();assert_eq!(first.len(),64);assert_eq!(observe(),first);
    std::fs::write(root.join("media.bin"),b"retained media").unwrap();assert_eq!(observe(),first);
    std::fs::rename(&root,root.with_extension("original")).unwrap();std::fs::create_dir(&root).unwrap();
    assert_ne!(observe(),first);
}
#[test]
fn metadata_admission_keeps_native_file_and_directory_identity_without_read_authority(){
 let root=fixture();std::fs::create_dir(root.join("folder")).unwrap();std::fs::write(root.join("note"),b"bytes").unwrap();
 let identity=platform::opaque(platform::identity(&platform::open_root(&root).unwrap()).unwrap());
 for (path,kind) in [("folder","directory"),("note","file")]{
  let original=if kind=="directory"{platform::open_root(&root.join(path)).unwrap()}else{File::open(root.join(path)).unwrap()};
  let expected=platform::opaque(platform::identity(&original).unwrap());let mut session=Session::new(&root,original);
  let observed=session.handle(frame(json!({"schema_version":2,"type":"open","root_identity":identity,"path":path,"max_bytes":0,"metadata_only":true,"entry_kind":kind}))).unwrap().unwrap();
  assert_eq!(observed["identity"],expected);assert!(observed["sha256"].is_null());
  assert!(session.handle(frame(json!({"schema_version":2,"type":"read","offset":0,"length":1}))).is_err());
 }
}
#[test]
fn directory_metadata_children_remain_bound_to_the_original_directory_session(){
 let root=fixture();std::fs::write(root.join("note.txt"),b"original").unwrap();let original=platform::open_root(&root).unwrap();let identity=platform::opaque(platform::identity(&original).unwrap());let mut session=Session::new(&root,original);
 session.handle(frame(json!({"schema_version":2,"type":"open","root_identity":identity,"path":null,"max_bytes":0,"metadata_only":true,"entry_kind":"directory"}))).unwrap();
 let entry=session.handle(frame(json!({"schema_version":2,"type":"entry","name":"note.txt","entry_kind":"file"}))).unwrap().unwrap();assert_eq!(entry["type"],"entry");assert_eq!(entry["byte_count"],8);
 assert_eq!(entry["identity"],platform::opaque(platform::identity(&File::open(root.join("note.txt")).unwrap()).unwrap()));
 for name in ["../note.txt","folder/note.txt","note.txt:stream"]{assert!(session.handle(frame(json!({"schema_version":2,"type":"entry","name":name,"entry_kind":"file"}))).is_err());}
}
#[test]
fn directory_absence_requires_the_original_directory_binding(){
 let root=fixture();std::fs::create_dir(root.join("outputs")).unwrap();
 let identity=platform::opaque(platform::identity(&platform::open_root(&root).unwrap()).unwrap());
 let mut session=Session::new(&root,platform::open_root(&root.join("outputs")).unwrap());
 session.handle(frame(json!({"schema_version":2,"type":"open","root_identity":identity,"path":"outputs","max_bytes":0,"metadata_only":true,"entry_kind":"directory"}))).unwrap();
 assert_eq!(session.handle(frame(json!({"schema_version":2,"type":"entry","name":"missing","entry_kind":"directory"}))).unwrap_err(),"source_entry_missing");
 std::fs::rename(root.join("outputs"),root.join("original_outputs")).unwrap();std::fs::create_dir(root.join("outputs")).unwrap();
 assert_eq!(session.handle(frame(json!({"schema_version":2,"type":"entry","name":"missing","entry_kind":"directory"}))).unwrap_err(),"source_identity_changed");
}
#[cfg(unix)]
#[test]
fn a_dangling_directory_symlink_is_not_an_absence_proof(){
 let root=fixture();std::os::unix::fs::symlink(root.join("missing"),root.join("link")).unwrap();
 let original=platform::open_root(&root).unwrap();let identity=platform::opaque(platform::identity(&original).unwrap());let mut session=Session::new(&root,original);
 session.handle(frame(json!({"schema_version":2,"type":"open","root_identity":identity,"path":null,"max_bytes":0,"metadata_only":true,"entry_kind":"directory"}))).unwrap();
 assert_eq!(session.handle(frame(json!({"schema_version":2,"type":"entry","name":"link","entry_kind":"directory"}))).unwrap_err(),"source_entry_invalid");
}
