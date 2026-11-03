use base64::{engine::general_purpose::STANDARD, Engine};
use onepix_fs_guard::{
    platform,
    record::{Frame, Session},
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
static NEXT: AtomicU64 = AtomicU64::new(0);
struct Fixture {
    root: PathBuf,
    directory: PathBuf,
}
impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "onepix-record-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir(&root).unwrap();
        let root = std::fs::canonicalize(root).unwrap();
        let directory = root.join("creation-journals-v1");
        std::fs::create_dir(&directory).unwrap();
        Self { root, directory }
    }
    fn session(&self) -> Session {
        Session::new(&self.directory, platform::open_root(&self.directory).unwrap())
    }
    fn acquire(&self, session: &mut Session) -> Result<Option<Value>, &'static str> {
        session.handle(frame(json!({ "type":"acquire", "schema_version":2,
            "namespace":"creation-journals-v1" })))
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        // Keep fixture bytes under the owned TMPDIR for review.
    }
}
fn frame(value: Value) -> Frame {
    serde_json::from_value(value).unwrap()
}
fn name() -> String {
    format!("r{}.json", "a".repeat(58))
}
fn prepare(session: &mut Session, create_only: bool) -> Value {
    let record = b"{\"id\":\"preserved\"}";
    let bytes = format!(
        "{{\"digest\":\"{:x}\",\"record\":{{\"id\":\"preserved\"}},\"schema_version\":1}}\n",
        Sha256::digest(record)
    );
    session.handle(frame(json!({ "type":"prepare", "schema_version":2, "name":name(),
        "data_base64":STANDARD.encode(bytes.as_bytes()), "sha256":format!("{:x}", Sha256::digest(bytes.as_bytes())),
        "create_only":create_only }))).unwrap().unwrap()
}
#[test]
fn record_lock_is_exclusive_stable_and_commits_only_while_held() {
    let fixture = Fixture::new();
    let mut first = fixture.session();
    fixture.acquire(&mut first).unwrap();
    let lock_before = platform::identity(
        &platform::open_regular_at(
            &platform::open_root(&fixture.directory).unwrap(),
            &std::ffi::CString::new("record-namespace.lock").unwrap(),
        )
        .unwrap(),
    )
    .unwrap();
    let mut second = fixture.session();
    assert_eq!(fixture.acquire(&mut second).unwrap_err(), "record_busy");
    let identity = prepare(&mut first, true)["identity"].clone();
    let committed = first
        .handle(frame(json!({"schema_version":2,"type":"commit"})))
        .unwrap()
        .unwrap();
    assert_eq!(committed["identity"], identity);
    first
        .handle(frame(json!({"schema_version":2,"type":"release"})))
        .unwrap();
    assert!(first
        .handle(frame(json!({"schema_version":2,"type":"commit"})))
        .is_err());
    fixture.acquire(&mut second).unwrap();
    let lock_after = platform::identity(
        &platform::open_regular_at(
            &platform::open_root(&fixture.directory).unwrap(),
            &std::ffi::CString::new("record-namespace.lock").unwrap(),
        )
        .unwrap(),
    )
    .unwrap();
    assert_eq!(lock_before, lock_after);
}
#[test]
fn prepared_create_never_overwrites_a_racing_record() {
    let fixture = Fixture::new();
    let mut session = fixture.session();
    fixture.acquire(&mut session).unwrap();
    prepare(&mut session, true);
    std::fs::write(fixture.directory.join(name()), b"foreign").unwrap();
    assert_eq!(
        session
            .handle(frame(json!({"schema_version":2,"type":"commit"})))
            .unwrap_err(),
        "record_identity_changed"
    );
    assert_eq!(
        std::fs::read(fixture.directory.join(name())).unwrap(),
        b"foreign"
    );
}
#[test]
fn namespace_replacement_prevents_commit_and_preserves_both_directories() {
    let fixture = Fixture::new();
    let mut session = fixture.session();
    fixture.acquire(&mut session).unwrap();
    prepare(&mut session, true);
    if cfg!(windows) {
        assert!(std::fs::rename(&fixture.directory, fixture.root.join("retained")).is_err(), "original NTFS namespace pin must refuse replacement");
        session.handle(frame(json!({"schema_version":2,"type":"commit"}))).unwrap();
        assert!(fixture.directory.join(name()).exists());
        assert!(!fixture.root.join("retained").exists());
        return;
    }
    std::fs::rename(&fixture.directory, fixture.root.join("retained")).unwrap();
    std::fs::create_dir(&fixture.directory).unwrap();
    assert_eq!(
        session
            .handle(frame(json!({"schema_version":2,"type":"commit"})))
            .unwrap_err(),
        "record_identity_changed"
    );
    assert!(!fixture.directory.join(name()).exists());
    assert!(fixture.root.join("retained/record-namespace.lock").exists());
}
#[test]
fn exact_owned_delete_does_not_delete_a_replacement() {
    let fixture = Fixture::new();
    let mut session = fixture.session();
    fixture.acquire(&mut session).unwrap();
    let prepared = prepare(&mut session, true);
    session
        .handle(frame(json!({"schema_version":2,"type":"commit"})))
        .unwrap();
    std::fs::rename(
        fixture.directory.join(name()),
        fixture.directory.join("preserved-original"),
    )
    .unwrap();
    std::fs::write(fixture.directory.join(name()), b"replacement").unwrap();
    let result = session.handle(frame(json!({"schema_version":2,"type":"delete", "nonce":"1234567890abcdef1234567890abcdef", "name":name(),
        "expected_identity":prepared["identity"], "expected_sha256":null }))).unwrap().unwrap();
    assert_eq!(result["changed"], false);
    assert_eq!(
        std::fs::read(fixture.directory.join(name())).unwrap(),
        b"replacement"
    );
}
#[cfg(unix)]
#[test]
fn linked_lock_and_record_are_rejected() {
    let fixture = Fixture::new();
    let target = fixture.root.join("foreign");
    std::fs::write(&target, b"foreign").unwrap();
    std::os::unix::fs::symlink(&target, fixture.directory.join("record-namespace.lock")).unwrap();
    assert!(fixture
        .acquire(&mut fixture.session())
        .is_err());
    std::fs::remove_file(fixture.directory.join("record-namespace.lock")).unwrap();
    let mut session = fixture.session();
    fixture.acquire(&mut session).unwrap();
    std::fs::hard_link(&target, fixture.directory.join(name())).unwrap();
    assert!(session.handle(frame(json!({"schema_version":2,"type":"delete", "nonce":"1234567890abcdef1234567890abcdef", "name":name(), "expected_identity":null, "expected_sha256":null }))).is_err());
    assert_eq!(std::fs::read(target).unwrap(), b"foreign");
}
#[test]
fn owned_delete_isolates_then_removes_only_the_verified_record() {
    let fixture = Fixture::new();
    let mut session = fixture.session();
    fixture.acquire(&mut session).unwrap();
    let prepared = prepare(&mut session, true);
    session
        .handle(frame(json!({"schema_version":2,"type":"commit"})))
        .unwrap();
    let bytes = std::fs::read(fixture.directory.join(name())).unwrap();
    let result = session.handle(frame(json!({"schema_version":2,"type":"delete", "nonce":"abcdef1234567890abcdef1234567890", "name":name(),
        "expected_identity":prepared["identity"], "expected_sha256":format!("{:x}", Sha256::digest(&bytes)) }))).unwrap().unwrap();
    assert_eq!(result["changed"], true);
    assert!(!fixture.directory.join(name()).exists());
    assert_eq!(std::fs::read_dir(&fixture.directory).unwrap().count(), 1);
}
#[test]
fn recovery_quarantines_interrupted_private_directory_without_destroying_bytes() {
    let fixture = Fixture::new();
    let mut session = fixture.session();
    fixture.acquire(&mut session).unwrap();
    let private = ".record-delete-abcdef1234567890abcdef1234567890.tmp";
    std::fs::create_dir(fixture.directory.join(private)).unwrap();
    std::fs::write(
        fixture.directory.join(private).join("record.json"),
        b"preserved",
    )
    .unwrap();
    assert_eq!(
        session
            .handle(frame(
                json!({"schema_version":2,"type":"quarantine", "name":private})
            ))
            .unwrap()
            .unwrap()["changed"],
        true
    );
    let bad = std::fs::read_dir(&fixture.directory)
        .unwrap()
        .flatten()
        .find(|entry| entry.file_name().to_string_lossy().ends_with(".bad"))
        .unwrap();
    assert_eq!(
        std::fs::read(bad.path().join("record.json")).unwrap(),
        b"preserved"
    );
}

