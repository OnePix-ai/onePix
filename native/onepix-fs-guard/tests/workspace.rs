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
        json!({"schema_version":2,"type":"prepare","lease_id":"project-a","operation_id":sha(id.as_bytes()),"binding_sha256":sha(format!("binding-{id}").as_bytes()),"root_identity":identity,"operation":op,"path":path,"expected_sha256":digest})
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
        std::fs::read(f.root.join(format!(
            ".onepix/workspace-operations-v2/{}/old",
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
        &std::fs::read(f.root.join(format!(
            ".onepix/workspace-operations-v2/{}/result.json",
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
        std::fs::read(f.root.join(format!(
            ".onepix/workspace-operations-v2/{}/old",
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
    let stage = f.root.join(format!(
        ".onepix/workspace-operations-v2/{}/new",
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
    let file = f.root.join(format!(
        ".onepix/workspace-operations-v2/{}/result.json",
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
            f.root.join(format!(
                ".onepix/workspace-operations-v2/{}/result.json",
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
    let slot = f.root.join(format!(
        ".onepix/workspace-operations-v2/{}",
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
    let mut session = f.session();
    writeln!(session.child.stdin.as_mut().unwrap(), "{invalid}").unwrap();
    let mut line = String::new();
    assert_eq!(session.out.read_line(&mut line).unwrap(), 0);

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
        assert!(!f.root.join(".onepix/workspace-operations-v2").join(r["operation_id"].as_str().unwrap()).join("effect.json").exists());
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
 assert_eq!(f.session().send(&request)["status"],"retained");assert!(!f.root.join("new.txt").exists());assert!(!f.root.join(".onepix/workspace-operations-v2").exists());assert_eq!(std::fs::read(original.join("partial")).unwrap(),b"unknown original");
}

#[test]
fn reconcile_waits_for_original_lease_admission_before_durability_effect(){
 let f=Fixture::new();let mut r=f.request("reconcile-admission","write","note.txt",None);r["text"]=json!("original");
 assert_eq!(f.mutate(r.clone())["status"],"committed");
 let mut recovery=lookup_frame(&r);recovery["type"]=json!("reconcile");
 let proof=f.root.join(".onepix/workspace-operations-v2").join(r["operation_id"].as_str().unwrap()).join("reconciled.json");
 {let mut s=f.session();assert_eq!(s.send(&recovery)["type"],"reconcile_ready");assert!(!proof.exists());}
 assert!(!proof.exists());
 let mut s=f.session();assert_eq!(s.send(&recovery)["type"],"reconcile_ready");
 let mut complete=commit(&r);complete["type"]=json!("complete_reconcile");
 assert_eq!(s.send(&complete)["status"],"committed");assert!(proof.exists());
}

#[test]
fn original_reconciled_trash_can_be_restored_without_replacing_retained_result(){
 let f=Fixture::new();std::fs::write(f.root.join("note.txt"),b"original").unwrap();let r=f.request("trash-response-lost","trash","note.txt",Some(&sha(b"original")));
 let receipt=f.mutate(r.clone());assert_eq!(receipt["status"],"committed");
 let slot=f.root.join(".onepix/workspace-operations-v2").join(r["operation_id"].as_str().unwrap());
 let mut retained=receipt;retained["status"]=json!("retained");let original=serde_json::to_vec(&retained).unwrap();std::fs::write(slot.join("result.json"),&original).unwrap();
 {let mut s=f.session();let mut recovery=lookup_frame(&r);recovery["type"]=json!("reconcile");assert_eq!(s.send(&recovery)["type"],"reconcile_ready");let mut complete=commit(&r);complete["type"]=json!("complete_reconcile");assert_eq!(s.send(&complete)["status"],"committed");}
 let mut restore=f.request("restore-reconciled","restore","note.txt",Some(&sha(b"original")));restore["destination"]=json!("returned.txt");restore["trash_operation_id"]=r["operation_id"].clone();
 assert_eq!(f.mutate(restore)["status"],"committed");assert_eq!(std::fs::read(slot.join("result.json")).unwrap(),original);assert_eq!(std::fs::read(f.root.join("returned.txt")).unwrap(),b"original");
}
