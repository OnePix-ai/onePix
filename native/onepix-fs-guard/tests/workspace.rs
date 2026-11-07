#![cfg(unix)]
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io::{BufRead, BufReader, Write};

use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
fn sha(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
struct Fixture {
    root: PathBuf,
    lease: PathBuf,
}
impl Fixture {
    fn new() -> Self {
        let base = std::env::temp_dir().join(format!(
            "onepix-workspace-{}-{}-{}",
            std::process::id(),
            {
                static NONCE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
                NONCE.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
            },
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir(&base).unwrap();
        let root = base.join("root");
        let lease = base.join("lease");
        std::fs::create_dir(&root).unwrap();
        std::fs::create_dir(&lease).unwrap();
        Self {
            root: std::fs::canonicalize(root).unwrap(),
            lease: std::fs::canonicalize(lease).unwrap(),
        }
    }
    fn session(&self) -> Session {
        let mut child = Command::new(env!("CARGO_BIN_EXE_onepix-fs-guard"))
            .arg("workspace")
            .arg("--lease-root")
            .arg(&self.lease)
            .arg("--project-root")
            .arg(&self.root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let out = BufReader::new(child.stdout.take().unwrap());
        Session { child, out }
    }
    fn request(&self, id: &str, op: &str, path: &str, digest: Option<&str>) -> Value {
        let identity = onepix_fs_guard::platform::opaque(onepix_fs_guard::platform::identity(&onepix_fs_guard::platform::open_root(&self.root).unwrap()).unwrap());
        json!({"schema_version":2,"type":"prepare","lease_id":"project-a","operation_id":sha(id.as_bytes()),"binding_sha256":sha(format!("binding-{id}").as_bytes()),"root_identity":identity,"history_owner":{"session_id":"task_session_original","task_id":"task_original","action_id":id,"command_sha256":sha(id.as_bytes())},"operation":op,"path":path,"expected_sha256":digest})
    }
    fn operations(&self) -> PathBuf {
        let root_identity = onepix_fs_guard::platform::opaque(onepix_fs_guard::platform::identity(
            &onepix_fs_guard::platform::open_root(&self.root).unwrap(),
        ).unwrap());
        self.root.join(".onepix").join(onepix_fs_guard::workspace::operations_namespace(&root_identity))
    }
    fn mutate(&self, r: Value) -> Value {
        let mut s = self.session();
        let prepared = s.send(&r);
        assert_eq!(prepared["type"], "prepared", "{prepared}");
        s.send(&json!({"schema_version":2,"type":"commit","operation_id":r["operation_id"],"binding_sha256":r["binding_sha256"]}))
    }
}
struct Session {
    child: Child,
    out: BufReader<std::process::ChildStdout>,
}
impl Session {
    fn send(&mut self, v: &Value) -> Value {
        writeln!(self.child.stdin.as_mut().unwrap(), "{v}").unwrap();
        let mut line = String::new();
        self.out.read_line(&mut line).unwrap();
        assert!(
            !line.is_empty(),
            "native workspace must return a protocol frame"
        );
        serde_json::from_str(&line).unwrap()
    }
}
impl Drop for Session {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[test]
fn retired_v2_evidence_does_not_block_current_identity_or_adopt_its_effects() {
    let f = Fixture::new();
    std::fs::write(f.root.join("source.txt"), b"user source").unwrap();
    std::fs::write(f.root.join("generated.mp4"), b"\0generated media\xff").unwrap();
    let mut request = f.request("retired-operation", "write", "new.txt", None);
    request["text"] = json!("current output");
    let mut previous = onepix_fs_guard::platform::identity(
        &onepix_fs_guard::platform::open_root(&f.root).unwrap(),
    ).unwrap();
    previous.volume ^= 2;
    previous.mount ^= 2;
    let previous_identity = onepix_fs_guard::platform::opaque(previous);
    assert_ne!(request["root_identity"], previous_identity);
    let retired = f.root.join(".onepix/workspace-operations-v2");
    let old_slot = retired.join(request["operation_id"].as_str().unwrap());
    std::fs::create_dir_all(&old_slot).unwrap();
    std::fs::write(retired.join("owner.json"), serde_json::to_vec(&json!({
        "schema_version": 2, "root_identity": previous_identity,
    })).unwrap()).unwrap();
    let mut old_request = request.clone();
    old_request["root_identity"] = json!(previous_identity);
    std::fs::write(old_slot.join("request.json"), serde_json::to_vec(&old_request).unwrap()).unwrap();
    std::fs::write(old_slot.join("result.json"), serde_json::to_vec(&json!({
        "schema_version": 2, "type": "result", "status": "committed",
        "operation_id": request["operation_id"], "binding_sha256": request["binding_sha256"],
        "sha256": sha(b"retired output"), "byte_count": 14,
    })).unwrap()).unwrap();
    std::fs::write(old_slot.join("effect.json"), b"{\"effect_started\":true}").unwrap();
    std::fs::write(old_slot.join("old"), b"retained prior media").unwrap();
    let retired_before = control_snapshot(&retired);
    let source_before = control_snapshot(&f.root.join("source.txt"));
    let media_before = control_snapshot(&f.root.join("generated.mp4"));

    assert_eq!(f.session().send(&lookup_frame(&request))["status"], "missing");
    assert_eq!(f.mutate(request.clone())["status"], "committed");
    assert_eq!(std::fs::read(f.root.join("new.txt")).unwrap(), b"current output");
    assert_eq!(f.session().send(&lookup_frame(&request))["status"], "exact-effect-proof");
    let mkdir = f.request("current-mkdir", "mkdir", "new-folder", None);
    assert_eq!(f.mutate(mkdir)["status"], "committed");
    assert!(f.root.join("new-folder").is_dir());
    let current = f.root.join(".onepix").join(format!(
        "workspace-operations-v3-{}", sha(request["root_identity"].as_str().unwrap().as_bytes()),
    ));
    let owner: Value = serde_json::from_slice(&std::fs::read(current.join("owner.json")).unwrap()).unwrap();
    assert_eq!(owner, json!({"schema_version": 3, "root_identity": request["root_identity"]}));
    assert_eq!(control_snapshot(&retired), retired_before);
    assert_eq!(control_snapshot(&f.root.join("source.txt")), source_before);
    assert_eq!(control_snapshot(&f.root.join("generated.mp4")), media_before);
}

#[test]
fn current_identity_owner_tampering_still_denies_mutations_lookup_and_history() {
    let f = Fixture::new();
    std::fs::write(f.root.join("a.txt"), b"original").unwrap();
    let (request, receipt) = original_move(&f, "owner-tamper-move", "a.txt", "b.txt");
    let current = f.root.join(".onepix").join(format!(
        "workspace-operations-v3-{}", sha(request["root_identity"].as_str().unwrap().as_bytes()),
    ));
    std::fs::write(current.join("owner.json"), serde_json::to_vec(&json!({
        "schema_version": 3, "root_identity": "foreign root",
    })).unwrap()).unwrap();
    let before = control_snapshot(&f.root);
    let mut write = f.request("owner-tamper-write", "write", "forbidden.txt", None);
    write["text"] = json!("forbidden");
    assert_eq!(f.session().send(&write)["type"], "error");
    assert_eq!(f.session().send(&lookup_frame(&request))["type"], "error");
    assert_eq!(f.session().send(&history_frame(&[(&request, &receipt)], false))["type"], "error");
    assert_eq!(control_snapshot(&f.root), before);
    assert_eq!(std::fs::read(f.root.join("b.txt")).unwrap(), b"original");
    assert!(!f.root.join("forbidden.txt").exists());
}

#[test]
fn workspace_create_overwrite_copy_move_trash_restore_and_replay() {
    let f = Fixture::new();
    let mut r = f.request("create", "write", "a.txt", None);
    r["text"] = json!("old");
    let result = f.mutate(r.clone());
    assert_eq!(result["status"], "committed");
    assert_eq!(std::fs::read(f.root.join("a.txt")).unwrap(), b"old");
    let mut replay = f.session();
    let mut observation=result.clone();observation["status"]=json!("exact-effect-proof");assert_eq!(replay.send(&r), observation);
    drop(replay);
    let mut r = f.request("overwrite", "write", "a.txt", Some(&sha(b"old")));
    r["text"] = json!("new");
    assert_eq!(f.mutate(r.clone())["status"], "committed");
    assert_eq!(
        std::fs::read(f.operations().join(format!(
            "{}/old",
            r["operation_id"].as_str().unwrap()
        )))
        .unwrap(),
        b"old"
    );
    let mut r = f.request("copy", "copy", "a.txt", Some(&sha(b"new")));
    r["destination"] = json!("b.txt");
    assert_eq!(f.mutate(r)["status"], "committed");
    let mut r = f.request("move", "move", "b.txt", Some(&sha(b"new")));
    r["destination"] = json!("c.txt");
    assert_eq!(f.mutate(r)["status"], "committed");
    assert!(!f.root.join("b.txt").exists());
    let r = f.request("trash", "trash", "c.txt", Some(&sha(b"new")));
    assert_eq!(f.mutate(r.clone())["status"], "committed");
    assert!(!f.root.join("c.txt").exists());
    let mut restore = f.request("restore", "restore", "c.txt", Some(&sha(b"new")));
    restore["trash_operation_id"] = r["operation_id"].clone();
    restore["destination"] = json!("restored.txt");
    assert_eq!(f.mutate(restore)["status"], "committed");
    assert_eq!(std::fs::read(f.root.join("restored.txt")).unwrap(), b"new");
}
fn commit(r: &Value) -> Value {
    json!({"schema_version":2,"type":"commit","operation_id":r["operation_id"],"binding_sha256":r["binding_sha256"]})
}
#[test]
fn source_root_and_parent_swaps_after_preparation_preserve_outside_bytes() {
    for variant in ["source", "root", "parent", "destination"] {
        let f = Fixture::new();
        std::fs::create_dir(f.root.join("dir")).unwrap();
        std::fs::create_dir(f.root.join("dest")).unwrap();
        std::fs::write(f.root.join("dir/a"), b"original").unwrap();
        let mut r = f.request(variant, "move", "dir/a", Some(&sha(b"original")));
        r["destination"] = json!("dest/b");
        let mut s = f.session();
        assert_eq!(s.send(&r)["type"], "prepared");
        match variant {
            "source" => {
                std::fs::rename(f.root.join("dir/a"), f.root.join("dir/original")).unwrap();
                std::fs::write(f.root.join("dir/a"), b"outside").unwrap();
            }
            "root" => {
                std::fs::rename(&f.root, f.root.with_file_name("original-root")).unwrap();
                std::fs::create_dir(&f.root).unwrap();
                std::fs::write(f.root.join("outside"), b"outside").unwrap();
            }
            "parent" => {
                std::fs::rename(f.root.join("dir"), f.root.join("original-dir")).unwrap();
                std::fs::create_dir(f.root.join("dir")).unwrap();
                std::fs::write(f.root.join("dir/a"), b"outside").unwrap();
            }
            _ => {
                std::fs::rename(f.root.join("dest"), f.root.join("original-dest")).unwrap();
                std::fs::create_dir(f.root.join("dest")).unwrap();
                std::fs::write(f.root.join("dest/outside"), b"outside").unwrap();
            }
        }
        let out = s.send(&commit(&r));
        assert_ne!(out["status"], "committed", "{variant}: {out}");
        let outside = match variant {
            "source" | "parent" => f.root.join("dir/a"),
            "root" => f.root.join("outside"),
            _ => f.root.join("dest/outside"),
        };
        assert_eq!(std::fs::read(outside).unwrap(), b"outside");
    }
}
#[test]
fn collision_abort_stale_digest_and_changed_input_preserve_sources() {
    let f = Fixture::new();
    std::fs::write(f.root.join("a"), b"source").unwrap();
    let mut r = f.request("collision", "move", "a", Some(&sha(b"source")));
    r["destination"] = json!("b");
    let mut s = f.session();
    assert_eq!(s.send(&r)["type"], "prepared");
    std::fs::write(f.root.join("b"), b"occupied").unwrap();
    assert_ne!(s.send(&commit(&r))["status"], "committed");
    drop(s);
    assert_eq!(std::fs::read(f.root.join("a")).unwrap(), b"source");
    assert_eq!(std::fs::read(f.root.join("b")).unwrap(), b"occupied");
    let r = f.request("abort", "trash", "a", Some(&sha(b"source")));
    let mut s = f.session();
    assert_eq!(s.send(&r)["type"], "prepared");
    drop(s);
    assert_eq!(std::fs::read(f.root.join("a")).unwrap(), b"source");
    let mut s = f.session();
    assert_eq!(s.send(&r)["status"], "retained");
    drop(s);
    let mut changed = r.clone();
    changed["path"] = json!("b");
    let mut s = f.session();
    assert_eq!(s.send(&changed)["status"], "conflict");
    drop(s);
    let r = f.request("stale", "trash", "a", Some(&sha(b"stale")));
    let mut s = f.session();
    assert_ne!(s.send(&r)["type"], "prepared");
    assert_eq!(std::fs::read(f.root.join("a")).unwrap(), b"source");
}
#[test]
fn symlink_and_hardlink_sources_are_denied() {
    for hard in [false, true] {
        let f = Fixture::new();
        let outside = f.root.with_file_name("outside");
        std::fs::write(&outside, b"outside").unwrap();
        if hard {
            std::fs::hard_link(&outside, f.root.join("a")).unwrap();
        } else {
            std::os::unix::fs::symlink(&outside, f.root.join("a")).unwrap();
        }
        let r = f.request("links", "trash", "a", Some(&sha(b"outside")));
        let mut s = f.session();
        assert_ne!(s.send(&r)["type"], "prepared");
        assert_eq!(std::fs::read(outside).unwrap(), b"outside");
    }
}
#[test]
fn lost_response_lookup_only_observes_original_proof() {
    let f = Fixture::new();
    let mut r = f.request("lost", "write", "a", None);
    r["text"] = json!("bytes");
    let mut original = f.session();
    assert_eq!(original.send(&r)["type"], "prepared");
    writeln!(original.child.stdin.as_mut().unwrap(), "{}", commit(&r)).unwrap();
    assert!(original.child.wait().unwrap().success());
    // Deliberately never consume the committed response from the original pipe.
    let result: Value = serde_json::from_slice(
        &std::fs::read(f.operations().join(format!(
            "{}/result.json",
            r["operation_id"].as_str().unwrap()
        )))
        .unwrap(),
    )
    .unwrap();
    drop(original);
    let mut s = f.session();
    let lookup = json!({"schema_version":2,"type":"lookup","operation_id":r["operation_id"],"binding_sha256":r["binding_sha256"],"lease_id":r["lease_id"],"root_identity":r["root_identity"]});
    let mut observation=result;observation["status"]=json!("exact-effect-proof");assert_eq!(s.send(&lookup), observation);
}
#[test]
fn restore_collision_keeps_recoverable_original() {
    let f = Fixture::new();
    std::fs::write(f.root.join("a"), b"source").unwrap();
    let trash = f.request("trash", "trash", "a", Some(&sha(b"source")));
    assert_eq!(f.mutate(trash.clone())["status"], "committed");
    let mut r = f.request("restore", "restore", "a", Some(&sha(b"source")));
    r["destination"] = json!("a");
    r["trash_operation_id"] = trash["operation_id"].clone();
    let mut s = f.session();
    assert_eq!(s.send(&r)["type"], "prepared");
    std::fs::write(f.root.join("a"), b"occupied").unwrap();
    assert_ne!(s.send(&commit(&r))["status"], "committed");
    assert_eq!(std::fs::read(f.root.join("a")).unwrap(), b"occupied");
    assert_eq!(
        std::fs::read(f.operations().join(format!(
            "{}/old",
            trash["operation_id"].as_str().unwrap()
        )))
        .unwrap(),
        b"source"
    );
}
#[test]
fn bounded_directory_digest_copy_move_trash_restore() {
    let f = Fixture::new();
    std::fs::create_dir_all(f.root.join("folder/sub")).unwrap();
    std::fs::write(f.root.join("folder/sub/a"), b"tree").unwrap();
    let r = f.request("dir", "copy", "folder", None);
    let digest = {
        let mut s = f.session();
        s.send(&json!({"schema_version":2,"type":"digest","lease_id":r["lease_id"],"root_identity":r["root_identity"],"path":"folder","source_kind":"directory","max_bytes":1073741824}))
    };
    assert_eq!(digest["type"], "digest", "{digest}");
    assert_eq!(digest["byte_count"], 4);
    for (id, op, path, dest) in [
        ("copy-dir", "copy", "folder", Some("copy")),
        ("move-dir", "move", "copy", Some("moved")),
        ("trash-dir", "trash", "moved", None),
        ("restore-dir", "restore", "moved", Some("restored")),
    ] {
        let mut r = f.request(id, op, path, digest["sha256"].as_str());
        r["source_kind"] = json!("directory");
        if let Some(d) = dest {
            r["destination"] = json!(d)
        }
        if op == "restore" {
            r["trash_operation_id"] = json!(sha(b"trash-dir"));
        }
        assert_eq!(f.mutate(r)["status"], "committed");
    }
    assert_eq!(
        std::fs::read(f.root.join("restored/sub/a")).unwrap(),
        b"tree"
    );
    assert_eq!(std::fs::read(f.root.join("folder/sub/a")).unwrap(), b"tree");
}
#[test]
fn trusted_binary_chunks_are_staged_before_admission() {
    use base64::Engine;
    let f = Fixture::new();
    let data = [0u8, 255, 13, 10, 8];
    let mut r = f.request("binary", "write", "media.bin", None);
    r["content_length"] = json!(data.len());
    r["content_sha256"] = json!(sha(&data));
    let mut s = f.session();
    assert_eq!(s.send(&r)["type"], "content_ready");
    assert!(!f.root.join("media.bin").exists());
    let mut chunk = commit(&r);
    chunk["type"] = json!("chunk");
    chunk["offset"] = json!(0);
    chunk["data_base64"] = json!(base64::engine::general_purpose::STANDARD.encode(data));
    assert_eq!(s.send(&chunk)["offset"], data.len());
    let mut end = commit(&r);
    end["type"] = json!("end_content");
    assert_eq!(s.send(&end)["type"], "prepared");
    assert!(!f.root.join("media.bin").exists());
    assert_eq!(s.send(&commit(&r))["status"], "committed");
    assert_eq!(std::fs::read(f.root.join("media.bin")).unwrap(), data);
}
#[test]
fn mkdir_is_single_no_clobber_directory_and_private_paths_are_denied() {
    let f = Fixture::new();
    let r = f.request("mkdir", "mkdir", "new-dir", None);
    assert_eq!(f.mutate(r)["status"], "committed");
    assert!(f.root.join("new-dir").is_dir());
    for path in [
        ".onepix/overwrite",
        "a/../outside",
        "/absolute",
        ".env",
        ".git/config",
    ] {
        let mut r = f.request(path, "write", path, None);
        r["text"] = json!("denied");
        let mut s = f.session();
        assert_ne!(s.send(&r)["type"], "prepared");
    }
}
#[test]
fn directory_member_swap_and_staged_bytes_tamper_cannot_commit() {
    let f = Fixture::new();
    let mut r = f.request("stage", "write", "a", None);
    r["text"] = json!("expected");
    let mut s = f.session();
    assert_eq!(s.send(&r)["type"], "prepared");
    let stage = f.operations().join(format!(
        "{}/new",
        r["operation_id"].as_str().unwrap()
    ));
    std::fs::write(&stage, b"tampered").unwrap();
    assert_ne!(s.send(&commit(&r))["status"], "committed");
    assert!(!f.root.join("a").exists());
    drop(s);
    std::fs::create_dir(f.root.join("folder")).unwrap();
    std::fs::write(f.root.join("folder/a"), b"tree").unwrap();
    let digest = {
        let mut s = f.session();
        s.send(&json!({"schema_version":2,"type":"digest","lease_id":r["lease_id"],"root_identity":r["root_identity"],"path":"folder","source_kind":"directory","max_bytes":1073741824}))
    };
    let mut r = f.request("tree-swap", "trash", "folder", digest["sha256"].as_str());
    r["source_kind"] = json!("directory");
    let mut s = f.session();
    assert_eq!(s.send(&r)["type"], "prepared");
    std::fs::rename(f.root.join("folder/a"), f.root.join("original")).unwrap();
    std::fs::write(f.root.join("folder/a"), b"tree").unwrap();
    assert_ne!(s.send(&commit(&r))["status"], "committed");
    assert_eq!(std::fs::read(f.root.join("original")).unwrap(), b"tree");
    assert_eq!(std::fs::read(f.root.join("folder/a")).unwrap(), b"tree");
}
#[test]
fn binary_digest_or_order_failure_never_publishes_and_replay_is_retained() {
    use base64::Engine;
    for bad in ["digest", "offset"] {
        let f = Fixture::new();
        let mut r = f.request(bad, "write", "a", None);
        r["content_length"] = json!(3);
        r["content_sha256"] = json!(sha(b"new"));
        let mut s = f.session();
        assert_eq!(s.send(&r)["type"], "content_ready");
        let mut chunk = commit(&r);
        chunk["type"] = json!("chunk");
        chunk["offset"] = json!(if bad == "offset" { 1 } else { 0 });
        chunk["data_base64"] = json!(base64::engine::general_purpose::STANDARD.encode(b"bad"));
        let out = s.send(&chunk);
        if bad == "offset" {
            assert_eq!(out["type"], "error")
        } else {
            let mut end = commit(&r);
            end["type"] = json!("end_content");
            assert_eq!(s.send(&end)["type"], "error");
        }
        drop(s);
        assert!(!f.root.join("a").exists());
        let mut s = f.session();
        assert_eq!(s.send(&r)["status"], "retained");
    }
}

#[test]
fn duplicate_prepare_fields_are_rejected_without_effect() {
    let f = Fixture::new();
    let mut r = f.request("duplicate", "write", "a", None);
    r["text"] = json!("new");
    let wire = r.to_string().replacen("{", "{\"operation\":\"trash\",", 1);
    let mut s = f.session();
    writeln!(s.child.stdin.as_mut().unwrap(), "{wire}").unwrap();
    let mut line = String::new();
    s.out.read_line(&mut line).unwrap();
    assert!(!line.contains("prepared"));
    assert!(!f.root.join("a").exists());
}
#[test]
fn restore_to_new_destination_does_not_require_original_parent() {
    let f = Fixture::new();
    std::fs::create_dir(f.root.join("original-dir")).unwrap();
    std::fs::write(f.root.join("original-dir/a"), b"old").unwrap();
    let trash = f.request(
        "parent-restore-trash",
        "trash",
        "original-dir/a",
        Some(&sha(b"old")),
    );
    assert_eq!(f.mutate(trash.clone())["status"], "committed");
    std::fs::rename(f.root.join("original-dir"), f.root.join("moved-dir")).unwrap();
    let mut r = f.request(
        "parent-restore",
        "restore",
        "original-dir/a",
        Some(&sha(b"old")),
    );
    r["destination"] = json!("restored");
    r["trash_operation_id"] = trash["operation_id"].clone();
    assert_eq!(f.mutate(r)["status"], "committed");
    assert_eq!(std::fs::read(f.root.join("restored")).unwrap(), b"old");
}
#[test]
fn trusted_byte_budget_bounds_original_source_and_new_content() {
    let f = Fixture::new();
    let mut r = f.request("budget-ok", "write", "a", None);
    r["text"] = json!("new");
    r["max_bytes"] = json!(3);
    assert_eq!(f.mutate(r)["status"], "committed");
    for op in ["write", "copy", "trash"] {
        let mut r = f.request(op, op, "a", Some(&sha(b"new")));
        r["max_bytes"] = json!(2);
        if op == "write" {
            r["text"] = json!("x")
        }
        if op == "copy" {
            r["destination"] = json!("copy")
        }
        let mut s = f.session();
        assert_ne!(s.send(&r)["type"], "prepared");
        assert_eq!(std::fs::read(f.root.join("a")).unwrap(), b"new");
    }
    let mut r = f.request("budget-new", "write", "b", None);
    r["text"] = json!("long");
    r["max_bytes"] = json!(3);
    let mut s = f.session();
    assert_ne!(s.send(&r)["type"], "prepared");
    assert!(!f.root.join("b").exists());
}
#[test]
fn changed_receipt_binding_is_retained_instead_of_replayed() {
    let f = Fixture::new();
    let mut r = f.request("receipt-tamper", "write", "a", None);
    r["text"] = json!("original");
    let mut receipt = f.mutate(r.clone());
    receipt["binding_sha256"] = json!(sha(b"other binding"));
    let file = f.operations().join(format!(
        "{}/result.json",
        r["operation_id"].as_str().unwrap()
    ));
    std::fs::write(file, receipt.to_string()).unwrap();
    let mut s = f.session();
    let replay = s.send(&r);
    assert_eq!(replay["status"], "retained");
    assert_eq!(replay["binding_sha256"], r["binding_sha256"]);
    assert_eq!(std::fs::read(f.root.join("a")).unwrap(), b"original");
}
fn lookup_frame(r: &Value) -> Value {
    json!({"schema_version":2,"type":"lookup","operation_id":r["operation_id"],"binding_sha256":r["binding_sha256"],"lease_id":r["lease_id"],"root_identity":r["root_identity"]})
}
#[test]
fn fix1_committed_byte_count_must_match_bound_content_summary() {
    for op in ["write", "copy"] {
        let original_sha = sha(b"original");
        let f = Fixture::new();
        std::fs::write(f.root.join("source"), b"original").unwrap();
        let mut r = f.request(
            op,
            op,
            if op == "write" { "a" } else { "source" },
            if op == "write" {
                None
            } else {
                Some(&original_sha)
            },
        );
        r["max_bytes"] = json!(8);
        if op == "write" {
            r["text"] = json!("original")
        } else {
            r["destination"] = json!("a")
        };
        let mut receipt = f.mutate(r.clone());
        receipt["byte_count"] = json!(0);
        std::fs::write(
            f.operations().join(format!(
                "{}/result.json",
                r["operation_id"].as_str().unwrap()
            )),
            receipt.to_string(),
        )
        .unwrap();
        let mut s = f.session();
        assert_eq!(s.send(&lookup_frame(&r))["status"], "retained", "{op}");
    }
}
#[test]
fn fix1_stale_conflict_is_durable_after_source_changes() {
    let f = Fixture::new();
    std::fs::write(f.root.join("a"), b"old").unwrap();
    let r = f.request("durable-stale", "trash", "a", Some(&sha(b"new")));
    let conflict = {
        let mut s = f.session();
        s.send(&r)
    };
    assert_eq!(conflict["status"], "conflict");
    let mut s = f.session();
    assert_eq!(s.send(&lookup_frame(&r)), conflict);
    drop(s);
    std::fs::write(f.root.join("a"), b"new").unwrap();
    let mut s = f.session();
    assert_eq!(s.send(&r), conflict);
    assert_eq!(std::fs::read(f.root.join("a")).unwrap(), b"new");
}
#[test]
fn fix1_initial_occupied_and_missing_preconditions_are_durable_conflicts() {
    for variant in ["occupied", "missing", "parent-missing", "source-kind"] {
        let f = Fixture::new();
        let mut r = if variant == "occupied" {
            std::fs::write(f.root.join("a"), b"occupied").unwrap();
            let mut r = f.request(variant, "write", "a", None);
            r["text"] = json!("new");
            r
        } else if variant == "source-kind" {
            std::fs::write(f.root.join("a"), b"old").unwrap();
            let mut r = f.request(variant, "trash", "a", Some(&sha(b"old")));
            r["source_kind"] = json!("directory");
            r
        } else {
            f.request(
                variant,
                "trash",
                if variant == "missing" { "a" } else { "dir/a" },
                Some(&sha(b"old")),
            )
        };
        r["max_bytes"] = json!(8);
        let result = {
            let mut s = f.session();
            s.send(&r)
        };
        assert_eq!(result["type"], "result", "{variant}: {result}");
        assert_eq!(result["status"], "conflict");
        let mut s = f.session();
        assert_eq!(s.send(&lookup_frame(&r)), result);
    }
}
#[cfg(target_os = "macos")]
#[test]
fn fix1_process_interrupted_after_old_bytes_rename_never_retries_fresh() {
    let f = Fixture::new();
    let src = f.lease.join("interrupt.c");
    let dylib = f.lease.join("interrupt.dylib");
    std::fs::write(&src,r#"
#include <stdio.h>
#include <string.h>
#include <unistd.h>
#include <sys/syscall.h>
static int interrupted_rename(int a,const char*b,int c,const char*d,unsigned int flags) {
 int result=(int)syscall(SYS_renameatx_np,a,b,c,d,flags);
 if(result==0 && strcmp(d,"old")==0) _exit(87);
 return result;
}
__attribute__((used)) static struct {const void* replacement;const void* original;} hook
__attribute__((section("__DATA,__interpose")))={(const void*)interrupted_rename,(const void*)renameatx_np};
"#).unwrap();
    let compiled = Command::new("/usr/bin/clang")
        .args(["-dynamiclib", "-o"])
        .arg(&dylib)
        .arg(&src)
        .arg("-Werror")
        .arg("-Wno-deprecated-declarations")
        .output()
        .unwrap();
    assert!(
        compiled.status.success(),
        "{}",
        String::from_utf8_lossy(&compiled.stderr)
    );
    std::fs::write(f.root.join("a"), b"old").unwrap();
    let mut r = f.request("interrupted", "write", "a", Some(&sha(b"old")));
    r["text"] = json!("new");
    let mut child = Command::new(env!("CARGO_BIN_EXE_onepix-fs-guard"))
        .arg("workspace")
        .arg("--lease-root")
        .arg(&f.lease)
        .arg("--project-root")
        .arg(&f.root)
        .env("DYLD_INSERT_LIBRARIES", &dylib)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let out = BufReader::new(child.stdout.take().unwrap());
    let mut s = Session { child, out };
    assert_eq!(s.send(&r)["type"], "prepared");
    writeln!(s.child.stdin.as_mut().unwrap(), "{}", commit(&r)).unwrap();
    assert_eq!(s.child.wait().unwrap().code(), Some(87));
    drop(s);
    let slot = f.operations().join(format!(
        "{}",
        r["operation_id"].as_str().unwrap()
    ));
    assert_eq!(std::fs::read(slot.join("old")).unwrap(), b"old");
    assert_eq!(std::fs::read(slot.join("new")).unwrap(), b"new");
    assert!(slot.join("effect.json").exists());
    assert!(!slot.join("result.json").exists());
    assert!(!f.root.join("a").exists());
    let retained = {
        let mut s = f.session();
        s.send(&lookup_frame(&r))
    };
    assert_eq!(retained["status"], "retained");
    std::fs::write(f.root.join("a"), b"old").unwrap();
    let mut s = f.session();
    assert_eq!(s.send(&r), retained);
    assert_eq!(std::fs::read(f.root.join("a")).unwrap(), b"old");
    assert_eq!(std::fs::read(slot.join("old")).unwrap(), b"old");
}

#[test]
fn directory_digest_requires_and_enforces_original_budget() {
    let f = Fixture::new();
    std::fs::create_dir(f.root.join("folder")).unwrap();
    std::fs::write(f.root.join("folder/a"), b"tree").unwrap();
    let r = f.request("budget-read", "copy", "folder", None);
    let base = json!({"schema_version":2,"type":"digest","lease_id":r["lease_id"],"root_identity":r["root_identity"],"path":"folder","source_kind":"directory"});
    let mut exact = base.clone();
    exact["max_bytes"] = json!(4);
    let result = f.session().send(&exact);
    assert_eq!(result["type"], "digest", "{result}");
    assert_eq!(result["byte_count"], 4);
    for budget in [json!(3), json!(1073741825u64), json!(null)] {
        let mut frame = base.clone();
        frame["max_bytes"] = budget;
        assert_eq!(f.session().send(&frame)["type"], "error");
    }
    assert_eq!(f.session().send(&base)["type"], "error");
    let mut invalid = base.clone();
    invalid["max_bytes"] = json!(-1);
    use std::io::Read;
    let before_refusal = control_snapshot(f.root.parent().unwrap());
    let mut session = f.session();
    writeln!(session.child.stdin.as_mut().unwrap(), "{invalid}").unwrap();
    let expected = b"{\"schema_version\":2,\"type\":\"error\",\"code\":\"denied\"}\n";
    let mut reply = Vec::new();
    Read::by_ref(&mut session.out).take(expected.len() as u64 + 1).read_to_end(&mut reply).unwrap();
    assert_eq!(reply.as_slice(), expected, "complete strict-decode refusal must be one bounded denial frame");
    let mut tail = [0u8; 1];
    assert_eq!(session.out.read(&mut tail).unwrap(), 0, "denial must be terminal EOF");
    assert_eq!(session.child.wait().unwrap().code(), Some(1), "denial must exit naturally without a signal");
    assert_eq!(control_snapshot(f.root.parent().unwrap()), before_refusal);

    let lookup = json!({"schema_version":2,"type":"lookup","lease_id":r["lease_id"],"root_identity":r["root_identity"],"operation_id":r["operation_id"],"binding_sha256":r["binding_sha256"],"max_bytes":4});
    assert_eq!(f.session().send(&lookup)["type"], "error");
    let mut null_lookup = lookup.clone();
    null_lookup["max_bytes"] = Value::Null;
    assert_eq!(f.session().send(&null_lookup)["type"], "error");
    assert_eq!(std::fs::read(f.root.join("folder/a")).unwrap(), b"tree");
    assert_eq!(std::fs::read_dir(&f.root).unwrap().count(), 1);
}


#[test]
fn keepalive_keeps_only_ready_original_admission_live_without_ack_or_effect() {
    let f=Fixture::new();
    let mut r=f.request("keepalive-ready","write","note.txt",None);r["text"]=json!("Original note");
    let mut s=f.session();assert_eq!(s.send(&r)["type"],"prepared");
    let keep=json!({"schema_version":2,"type":"keepalive","operation_id":r["operation_id"],"binding_sha256":r["binding_sha256"]});
    for _ in 0..4 {
        writeln!(s.child.stdin.as_mut().unwrap(),"{keep}").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(700));
        assert!(!f.root.join("note.txt").exists());
        assert!(!f.operations().join(r["operation_id"].as_str().unwrap()).join("effect.json").exists());
    }
    let result=s.send(&json!({"schema_version":2,"type":"commit","operation_id":r["operation_id"],"binding_sha256":r["binding_sha256"]}));
    assert_eq!(result["status"],"committed");assert_eq!(std::fs::read(f.root.join("note.txt")).unwrap(),b"Original note");
    drop(s);
    let mut replay=f.session();let result=replay.send(&r);assert_eq!(result["status"],"exact-effect-proof");
}

#[test]
fn keepalive_requires_exact_prepared_ready_binding_and_cannot_follow_terminal() {
    use onepix_fs_guard::workspace::Workspace;
    for fault in ["missing","operation","binding","version","extra","not-ready","terminal"] {
        let f=Fixture::new();let mut r=f.request(fault,"write","note.txt",None);r["text"]=json!("Original note");
        let mut workspace=Workspace::new(&f.lease,&f.root);
        if fault=="not-ready" {r.as_object_mut().unwrap().remove("text");r["content_length"]=json!(5);r["content_sha256"]=json!(sha(b"hello"));}
        if fault!="missing" {assert!(matches!(workspace.frame(r.clone())["type"].as_str(),Some("prepared"|"content_ready")));}
        if fault=="terminal" {assert_eq!(workspace.frame(json!({"schema_version":2,"type":"commit","operation_id":r["operation_id"],"binding_sha256":r["binding_sha256"]}))["status"],"committed");}
        let mut keep=json!({"schema_version":2,"type":"keepalive","operation_id":r["operation_id"],"binding_sha256":r["binding_sha256"]});
        match fault {"operation"=>keep["operation_id"]=json!(sha(b"wrong")),"binding"=>keep["binding_sha256"]=json!(sha(b"wrong")),"version"=>keep["schema_version"]=json!(1),"extra"=>keep["offset"]=json!(0),_=>{}}
        assert_eq!(workspace.frame(keep)["type"],"error","{fault}");
        assert_eq!(f.root.join("note.txt").exists(),fault=="terminal");
    }
    assert!(onepix_fs_guard::workspace::decode_frame(br#"{"schema_version":2,"type":"keepalive","operation_id":"a","operation_id":"b","binding_sha256":"c"}"#).is_err());
}

#[test]
fn pure_workspace_lookup_observes_proof_and_explicit_original_reconcile_flushes() {
 let f=Fixture::new();let mut request=f.request("reconcile-original","write","a.txt",None);request["text"]=json!("original");
 assert_eq!(f.mutate(request.clone())["status"],"committed");
 let lookup=lookup_frame(&request);
 assert_eq!(f.session().send(&lookup)["status"],"exact-effect-proof");
 let mut recovery=lookup;recovery["type"]=json!("reconcile");
 {let mut s=f.session();assert_eq!(s.send(&recovery)["type"],"reconcile_ready");let mut complete=commit(&request);complete["type"]=json!("complete_reconcile");assert_eq!(s.send(&complete)["status"],"committed");}
 assert_eq!(std::fs::read(f.root.join("a.txt")).unwrap(),b"original");
 std::fs::rename(f.root.join("a.txt"),f.root.join("old.txt")).unwrap();std::fs::write(f.root.join("a.txt"),b"original").unwrap();
 assert_ne!(f.session().send(&recovery)["status"],"committed");
}

#[test]
fn untagged_original_operation_is_retained_without_a_new_namespace_or_retry(){
 let f=Fixture::new();let mut request=f.request("prior-unknown","write","new.txt",None);request["text"]=json!("never");
 let original=f.root.join(".onepix/workspace-operations").join(request["operation_id"].as_str().unwrap());std::fs::create_dir_all(&original).unwrap();std::fs::write(original.join("partial"),b"unknown original").unwrap();
 assert_eq!(f.session().send(&request)["status"],"retained");assert!(!f.root.join("new.txt").exists());assert!(!f.operations().exists());assert_eq!(std::fs::read(original.join("partial")).unwrap(),b"unknown original");
}

#[test]
fn reconcile_waits_for_original_lease_admission_before_durability_effect(){
 let f=Fixture::new();let mut r=f.request("reconcile-admission","write","note.txt",None);r["text"]=json!("original");
 assert_eq!(f.mutate(r.clone())["status"],"committed");
 let mut recovery=lookup_frame(&r);recovery["type"]=json!("reconcile");
 let proof=f.operations().join(r["operation_id"].as_str().unwrap()).join("reconciled.json");
 {let mut s=f.session();assert_eq!(s.send(&recovery)["type"],"reconcile_ready");assert!(!proof.exists());}
 assert!(!proof.exists());
 let mut s=f.session();assert_eq!(s.send(&recovery)["type"],"reconcile_ready");
 let mut complete=commit(&r);complete["type"]=json!("complete_reconcile");
 assert_eq!(s.send(&complete)["status"],"committed");assert!(proof.exists());
}

#[test]
fn original_reconciled_trash_retains_durable_result_after_completion_publication_failure(){
 let f=Fixture::new();std::fs::write(f.root.join("note.txt"),b"original").unwrap();let r=f.request("trash-response-lost","trash","note.txt",Some(&sha(b"original")));
 // Intent publication must succeed; only the later completion filename is blocked.
 let barrier=custody_path(&f,&r);std::fs::create_dir_all(&barrier).unwrap();
 let receipt=f.mutate(r.clone());assert_eq!(receipt["status"],"retained");assert!(receipt.get("history_witness").is_none());
 std::fs::remove_dir(&barrier).unwrap();
 let slot=f.operations().join(r["operation_id"].as_str().unwrap());
 let original=std::fs::read(slot.join("result.json")).unwrap();assert_eq!(serde_json::from_slice::<Value>(&original).unwrap()["status"],"committed");
 {let mut s=f.session();let mut recovery=lookup_frame(&r);recovery["type"]=json!("reconcile");assert_eq!(s.send(&recovery)["type"],"reconcile_ready");let mut complete=commit(&r);complete["type"]=json!("complete_reconcile");assert_eq!(s.send(&complete)["status"],"committed");}
 let mut restore=f.request("restore-reconciled","restore","note.txt",Some(&sha(b"original")));restore["destination"]=json!("returned.txt");restore["trash_operation_id"]=r["operation_id"].clone();
 assert_eq!(f.mutate(restore)["status"],"committed");assert_eq!(std::fs::read(slot.join("result.json")).unwrap(),original);assert_eq!(std::fs::read(f.root.join("returned.txt")).unwrap(),b"original");
}


fn history_frame(requests:&[(&Value,&Value)],current_trash:bool)->Value {
    let first=requests[0].0;
    json!({"schema_version":1,"type":"observe_workspace_history","lease_id":first["lease_id"],"root_identity":first["root_identity"],"entries":requests.iter().enumerate().map(|(index,(r,receipt))|json!({"operation_id":r["operation_id"],"binding_sha256":r["binding_sha256"],"owner":r["history_owner"],"witness":receipt["history_witness"],"current_trash":current_trash&&index+1==requests.len()})).collect::<Vec<_>>()})
}
fn original_move(f:&Fixture,id:&str,from:&str,to:&str)->(Value,Value){
    let mut r=f.request(id,"move",from,Some(&sha(b"original")));r["destination"]=json!(to);
    let receipt=f.mutate(r.clone());assert_eq!(receipt["status"],"committed");assert_eq!(receipt["history_witness"]["schema_version"],1);(r,receipt)
}
fn custody_path(f:&Fixture,r:&Value)->PathBuf{
    f.lease.join(".onepix-workspace-completions-v1").join(format!("{}.json",sha(&serde_json::to_vec(&(r["lease_id"].as_str().unwrap(),r["root_identity"].as_str().unwrap(),r["operation_id"].as_str().unwrap(),r["binding_sha256"].as_str().unwrap())).unwrap())))
}
fn control_snapshot(root:&std::path::Path)->Vec<(String,u64,u64,u64,String)>{
    use std::os::unix::fs::MetadataExt;
    fn walk(base:&std::path::Path,p:&std::path::Path,out:&mut Vec<(String,u64,u64,u64,String)>){
        let m=std::fs::symlink_metadata(p).unwrap();assert!(!m.file_type().is_symlink());
        out.push((p.strip_prefix(base).unwrap().to_string_lossy().into_owned(),m.dev(),m.ino(),if m.is_file(){m.len()}else{0},format!("{}:{}:{}:{}:{}:{}:{}",m.mode(),m.nlink(),m.mtime(),m.mtime_nsec(),m.ctime(),m.ctime_nsec(),if m.is_file(){sha(&std::fs::read(p).unwrap())}else{String::new()})));
        if m.is_dir(){let mut paths=std::fs::read_dir(p).unwrap().map(|v|v.unwrap().path()).collect::<Vec<_>>();paths.sort();for next in paths{walk(base,&next,out);}}
    }
    let mut out=Vec::new();walk(root,root,&mut out);out
}
#[test]
fn historical_move_trash_restore_uses_original_custody_after_restart_without_live_lookup_promotion(){
    let f=Fixture::new();std::fs::write(f.root.join("a.txt"),b"original").unwrap();
    let (m,move_receipt)=original_move(&f,"history-move","a.txt","b.txt");
    let (m2,move2_receipt)=original_move(&f,"history-move-again","b.txt","c.txt");
    let t=f.request("history-trash","trash","c.txt",Some(&sha(b"original")));let trash=f.mutate(t.clone());
    assert_eq!(f.session().send(&lookup_frame(&m))["status"],"retained");
    let frame=history_frame(&[(&m,&move_receipt),(&m2,&move2_receipt),(&t,&trash)],true);
    let before=control_snapshot(f.root.parent().unwrap());
    // Every session is a new native process; no process-local history authority survives.
    let observed=f.session().send(&frame);assert_eq!(observed["type"],"historical-transition-proof","{observed}");
    assert_eq!(observed["proofs"].as_array().unwrap().len(),3);assert_eq!(observed["proofs"][2]["current_trash"],true);
    assert_eq!(observed["proofs"][0]["target_identity"],observed["proofs"][2]["source_identity"]);
    assert_eq!(control_snapshot(f.root.parent().unwrap()),before);
    let mut r=f.request("history-restore","restore","c.txt",Some(&sha(b"original")));r["destination"]=json!("c.txt");r["trash_operation_id"]=t["operation_id"].clone();let restored=f.mutate(r.clone());
    assert_eq!(f.session().send(&frame)["type"],"error","old trash is not proof of current missing state");
    let all=history_frame(&[(&m,&move_receipt),(&m2,&move2_receipt),(&t,&trash),(&r,&restored)],false);
    assert_eq!(f.session().send(&all)["proofs"].as_array().unwrap().len(),4);
    assert_eq!(std::fs::read(f.root.join("c.txt")).unwrap(),b"original");
    std::fs::write(f.root.join("c.txt"),b"changed").unwrap();
    assert_eq!(f.session().send(&all)["type"],"historical-transition-proof","history does not assert current bytes");
}
#[test]
fn post_custody_original_result_replacement_is_rejected_even_with_recomputed_json(){
    let f=Fixture::new();std::fs::write(f.root.join("a.txt"),b"original").unwrap();let (r,receipt)=original_move(&f,"tampered-completion","a.txt","b.txt");
    let frame=history_frame(&[(&r,&receipt)],false);let slot=f.operations().join(r["operation_id"].as_str().unwrap());
    let original=std::fs::read(slot.join("result.json")).unwrap();let mut changed:Value=serde_json::from_slice(&original).unwrap();changed["status"]=json!("retained");
    std::fs::write(slot.join("result.json"),serde_json::to_vec(&changed).unwrap()).unwrap();
    let before=control_snapshot(f.root.parent().unwrap());assert_eq!(f.session().send(&frame)["type"],"error");assert_eq!(control_snapshot(f.root.parent().unwrap()),before);
    // An explicit reconcile still cannot replace already-minted original custody.
    let mut recovery=lookup_frame(&r);recovery["type"]=json!("reconcile");let mut child=f.session();assert_eq!(child.send(&recovery)["type"],"reconcile_ready");let mut complete=commit(&r);complete["type"]=json!("complete_reconcile");assert_eq!(child.send(&complete)["status"],"retained");
    assert_eq!(std::fs::read(f.root.join("b.txt")).unwrap(),b"original");
}
#[test]
fn history_rejects_wrong_owner_witness_object_record_and_budget_without_repair(){
    for variant in ["owner","binding","witness-hash","same-bytes-new-object","record-bytes","hardlink","symlink","missing-custody","missing-intent","missing-lock","missing-slot","oversized","duplicate","too-many"] {
        let f=Fixture::new();std::fs::write(f.root.join("a.txt"),b"original").unwrap();let (r,receipt)=original_move(&f,variant,"a.txt","b.txt");let mut frame=history_frame(&[(&r,&receipt)],false);
        let path=custody_path(&f,&r);
        match variant {
            "owner"=>frame["entries"][0]["owner"]["action_id"]=json!("foreign"),
            "binding"=>frame["entries"][0]["binding_sha256"]=json!(sha(b"foreign")),
            "witness-hash"=>frame["entries"][0]["witness"]["record_sha256"]=json!(sha(b"foreign")),
            "same-bytes-new-object"=>{let bytes=std::fs::read(&path).unwrap();std::fs::rename(&path,path.with_extension("original")).unwrap();std::fs::write(&path,bytes).unwrap();},
            "record-bytes"=>{let mut value:Value=serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();value["owner"]["action_id"]=json!("forged");std::fs::write(&path,serde_json::to_vec(&value).unwrap()).unwrap();},
            "hardlink"=>std::fs::hard_link(&path,path.with_extension("linked")).unwrap(),
            "symlink"=>{std::fs::rename(&path,path.with_extension("original")).unwrap();std::os::unix::fs::symlink(path.with_extension("original"),&path).unwrap();},
            "missing-custody"=>std::fs::remove_file(&path).unwrap(),
            "missing-intent"=>std::fs::remove_file(path.with_extension("intent.json")).unwrap(),
            "missing-lock"=>std::fs::remove_file(f.lease.join(format!("lease-{}.lock",sha(b"project-a")))).unwrap(),
            "missing-slot"=>{let slot=f.operations().join(r["operation_id"].as_str().unwrap());std::fs::rename(&slot,slot.with_extension("retained")).unwrap();},
            "oversized"=>std::fs::write(&path,vec![b' ';65537]).unwrap(),
            "duplicate"=>{let entry=frame["entries"][0].clone();frame["entries"].as_array_mut().unwrap().push(entry);},
            "too-many"=>frame["entries"]=json!(vec![frame["entries"][0].clone();33]),
            _=>unreachable!(),
        }
        assert_eq!(f.session().send(&frame)["type"],"error","{variant}");
        assert_eq!(std::fs::read(f.root.join("b.txt")).unwrap(),b"original");
        if variant=="missing-lock"{assert!(!f.lease.join(format!("lease-{}.lock",sha(b"project-a"))).exists());}
        if variant=="missing-custody"{assert!(!path.exists());}
    }
}
#[test]
fn history_missing_all_completion_pieces_never_mints_or_replays(){
    let f=Fixture::new();std::fs::write(f.root.join("a.txt"),b"original").unwrap();
    let mut r=f.request("not-committed","move","a.txt",Some(&sha(b"original")));r["destination"]=json!("b.txt");
    {let mut session=f.session();assert_eq!(session.send(&r)["type"],"prepared");}
    let fabricated=json!({"history_witness":{"schema_version":1,"custody_root_identity":r["root_identity"],"custody_namespace_identity":r["root_identity"],"record_identity":r["root_identity"],"record_sha256":sha(b"fiction"),"operation_id":r["operation_id"],"binding_sha256":r["binding_sha256"]}});
    let before=control_snapshot(f.root.parent().unwrap());assert_eq!(f.session().send(&history_frame(&[(&r,&fabricated)],false))["type"],"error");assert_eq!(control_snapshot(f.root.parent().unwrap()),before);
    assert_eq!(std::fs::read(f.root.join("a.txt")).unwrap(),b"original");assert!(!f.root.join("b.txt").exists());
}
#[test]
fn completion_publication_failure_is_retained_until_explicit_original_reconcile_and_direct_baseline_survives_sidecar(){
    let f=Fixture::new();std::fs::write(f.root.join("a.txt"),b"original").unwrap();
    let mut r=f.request("custody-failed","move","a.txt",Some(&sha(b"original")));r["destination"]=json!("b.txt");
    let barrier=custody_path(&f,&r);std::fs::create_dir_all(&barrier).unwrap();
    let reply=f.mutate(r.clone());assert_eq!(reply["status"],"retained");assert!(reply.get("history_witness").is_none());
    let slot=f.operations().join(r["operation_id"].as_str().unwrap());let original=std::fs::read(slot.join("result.json")).unwrap();assert_eq!(serde_json::from_slice::<Value>(&original).unwrap()["status"],"committed");assert_eq!(std::fs::read(f.root.join("b.txt")).unwrap(),b"original");
    // Test-owned failure barrier only; recovery itself has no deletion/backfill path.
    std::fs::remove_dir(&barrier).unwrap();let mut request=lookup_frame(&r);request["type"]=json!("reconcile");
    {let mut child=f.session();assert_eq!(child.send(&request)["type"],"reconcile_ready");assert!(!barrier.exists());}
    let completed={let mut child=f.session();assert_eq!(child.send(&request)["type"],"reconcile_ready");let mut completion=commit(&r);completion["type"]=json!("complete_reconcile");child.send(&completion)};
    assert_eq!(completed["status"],"committed");assert_eq!(std::fs::read(slot.join("result.json")).unwrap(),original);
    assert_eq!(f.session().send(&history_frame(&[(&r,&completed)],false))["type"],"historical-transition-proof");
    let (r2,receipt2)=original_move(&f,"direct-sidecar","b.txt","c.txt");let custody=std::fs::read(custody_path(&f,&r2)).unwrap();
    {let mut child=f.session();let mut request=lookup_frame(&r2);request["type"]=json!("reconcile");assert_eq!(child.send(&request)["type"],"reconcile_ready");let mut completion=commit(&r2);completion["type"]=json!("complete_reconcile");assert_eq!(child.send(&completion)["status"],"committed");}
    assert_eq!(std::fs::read(custody_path(&f,&r2)).unwrap(),custody);assert_eq!(f.session().send(&history_frame(&[(&r2,&receipt2)],false))["type"],"historical-transition-proof");
}
#[test]
fn workspace_effects_cannot_address_custody_by_selected_root_or_ancestor_alias(){
    for selected in ["lease","descendant","ancestor"] {
        for operation in ["write","mkdir","copy","move","trash","restore"] {
            let mut f=Fixture::new();std::fs::write(f.root.join("a.txt"),b"original").unwrap();let (r,_)=original_move(&f,"protected-original","a.txt","b.txt");let custody=custody_path(&f,&r);let bytes=std::fs::read(&custody).unwrap();
            f.root=match selected {"lease"=>f.lease.clone(),"descendant"=>f.lease.join(".onepix-workspace-completions-v1"),_=>f.lease.parent().unwrap().to_path_buf()};
            let original_digest=sha(b"original");
            let path=if selected=="ancestor"{"lease"}else{"victim"};let mut request=f.request("forbidden",operation,path,if matches!(operation,"copy"|"move"|"trash"|"restore"){Some(&original_digest)}else{None});
            if operation=="write"{request["text"]=json!("forged");}
            if matches!(operation,"copy"|"move"|"restore"){request["destination"]=json!("other");}
            if matches!(operation,"copy"|"move"|"trash")&&selected=="ancestor"{request["source_kind"]=json!("directory");}
            if operation=="restore"{request["trash_operation_id"]=r["operation_id"].clone();}
            let before=control_snapshot(f.lease.parent().unwrap());assert_eq!(f.session().send(&request)["type"],"error","{selected}/{operation}");assert_eq!(control_snapshot(f.lease.parent().unwrap()),before);assert_eq!(std::fs::read(&custody).unwrap(),bytes);
        }
    }
}
#[test]
fn custody_ancestor_replacement_after_prepare_rejects_commit(){
    let f=Fixture::new();std::fs::write(f.root.join("a.txt"),b"original").unwrap();let mut request=f.request("replaced-lease","move","a.txt",Some(&sha(b"original")));request["destination"]=json!("b.txt");
    let mut child=f.session();assert_eq!(child.send(&request)["type"],"prepared");std::fs::rename(&f.lease,f.lease.with_extension("retained")).unwrap();std::fs::create_dir(&f.lease).unwrap();let result=child.send(&commit(&request));assert_ne!(result["status"],"committed");assert_eq!(std::fs::read(f.root.join("a.txt")).unwrap(),b"original");assert!(!f.root.join("b.txt").exists());
}

#[test]
fn result_publication_failure_after_real_effect_has_no_historical_completion(){
 let f=Fixture::new();std::fs::write(f.root.join("a.txt"),b"original").unwrap();let mut r=f.request("result-write-failed","move","a.txt",Some(&sha(b"original")));r["destination"]=json!("b.txt");
 let slot=f.operations().join(r["operation_id"].as_str().unwrap());
 {let mut child=f.session();assert_eq!(child.send(&r)["type"],"prepared");std::fs::write(slot.join("result.json"),b"null").unwrap();let reply=child.send(&commit(&r));assert_eq!(reply["status"],"retained");assert!(reply.get("history_witness").is_none());}
 assert!(!f.root.join("a.txt").exists());assert_eq!(std::fs::read(f.root.join("b.txt")).unwrap(),b"original");assert_eq!(std::fs::read(slot.join("result.json")).unwrap(),b"null");assert!(!custody_path(&f,&r).exists());assert!(custody_path(&f,&r).with_extension("intent.json").exists());
}

#[test]
fn blocked_original_intent_prevents_the_visible_effect_instead_of_claiming_late_failure(){
 let f=Fixture::new();std::fs::write(f.root.join("a.txt"),b"original").unwrap();std::fs::write(f.lease.join(".onepix-workspace-completions-v1"),b"intent blocked").unwrap();
 let mut r=f.request("intent-blocked","move","a.txt",Some(&sha(b"original")));r["destination"]=json!("b.txt");let reply=f.mutate(r.clone());assert_eq!(reply["status"],"retained");assert!(reply.get("history_witness").is_none());assert_eq!(std::fs::read(f.root.join("a.txt")).unwrap(),b"original");assert!(!f.root.join("b.txt").exists());
 let slot=f.operations().join(r["operation_id"].as_str().unwrap());assert!(slot.join("effect.json").exists());assert!(!slot.join("result.json").exists());
}
#[test]
fn an_agent_selected_private_slot_root_cannot_forge_reconcile_history_from_equal_bytes(){
 let f=Fixture::new();std::fs::write(f.root.join("a.txt"),b"original").unwrap();let mut r=f.request("aliased-slot-attack","move","a.txt",Some(&sha(b"original")));r["destination"]=json!("b.txt");
 let barrier=custody_path(&f,&r);std::fs::create_dir_all(&barrier).unwrap();let first=f.mutate(r.clone());assert_eq!(first["status"],"retained");assert_eq!(std::fs::read(f.root.join("b.txt")).unwrap(),b"original");std::fs::remove_dir(&barrier).unwrap();
 // Replace current user bytes through the actual allowed workspace write operation.
 let mut replace=f.request("same-bytes-new-object","write","b.txt",Some(&sha(b"original")));replace["text"]=json!("original");assert_eq!(f.mutate(replace)["status"],"committed");
 let slot=f.operations().join(r["operation_id"].as_str().unwrap());let old=std::fs::read(slot.join("effect.json")).unwrap();let mut forged:Value=serde_json::from_slice(&old).unwrap();let object=onepix_fs_guard::platform::opaque(onepix_fs_guard::platform::identity(&std::fs::File::open(f.root.join("b.txt")).unwrap()).unwrap());forged["source"]["identity"]=json!(object);forged["target"]["identity"]=forged["source"]["identity"].clone();
 // The exact admitted API seam: a selected project root is the old private slot.
 let alias=Fixture{root:slot.clone(),lease:f.lease.clone()};let mut patch=alias.request("rewrite-private-effect","write","effect.json",Some(&sha(&old)));patch["text"]=json!(serde_json::to_string(&forged).unwrap());assert_eq!(alias.mutate(patch)["status"],"committed");
 let mut recovery=lookup_frame(&r);recovery["type"]=json!("reconcile");let before=control_snapshot(f.root.parent().unwrap());assert_eq!(f.session().send(&recovery)["status"],"retained");assert_eq!(control_snapshot(f.root.parent().unwrap()),before);assert!(!custody_path(&f,&r).exists());assert!(!slot.join("reconciled.json").exists());assert_eq!(std::fs::read(f.root.join("b.txt")).unwrap(),b"original");
}

#[test]
fn selected_common_ancestor_allows_ordinary_sibling_file_operations_but_not_custody_ancestor_directories(){
 let mut f=Fixture::new();let base=f.root.parent().unwrap().to_path_buf();std::fs::create_dir(base.join("managed")).unwrap();std::fs::rename(&f.lease,base.join("managed/lease")).unwrap();f.lease=base.join("managed/lease");
 std::fs::write(f.root.join("a.txt"),b"original").unwrap();let (original,_)=original_move(&f,"original-custody","a.txt","b.txt");let retained=std::fs::read(custody_path(&f,&original)).unwrap();
 f.root=base;
 let mut write=f.request("sibling-write","write","ordinary.txt",None);write["text"]=json!("original");assert_eq!(f.mutate(write)["status"],"committed");
 let mut copy=f.request("sibling-copy","copy","ordinary.txt",Some(&sha(b"original")));copy["destination"]=json!("ordinary-copy.txt");assert_eq!(f.mutate(copy)["status"],"committed");
 let (moved,_)=original_move(&f,"sibling-move","ordinary.txt","ordinary-moved.txt");let trash=f.request("sibling-trash","trash","ordinary-moved.txt",Some(&sha(b"original")));let reply=f.mutate(trash.clone());assert_eq!(reply["status"],"committed");
 let mut restore=f.request("sibling-restore","restore","ordinary-moved.txt",Some(&sha(b"original")));restore["destination"]=json!("ordinary-restored.txt");restore["trash_operation_id"]=trash["operation_id"].clone();assert_eq!(f.mutate(restore)["status"],"committed");assert_eq!(std::fs::read(f.root.join("ordinary-restored.txt")).unwrap(),b"original");
 assert_eq!(f.session().send(&lookup_frame(&moved))["status"],"retained");
 for operation in ["copy","move","trash"]{
   let mut r=f.request(&format!("ancestor-{operation}"),operation,"managed",Some(&sha(b"irrelevant-before-traversal")));r["source_kind"]=json!("directory");if operation!="trash"{r["destination"]=json!("relocated-managed");}
   let before=control_snapshot(&f.root);assert_eq!(f.session().send(&r)["type"],"error");assert_eq!(control_snapshot(&f.root),before);
 }
 assert_eq!(std::fs::read(custody_path(&f,&original)).unwrap(),retained);
}

#[test]
fn missing_parent_conflict_remains_original_after_parent_and_source_are_created() {
    let f=Fixture::new();
    let request=f.request("history-protection-parent-missing","trash","dir/a",Some(&sha(b"old")));
    let first={let mut session=f.session();session.send(&request)};
    assert_eq!(first["type"],"result");assert_eq!(first["status"],"conflict");
    std::fs::create_dir(f.root.join("dir")).unwrap();std::fs::write(f.root.join("dir/a"),b"old").unwrap();
    let result_path=f.operations().join(request["operation_id"].as_str().unwrap()).join("result.json");
    let original_result=std::fs::read(&result_path).unwrap();
    {let mut session=f.session();assert_eq!(session.send(&request),first);}
    {let mut session=f.session();assert_eq!(session.send(&lookup_frame(&request)),first);}
    assert_eq!(std::fs::read(result_path).unwrap(),original_result);
    assert_eq!(std::fs::read(f.root.join("dir/a")).unwrap(),b"old");
    // Missing descendants must not make an already traversed protected prefix safe.
    let mut protected=Fixture::new();protected.root=protected.root.parent().unwrap().to_path_buf();
    let prime=protected.request("prime-ordinary-conflict","trash","absent.txt",Some(&sha(b"old")));
    {let mut session=protected.session();assert_eq!(session.send(&prime)["status"],"conflict");}
    let denied=protected.request("protected-prefix-missing-child","trash","lease/missing/a",Some(&sha(b"old")));
    let before=control_snapshot(&protected.root);
    {let mut session=protected.session();assert_eq!(session.send(&denied)["type"],"error");}
    assert_eq!(control_snapshot(&protected.root),before);
}

// Real child-process transport. Setup proof is distinct from an ordinary mkdir receipt.
fn original_trial_setup(f:&Fixture,id:&str)->(Value,Value){
 let mut r=f.request(id,"mkdir","scratch",None);r.as_object_mut().unwrap().remove("history_owner");r["source_kind"]=json!("directory");
 r["trial_setup"]=json!({"schema_version":1,"kind":"trial-directory-setup","owner":{"session_id":"task_session_original","task_id":"task_original","action_id":id,"command_sha256":sha(id.as_bytes())},"trial_id":"trial_original","original_owner_digest":sha(b"owner"),"trial_action_id":"trial-action","trial_operation_id":"trial-operation","candidate_sha256":sha(b"candidate"),"page_sha256":sha(b"page"),"path":"scratch"});
 let receipt=f.mutate(r.clone());assert_eq!(receipt["status"],"committed","{receipt}");assert_eq!(receipt["setup_witness"]["kind"],"directory-setup-witness");assert!(receipt.get("history_witness").is_none());(r,receipt)
}
fn setup_guard(r:&Value,receipt:&Value)->Value{json!({"schema_version":1,"kind":"trial-directory-setup-guard","setup":r["trial_setup"],"witness":receipt["setup_witness"]})}
fn setup_read(r:&Value,receipt:&Value)->Value{json!({"schema_version":1,"type":"observe_trial_setup","root_identity":r["root_identity"],"lease_id":r["lease_id"],"guard":setup_guard(r,receipt)})}
fn guarded_trial_write(f:&Fixture,id:&str,setup:&Value,receipt:&Value)->Value{
 let mut r=f.request(id,"write","scratch/note.txt",None);r.as_object_mut().unwrap().remove("history_owner");r["source_kind"]=json!("file");r["text"]=json!("Original method proof");r["trial_setup_guard"]=setup_guard(setup,receipt);r
}
fn setup_custody_path(f:&Fixture,r:&Value,intent:bool)->PathBuf{
 let ordinary=custody_path(f,r);let base=ordinary.file_name().unwrap().to_str().unwrap().trim_end_matches(".json");ordinary.with_file_name(format!("{base}.{}.json",if intent{"setup-intent"}else{"setup"}))
}
#[test]
fn trial_setup_allows_same_directory_growth_but_ordinary_mkdir_lookup_stays_retained(){
 let f=Fixture::new();let (r,receipt)=original_trial_setup(&f,"setup-growth");
 let first=f.session().send(&setup_read(&r,&receipt));assert_eq!(first["type"],"historical-directory-setup-proof");assert_eq!(first["proof"]["receipt"]["byte_count"],0);
 let write=guarded_trial_write(&f,"guarded-original-note",&r,&receipt);assert_eq!(f.mutate(write.clone())["status"],"committed");assert_eq!(std::fs::read(f.root.join("scratch/note.txt")).unwrap(),b"Original method proof");
 assert_eq!(f.session().send(&lookup_frame(&r))["status"],"retained");
 let before=control_snapshot(f.root.parent().unwrap());assert_eq!(f.session().send(&setup_read(&r,&receipt)),first);assert_eq!(control_snapshot(f.root.parent().unwrap()),before);
 let mut second=write;second["operation_id"]=json!(sha(b"second-child"));second["binding_sha256"]=json!(sha(b"second-binding"));second["path"]=json!("scratch/second.txt");assert_eq!(f.mutate(second)["status"],"committed");
 assert_eq!(f.session().send(&setup_read(&r,&receipt)),first);assert_eq!(f.session().send(&lookup_frame(&r))["status"],"retained");
}
#[test]
fn trial_setup_guard_rejects_actual_distinct_directory_replacement_under_held_mutation_lease(){
 for operation in ["write","patch","copy"] {
  let f=Fixture::new();let (setup,receipt)=original_trial_setup(&f,&format!("setup-{operation}"));
  if operation=="patch"{std::fs::write(f.root.join("scratch/note.txt"),b"old").unwrap();}
  if operation=="copy"{std::fs::write(f.root.join("input.txt"),b"source").unwrap();}
  let original=onepix_fs_guard::platform::open_root(&f.root.join("scratch")).unwrap();let original_id=onepix_fs_guard::platform::identity(&original).unwrap();
  assert_eq!(f.session().send(&setup_read(&setup,&receipt))["type"],"historical-directory-setup-proof");
  let mut mutation=guarded_trial_write(&f,&format!("guard-{operation}"),&setup,&receipt);
  if operation=="patch"{mutation["expected_sha256"]=json!(sha(b"old"));}
  if operation=="copy"{mutation["operation"]=json!("copy");mutation["path"]=json!("input.txt");mutation["destination"]=json!("scratch/note.txt");mutation["expected_sha256"]=json!(sha(b"source"));mutation.as_object_mut().unwrap().remove("text");}
  let mut held_lease=f.session();assert_eq!(held_lease.send(&mutation)["type"],"prepared");
  // This is the real admission boundary; Main has one already-held native lease.
  std::fs::rename(f.root.join("scratch"),f.root.join("original-scratch-preserved")).unwrap();std::fs::create_dir(f.root.join("scratch")).unwrap();
  if operation=="patch"{std::fs::write(f.root.join("scratch/note.txt"),b"old").unwrap();}
  let replacement=onepix_fs_guard::platform::open_root(&f.root.join("scratch")).unwrap();assert_ne!(onepix_fs_guard::platform::identity(&replacement).unwrap(),original_id);
  let reply=held_lease.send(&json!({"schema_version":2,"type":"commit","operation_id":mutation["operation_id"],"binding_sha256":mutation["binding_sha256"]}));assert_ne!(reply["status"],"committed");drop(held_lease);
  if operation=="patch"{assert_eq!(std::fs::read(f.root.join("scratch/note.txt")).unwrap(),b"old");assert_eq!(std::fs::read(f.root.join("original-scratch-preserved/note.txt")).unwrap(),b"old");}else{assert!(!f.root.join("scratch/note.txt").exists());assert!(!f.root.join("original-scratch-preserved/note.txt").exists());}
  if operation=="copy"{assert_eq!(std::fs::read(f.root.join("input.txt")).unwrap(),b"source");}
  assert_eq!(f.session().send(&setup_read(&setup,&receipt))["type"],"error");assert_ne!(f.session().send(&lookup_frame(&mutation))["status"],"exact-effect-proof");
  let mut reconcile=lookup_frame(&mutation);reconcile["type"]=json!("reconcile");assert_ne!(f.session().send(&reconcile)["type"],"reconcile_ready");drop(original);drop(replacement);
 }
}
#[test]
fn trial_setup_reader_never_repairs_missing_tampered_or_replaced_custody(){
 for control in ["request.json","content.json","effect.json","result.json","intent","completion"] {
  for change in ["missing","same-byte-replacement","tampered","oversized"] {
   let f=Fixture::new();let (r,receipt)=original_trial_setup(&f,&format!("setup-{control}-{change}"));
   let target=match control{"intent"=>setup_custody_path(&f,&r,true),"completion"=>setup_custody_path(&f,&r,false),_=>f.operations().join(r["operation_id"].as_str().unwrap()).join(control)};
   let held=std::fs::File::open(&target).unwrap();let original_id=onepix_fs_guard::platform::identity(&held).unwrap();let original_bytes=std::fs::read(&target).unwrap();let preserved=target.with_extension("preserved");std::fs::rename(&target,&preserved).unwrap();
   if change!="missing"{std::fs::write(&target,if change=="same-byte-replacement"{original_bytes.clone()}else if change=="oversized"{vec![b' ';65537]}else{b"{}".to_vec()}).unwrap();let replacement=std::fs::File::open(&target).unwrap();assert_ne!(onepix_fs_guard::platform::identity(&replacement).unwrap(),original_id);}
   let before=control_snapshot(f.root.parent().unwrap());assert_eq!(f.session().send(&setup_read(&r,&receipt))["type"],"error");assert_eq!(control_snapshot(f.root.parent().unwrap()),before);assert_eq!(std::fs::read(&preserved).unwrap(),original_bytes);if change=="missing"{assert!(!target.exists());}drop(held);
  }
 }
}
#[test]
fn trial_setup_proof_refuses_foreign_guard_and_non_directory_endpoints_without_read_effects(){
 for variant in ["owner","operation","binding","root","path","kind","extra","parent","missing","file","symlink"] {
  let f=Fixture::new();let (r,receipt)=original_trial_setup(&f,&format!("setup-{variant}"));let mut read=setup_read(&r,&receipt);let held=onepix_fs_guard::platform::open_root(&f.root.join("scratch")).unwrap();
  match variant {
   "owner"=>read["guard"]["setup"]["owner"]["action_id"]=json!("foreign"),
   "operation"=>read["guard"]["witness"]["custody"]["operation_id"]=json!(sha(b"foreign")),
   "binding"=>read["guard"]["witness"]["custody"]["binding_sha256"]=json!(sha(b"foreign")),
   "root"=>read["root_identity"]=json!("foreign"),"path"=>read["guard"]["setup"]["path"]=json!("other"),
   "kind"=>read["guard"]["witness"]["kind"]=json!("file-history"),"extra"=>read["guards"]=json!([]),
   "parent"=>read["guard"]["witness"]["parent_identity"]=json!("foreign"),
   _=>{std::fs::rename(f.root.join("scratch"),f.root.join("preserved")).unwrap();if variant=="file"{std::fs::write(f.root.join("scratch"),b"").unwrap();}if variant=="symlink"{std::os::unix::fs::symlink(f.root.join("preserved"),f.root.join("scratch")).unwrap();}}
  }
  let before=(control_snapshot(&f.lease),control_snapshot(&f.root.join(".onepix")));let link=std::fs::read_link(f.root.join("scratch")).ok();assert_eq!(f.session().send(&read)["type"],"error");assert_eq!((control_snapshot(&f.lease),control_snapshot(&f.root.join(".onepix"))),before);assert_eq!(std::fs::read_link(f.root.join("scratch")).ok(),link);drop(held);
 }
}
#[test]
fn ordinary_mkdir_cannot_acquire_trial_setup_custody_by_read_or_reconcile(){
 let f=Fixture::new();let ordinary=f.request("ordinary-mkdir","mkdir","ordinary",None);let receipt=f.mutate(ordinary.clone());assert_eq!(receipt["status"],"committed");assert!(receipt.get("setup_witness").is_none());
 let (setup,completed)=original_trial_setup(&f,"real-setup");let mut forged=setup_read(&setup,&completed);forged["guard"]["witness"]["custody"]["operation_id"]=ordinary["operation_id"].clone();forged["guard"]["witness"]["custody"]["binding_sha256"]=ordinary["binding_sha256"].clone();
 let before=control_snapshot(f.root.parent().unwrap());assert_eq!(f.session().send(&forged)["type"],"error");assert_eq!(control_snapshot(f.root.parent().unwrap()),before);
}


// Isolated real-binary RED: strict current setup decoding must return a terminal denial.
#[test]
fn trial_setup_extra_field_returns_bounded_terminal_denial_without_effects() {
    use std::io::Read;
    use std::os::unix::fs::MetadataExt;
    let f = Fixture::new();
    let (request, receipt) = original_trial_setup(&f, "setup-extra-field-terminal");
    let directory = f.root.join("scratch");
    let held = onepix_fs_guard::platform::open_root(&directory).unwrap();
    let identity = onepix_fs_guard::platform::identity(&held).unwrap();
    let mut frame = setup_read(&request, &receipt);
    assert_eq!(frame["schema_version"], 1);
    frame["guards"] = json!([]);
    let before = control_snapshot(f.root.parent().unwrap());
    let link = std::fs::read_link(&directory).ok();
    let metadata = std::fs::symlink_metadata(&directory).unwrap();
    let mut session = f.session();
    writeln!(session.child.stdin.as_mut().unwrap(), "{frame}").unwrap();
    let mut reply = Vec::new();
    Read::by_ref(&mut session.out).take(129).read_to_end(&mut reply).unwrap();
    assert!(reply.len() <= 128, "denial must fit one bounded protocol frame");
    let mut tail = [0u8; 1];
    assert_eq!(session.out.read(&mut tail).unwrap(), 0, "denial must be terminal");
    let status = session.child.wait().unwrap();
    assert_eq!(status.code(), Some(1), "must exit naturally without a signal");
    assert_eq!(control_snapshot(f.root.parent().unwrap()), before);
    assert_eq!(std::fs::read_link(&directory).ok(), link);
    let after = std::fs::symlink_metadata(&directory).unwrap();
    assert!(after.is_dir());
    assert_eq!((after.dev(), after.ino()), (metadata.dev(), metadata.ino()));
    assert_eq!(onepix_fs_guard::platform::identity(&held).unwrap(), identity);
    assert_eq!(reply.last(), Some(&b'\n'), "strict decode refusal must return a frame");
    assert_eq!(reply.iter().filter(|byte| **byte == b'\n').count(), 1);
    let value: Value = serde_json::from_slice(&reply).unwrap();
    assert_eq!(value, json!({"schema_version":2,"type":"error","code":"denied"}));
}

// Genuine committed bytes precede deliberate negative evidence mutations.
#[test]
fn committed_inline_write_content_refusal_cannot_be_bypassed_by_result_shape() {
    for change in ["missing", "tampered", "oversized", "rebound-null-digest"] {
        for conflict_shape in [false, true] {
            let f = Fixture::new();
            let mut request = f.request(&format!("content-{change}-{conflict_shape}"), "write", "a", None);
            request["text"] = json!("original");
            request["max_bytes"] = json!(8);
            let receipt = f.mutate(request.clone());
            assert_eq!(receipt["status"], "committed");
            let slot = f.operations().join(request["operation_id"].as_str().unwrap());
            let content = slot.join("content.json");
            let original = std::fs::read(&content).unwrap();
            std::fs::rename(&content, slot.join("preserved-content.json")).unwrap();
            if change == "tampered" {
                let mut value: Value = serde_json::from_slice(&original).unwrap();
                value["sha256"] = json!(sha(b"tampered"));
                std::fs::write(&content, serde_json::to_vec(&value).unwrap()).unwrap();
            } else if change == "oversized" {
                let mut oversized = original.clone();
                oversized.resize(65537, b' ');
                std::fs::write(&content, oversized).unwrap();
            } else if change == "rebound-null-digest" {
                // A mutable effect hash must not make an unbound content receipt
                // authoritative when reconcile bypasses a committed result shape.
                let mut value: Value = serde_json::from_slice(&original).unwrap();
                value["sha256"] = Value::Null;
                let changed = serde_json::to_vec(&value).unwrap();
                std::fs::write(&content, &changed).unwrap();
                let effect = slot.join("effect.json");
                let original_effect = std::fs::read(&effect).unwrap();
                std::fs::rename(&effect, slot.join("preserved-effect.json")).unwrap();
                let mut effect_value: Value = serde_json::from_slice(&original_effect).unwrap();
                effect_value["content_sha256"] = json!(sha(&changed));
                std::fs::write(&effect, serde_json::to_vec(&effect_value).unwrap()).unwrap();
            }
            if conflict_shape {
                let mut value: Value = serde_json::from_slice(&std::fs::read(slot.join("result.json")).unwrap()).unwrap();
                value["status"] = json!("conflict");
                value["sha256"] = Value::Null;
                value["byte_count"] = json!(0);
                std::fs::write(slot.join("result.json"), serde_json::to_vec(&value).unwrap()).unwrap();
            }
            let before = control_snapshot(f.root.parent().unwrap());
            for kind in ["lookup", "reconcile", "prepare"] {
                let mut frame = if kind == "prepare" { request.clone() } else { lookup_frame(&request) };
                frame["type"] = json!(kind);
                let reply = f.session().send(&frame);
                assert_ne!(reply["status"], "committed", "{change}/{conflict_shape}/{kind}: {reply}");
                assert_ne!(reply["status"], "exact-effect-proof", "{change}/{conflict_shape}/{kind}: {reply}");
                assert_ne!(reply["type"], "reconcile_ready", "{change}/{conflict_shape}/{kind}: {reply}");
                assert!(reply.get("history_witness").is_none());
                assert!(reply.get("setup_witness").is_none());
                assert_eq!(control_snapshot(f.root.parent().unwrap()), before);
                assert_eq!(std::fs::read(f.root.join("a")).unwrap(), b"original");
                assert_eq!(std::fs::read(slot.join("request-text")).unwrap(), b"original");
                assert_eq!(std::fs::read(slot.join("preserved-content.json")).unwrap(), original);
                if change == "missing" { assert!(!content.exists()); }
            }
        }
    }
}