#[cfg(unix)]
#[test]
fn quarantine_preserves_unknown_temporary_entries_and_links_but_not_lock_or_bad() {
    let fixture = Fixture::new();
    let mut session = fixture.session();
    fixture.acquire(&mut session).unwrap();
    std::fs::write(fixture.directory.join("interrupted.tmp"), b"partial").unwrap();
    let outside = fixture.root.join("outside");
    std::fs::write(&outside, b"untouched").unwrap();
    std::os::unix::fs::symlink(&outside, fixture.directory.join("unexpected-link")).unwrap();
    for name in ["interrupted.tmp", "unexpected-link"] {
        assert_eq!(
            session
                .handle(frame(
                    json!({"schema_version":2,"type":"quarantine","name":name})
                ))
                .unwrap()
                .unwrap()["changed"],
            true
        );
    }
    for name in [
        "record-namespace.lock",
        "retained.bad",
        "../outside",
        ".",
        "..",
    ] {
        assert_eq!(
            session
                .handle(frame(
                    json!({"schema_version":2,"type":"quarantine","name":name})
                ))
                .unwrap_err(),
            "record_protocol_invalid"
        );
    }
    assert_eq!(std::fs::read(&outside).unwrap(), b"untouched");
    let entries: Vec<_> = std::fs::read_dir(&fixture.directory)
        .unwrap()
        .flatten()
        .collect();
    assert_eq!(entries.len(), 3);
    let temporary = entries
        .iter()
        .find(|entry| {
            entry
                .file_name()
                .to_string_lossy()
                .starts_with("interrupted.tmp.")
        })
        .unwrap();
    assert_eq!(std::fs::read(temporary.path()).unwrap(), b"partial");
    let link = entries
        .iter()
        .find(|entry| {
            entry
                .file_name()
                .to_string_lossy()
                .starts_with("unexpected-link.")
        })
        .unwrap();
    assert!(std::fs::symlink_metadata(link.path()).unwrap().is_symlink());
}

#[test]
fn planning_attachment_namespace_accepts_exact_owner_and_refuses_foreign_or_mismatched_namespaces() {
    let root = std::env::temp_dir().join(format!("onepix-planning-attachment-native-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
    std::fs::create_dir(&root).unwrap();
    let root = std::fs::canonicalize(root).unwrap();
    eprintln!("planning attachment retained scratch={}", root.display());
    let directory = root.join("planning-attachments-v1");
    std::fs::create_dir(&directory).unwrap();
    let acquire = |namespace: &str| frame(json!({"schema_version":2,"type":"acquire","namespace":namespace}));
    let mut original = Session::new(&directory, platform::open_root(&directory).unwrap());
    assert_eq!(original.handle(acquire("planning-attachments-v1")).unwrap().unwrap()["type"], "acquired");
    let mut racing = Session::new(&directory, platform::open_root(&directory).unwrap());
    assert_eq!(racing.handle(acquire("planning-attachments-v1")).unwrap_err(), "record_busy");
    let mut mismatched = Session::new(&directory, platform::open_root(&directory).unwrap());
    assert_eq!(mismatched.handle(acquire("agent-sessions")).unwrap_err(), "record_authority_invalid");
    let mut foreign = Session::new(&directory, platform::open_root(&directory).unwrap());
    assert_eq!(foreign.handle(acquire("planning-attachments-arbitrary")).unwrap_err(), "record_authority_invalid");
    original.handle(frame(json!({"schema_version":2,"type":"release"}))).unwrap();
    drop(original); drop(racing); drop(mismatched); drop(foreign);
    // A failed assertion retains this exact scratch; successful originals are settled before cleanup.
    // Preserve original fixture bytes.
}

#[test]
fn quality_report_namespace_keeps_exact_directory_authority_and_serial_lease() {
    let root = std::env::temp_dir().join(format!("onepix-quality-native-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
    std::fs::create_dir(&root).unwrap();
    let root = std::fs::canonicalize(root).unwrap();
    eprintln!("quality retained scratch={}", root.display());
    let directory = root.join("creation-quality-reports-v2");
    std::fs::create_dir(&directory).unwrap();
    let acquire = |namespace: &str| frame(json!({"schema_version":2,"type":"acquire","namespace":namespace}));
    let mut original = Session::new(&directory, platform::open_root(&directory).unwrap());
    assert_eq!(original.handle(acquire("creation-quality-reports-v2")).unwrap().unwrap()["type"], "acquired");
    let mut racing = Session::new(&directory, platform::open_root(&directory).unwrap());
    assert_eq!(racing.handle(acquire("creation-quality-reports-v2")).unwrap_err(), "record_busy");
    let mut mismatched = Session::new(&directory, platform::open_root(&directory).unwrap());
    assert_eq!(mismatched.handle(acquire("creation-sessions-v1")).unwrap_err(), "record_authority_invalid");
    let mut foreign = Session::new(&directory, platform::open_root(&directory).unwrap());
    assert_eq!(foreign.handle(acquire("creation-quality-arbitrary")).unwrap_err(), "record_authority_invalid");
    original.handle(frame(json!({"schema_version":2,"type":"release"}))).unwrap();
}

#[test]
fn record_acquire_rejects_numeric_path_observation_as_authority() {
    assert!(serde_json::from_value::<Frame>(json!({"type":"acquire","schema_version":1,
        "namespace":"creation-journals-v1","directory_dev":"1","directory_ino":"2"})).is_err());
}

#[test]
fn record_acquire_compares_original_handle_even_when_path_now_names_another_directory() {
    let fixture = Fixture::new();
    let original = platform::open_root(&fixture.directory).unwrap();
    std::fs::rename(&fixture.directory, fixture.root.join("original")).unwrap();
    std::fs::create_dir(&fixture.directory).unwrap();
    let mut session = Session::new(&fixture.directory, original);
    assert_eq!(fixture.acquire(&mut session).unwrap_err(), "record_identity_changed");
    assert!(!fixture.directory.join("record-namespace.lock").exists());
}

#[cfg(windows)]
#[test]
fn retained_root_pins_refuse_rename_and_allow_original_record_commit() {
    let fixture = Fixture::new();
    let (original, pins) = platform::retained_root(&fixture.directory).unwrap();
    assert!(!pins.is_empty());
    let original_identity = platform::identity(&original).unwrap();
    let renamed = fixture.root.join("original");
    assert!(std::fs::rename(&fixture.directory, &renamed).is_err());
    assert!(!renamed.exists());
    assert_eq!(
        platform::identity(&platform::open_root(&fixture.directory).unwrap()).unwrap(),
        original_identity
    );
    let mut session = Session::new(&fixture.directory, original);
    assert_eq!(fixture.acquire(&mut session).unwrap().unwrap()["type"], "acquired");
    let prepared = prepare(&mut session, true);
    let committed = session
        .handle(frame(json!({"schema_version":2,"type":"commit"})))
        .unwrap()
        .unwrap();
    assert_eq!(committed["identity"], prepared["identity"]);
    let observed = session
        .handle(frame(json!({"schema_version":2,"type":"read","name":name()})))
        .unwrap()
        .unwrap();
    assert_eq!(observed["identity"], prepared["identity"]);
    assert_eq!(
        serde_json::from_slice::<Value>(&std::fs::read(fixture.directory.join(name())).unwrap()).unwrap()["record"],
        json!({"id":"preserved"})
    );
    // Keep every explicit pin alive through the whole original session.
    drop(session);
    drop(pins);
}

#[test]
fn fixed_publication_journal_only_accepts_original_task_and_create_only_names() {
    let fixture = Fixture::new();
    let directory = fixture.root.join("task_original");
    std::fs::create_dir(&directory).unwrap();
    let acquire = |task: &str| frame(json!({"type":"acquire","schema_version":2,
        "namespace":"project-output-intents-v2","task_id":task}));
    let mut wrong = Session::new(&directory,platform::open_root(&directory).unwrap());
    assert!(wrong.handle(acquire("other_task")).is_err());
    let mut session = Session::new(&directory,platform::open_root(&directory).unwrap());
    session.handle(acquire("task_original")).unwrap();
    let bytes=br#"{"schema_version":1,"task_id":"task_original","state":"prepared"}"#;
    let prepare=|name:&str,create_only:bool| frame(json!({"type":"prepare","schema_version":2,"name":name,
      "data_base64":STANDARD.encode(bytes),"sha256":format!("{:x}",Sha256::digest(bytes)),"create_only":create_only}));
    assert!(session.handle(prepare("arbitrary.json",true)).is_err());
    assert!(session.handle(prepare("project-output-intent.prepared.json",false)).is_err());
    session.handle(prepare("project-output-intent.prepared.json",true)).unwrap();
    session.handle(frame(json!({"type":"commit","schema_version":2}))).unwrap();
    assert_eq!(std::fs::read(directory.join("project-output-intent.prepared.json")).unwrap(),bytes);
    assert!(session.handle(frame(json!({"type":"quarantine","schema_version":2,"name":"project-output-intent.prepared.json"}))).is_err());
}
#[test]
fn record_observation_returns_native_identity_and_exact_original_envelope_bytes(){
 let fixture=Fixture::new();let mut session=fixture.session();fixture.acquire(&mut session).unwrap();prepare(&mut session,true);session.handle(frame(json!({"schema_version":2,"type":"commit"}))).unwrap();
 let bytes=std::fs::read(fixture.directory.join(name())).unwrap();
 let observed=session.handle(frame(json!({"schema_version":2,"type":"read","name":name()}))).unwrap().unwrap();
 assert_eq!(observed["sha256"],format!("{:x}",Sha256::digest(&bytes)));assert_eq!(observed["data_base64"],STANDARD.encode(bytes));assert!(observed["identity"].as_str().unwrap().starts_with("nfi1:"));
 assert!(session.handle(frame(json!({"schema_version":2,"type":"read","name":"../outside"}))).is_err());
}

#[test]
fn initial_global_registration_exclusively_owns_fixed_child_before_binding(){
 let f=Fixture::new();let child=f.root.join("workspace-root-registrations-v2");
 let mut s=Session::with_root(&f.root,&f.root,platform::open_root(&f.root).unwrap());
 let acquired=s.handle(frame(json!({"schema_version":2,"type":"acquire","namespace":"workspace-root-registrations-v2-initial"}))).unwrap().unwrap();
 assert_eq!(acquired["type"],"acquired");assert!(child.join("record-namespace.lock").exists());drop(s);
 let mut restart=Session::with_root(&f.root,&f.root,platform::open_root(&f.root).unwrap());
 assert!(restart.handle(frame(json!({"schema_version":2,"type":"acquire","namespace":"workspace-root-registrations-v2-initial"}))).is_err());
 for residue in ["empty","lock","tmp"]{
  let f=Fixture::new();let child=f.root.join("workspace-root-registrations-v2");std::fs::create_dir(&child).unwrap();
  if residue!="empty"{std::fs::write(child.join(if residue=="lock"{"record-namespace.lock"}else{"partial.tmp"}),b"original").unwrap();}
  let mut s=Session::with_root(&f.root,&f.root,platform::open_root(&f.root).unwrap());
  assert!(s.handle(frame(json!({"schema_version":2,"type":"acquire","namespace":"workspace-root-registrations-v2-initial"}))).is_err());
 }
}

#[test]
fn initial_registration_handle_can_commit_binding_while_parent_and_child_remain_pinned(){
 let fixture=Fixture::new();let parent=platform::open_root(&fixture.root).unwrap();let identity=platform::opaque(platform::identity(&parent).unwrap());
 let mut session=Session::with_root(&fixture.root,&fixture.root,parent);
 session.handle(frame(json!({"schema_version":2,"type":"acquire","namespace":"workspace-root-registrations-v2-initial"}))).unwrap();
 let child=fixture.root.join("workspace-root-registrations-v2");
 if cfg!(windows){assert!(std::fs::rename(&child,fixture.root.join("foreign-child")).is_err());assert!(std::fs::rename(&fixture.root,fixture.root.with_extension("foreign-parent")).is_err());}
 let record=json!({"schema_version":2,"id":"global","root_path":fixture.root.to_str().unwrap(),"root_identity":identity});
 let bytes=serde_json::to_vec(&json!({"schema_version":1,"record":record,"digest":format!("{:x}",Sha256::digest(serde_json::to_vec(&record).unwrap()))})).unwrap();
 let name=format!("r{}.json",&format!("{:x}",Sha256::digest(b"global"))[..58]);
 session.handle(frame(json!({"schema_version":2,"type":"prepare","name":name,"data_base64":STANDARD.encode(&bytes),"sha256":format!("{:x}",Sha256::digest(&bytes)),"create_only":true}))).unwrap();
 session.handle(frame(json!({"schema_version":2,"type":"commit"}))).unwrap();
 assert_eq!(std::fs::read(child.join(name)).unwrap(),bytes);
}

#[test]
fn competing_first_record_acquisitions_use_one_stable_lock() {
    use std::sync::{Arc, Barrier};
    for iteration in 0..128 {
        let fixture = Fixture::new();
        let barrier = Arc::new(Barrier::new(2));
        let writers = (0..2).map(|_| {
            let directory = fixture.directory.clone();
            let barrier = Arc::clone(&barrier);
            std::thread::spawn(move || {
                let mut session = Session::new(&directory, platform::open_root(&directory).unwrap());
                barrier.wait();
                let result = session.handle(frame(json!({ "type":"acquire", "schema_version":2,
                    "namespace":"creation-journals-v1" })));
                if result.is_ok() { std::thread::sleep(std::time::Duration::from_micros(100)); }
                result
            })
        }).collect::<Vec<_>>();
        for writer in writers {
            let result = writer.join().unwrap();
            assert!(result.is_ok() || result == Err("record_busy"), "first acquisition {iteration}: {result:?}");
        }
        let mut next = fixture.session();
        fixture.acquire(&mut next).unwrap();
        let lock = platform::open_regular_at(&platform::open_root(&fixture.directory).unwrap(),
            &std::ffi::CString::new("record-namespace.lock").unwrap()).unwrap();
        assert_eq!(std::fs::metadata(fixture.directory.join("record-namespace.lock")).unwrap().len(), 0);
        platform::identity(&lock).unwrap();
    }
}

#[test]
fn creation_file_namespaces_keep_exact_directory_authority() {
    for namespace in ["creation-file-captures-v1", "creation-file-claims-v1", "creation-file-artifacts-v1"] {
        let root = std::env::temp_dir().join(format!("onepix-creation-file-native-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        std::fs::create_dir(&root).unwrap();
        let root = std::fs::canonicalize(root).unwrap();
        let directory = root.join(namespace);
        std::fs::create_dir(&directory).unwrap();
        let mut session = Session::new(&directory, platform::open_root(&directory).unwrap());
        assert_eq!(session.handle(frame(json!({"schema_version":2,"type":"acquire","namespace":namespace}))).unwrap().unwrap()["type"], "acquired");
        session.handle(frame(json!({"schema_version":2,"type":"release"}))).unwrap();
        let mut foreign = Session::new(&directory, platform::open_root(&directory).unwrap());
        assert_eq!(foreign.handle(frame(json!({"schema_version":2,"type":"acquire","namespace":"creation-file-arbitrary"}))).unwrap_err(), "record_authority_invalid");
    }
}
