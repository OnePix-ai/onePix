#![cfg(unix)]

#[path = "fixtures/race_driver.rs"]
mod race_driver;

use onepix_fs_guard::fs_guard::{
    GuardedProjectRoot, PublicationErrorKind, PublicationRequest, PublicationSession,
    INTERNAL_MARKER_NAME, STAGING_PARENT_NAME,
};
use onepix_fs_guard::protocol::{canonical_manifest_sha256, ArtifactSpec};
use sha2::{Digest, Sha256};
use std::os::unix::fs::{symlink, MetadataExt};
use std::path::{Path, PathBuf};
use std::process;
use std::process::{Command, Stdio};
use std::time::{SystemTime, UNIX_EPOCH};

struct TestDir(PathBuf);

impl TestDir {
    fn new(label: &str) -> Self {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path =
            std::env::temp_dir().join(format!("onepix-fs-guard-{label}-{}-{nonce}", process::id()));
        std::fs::create_dir(&path).unwrap();
        Self(std::fs::canonicalize(path).unwrap())
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TestDir {
    fn drop(&mut self) {
        // Preserve the original fixture in this trial-owned temp directory.
    }
}

fn artifact(index: u32, path: &str, bytes: &[u8]) -> ArtifactSpec {
    ArtifactSpec::new(
        index,
        path.to_owned(),
        bytes.len() as u64,
        format!("{:x}", Sha256::digest(bytes)),
    )
    .unwrap()
}

fn request(slot: u8, task_id: &str, artifacts: &[ArtifactSpec]) -> PublicationRequest {
    PublicationRequest {
        protocol_version: "2.0".to_owned(),
        project_id: "project-a".to_owned(),
        task_id: task_id.to_owned(),
        output_owner_task_id: task_id.to_owned(),
        attempt_id: format!("attempt-{slot}"),
        slot,
        manifest_sha256: canonical_manifest_sha256(artifacts),
    }
}

fn publish(
    project: &Path,
    slot: u8,
    task_id: &str,
    entries: &[(&str, &[u8])],
) -> Result<(), onepix_fs_guard::fs_guard::PublicationError> {
    let specs = entries
        .iter()
        .enumerate()
        .map(|(index, (path, bytes))| artifact(index as u32, path, bytes))
        .collect::<Vec<_>>();
    let root = GuardedProjectRoot::open(project)?;
    let mut session = PublicationSession::reserve(root, request(slot, task_id, &specs))?;
    for (spec, (_, bytes)) in specs.iter().zip(entries) {
        session.start_artifact(spec)?;
        for chunk in bytes.chunks(17) {
            session.write_artifact(spec.index, chunk)?;
        }
        session.finish_artifact(spec.index)?;
    }
    session.commit_no_replace().map(|_| ())
}

#[test]
fn complete_tree_is_invisible_until_one_no_replace_commit() {
    let project = TestDir::new("publication-visibility");
    let entries: &[(&str, &[u8])] = &[("分镜/一.txt", b"first"), ("two.bin", b"second")];
    let specs = entries
        .iter()
        .enumerate()
        .map(|(i, (path, bytes))| artifact(i as u32, path, bytes))
        .collect::<Vec<_>>();
    let root = GuardedProjectRoot::open(project.path()).unwrap();
    let mut session = PublicationSession::reserve(root, request(0, "task-a", &specs)).unwrap();

    for (spec, (_, bytes)) in specs.iter().zip(entries) {
        session.start_artifact(spec).unwrap();
        session.write_artifact(spec.index, bytes).unwrap();
        session.finish_artifact(spec.index).unwrap();
    }

    assert!(!project.path().join("onepix-output/task-a/media/task-a").exists());
    let receipt = session.commit_no_replace().unwrap();
    assert_eq!(receipt.attempt_id, "attempt-0");
    assert_eq!(receipt.manifest_sha256, canonical_manifest_sha256(&specs));
    assert_eq!(
        std::fs::read(project.path().join("onepix-output/task-a/media/task-a/分镜/一.txt")).unwrap(),
        b"first"
    );
}

#[test]
fn thirty_two_fixed_slots_are_exclusive_and_never_adopted() {
    let project = TestDir::new("publication-slots");
    let spec = [artifact(0, "x.txt", b"x")];
    let mut sessions = Vec::new();
    for slot in 0..32 {
        let root = GuardedProjectRoot::open(project.path()).unwrap();
        sessions.push(
            PublicationSession::reserve(root, request(slot, &format!("task-{slot}"), &spec))
                .unwrap(),
        );
    }

    let root = GuardedProjectRoot::open(project.path()).unwrap();
    let error = PublicationSession::reserve(root, request(0, "task-33", &spec)).unwrap_err();
    assert_eq!(error.kind(), PublicationErrorKind::CapacityFull);
    assert!(!error.is_retained());
    drop(sessions);

    let root = GuardedProjectRoot::open(project.path()).unwrap();
    assert_eq!(
        PublicationSession::reserve(root, request(0, "restart", &spec))
            .unwrap_err()
            .kind(),
        PublicationErrorKind::CapacityFull
    );
}

#[test]
fn existing_final_entry_is_never_replaced_or_modified() {
    let project = TestDir::new("publication-conflict");
    std::fs::create_dir_all(project.path().join("onepix-output/task-a/media")).unwrap();
    let existing = project.path().join("onepix-output/task-a/media/task-a");
    let before = race_driver::insert_existing_target(&existing, b"user-owned");

    let error = publish(project.path(), 0, "task-a", &[("new.txt", b"new")]).unwrap_err();
    assert_eq!(error.kind(), PublicationErrorKind::TargetExists);
    assert!(error.is_retained());
    assert_eq!(std::fs::metadata(&existing).unwrap().ino(), before);
    assert_eq!(
        std::fs::read(existing.join("owned.txt")).unwrap(),
        b"user-owned"
    );
    assert!(!existing.join("new.txt").exists());
}

#[test]
fn digest_or_identity_mismatch_retains_the_slot_without_cleanup() {
    let project = TestDir::new("publication-retain");
    let bytes = b"expected";
    let spec = [artifact(0, "x.txt", bytes)];
    let root = GuardedProjectRoot::open(project.path()).unwrap();
    let mut session = PublicationSession::reserve(root, request(0, "task-a", &spec)).unwrap();
    session.start_artifact(&spec[0]).unwrap();
    session.write_artifact(0, bytes).unwrap();
    session.finish_artifact(0).unwrap();

    let staged = project
        .path()
        .join("onepix-output")
        .join(STAGING_PARENT_NAME)
        .join("slot-00/x.txt");
    std::fs::write(&staged, b"tampered").unwrap();
    let error = session.commit_no_replace().unwrap_err();
    assert_eq!(error.kind(), PublicationErrorKind::ArtifactMismatch);
    assert!(error.is_retained());
    assert_eq!(std::fs::read(staged).unwrap(), b"tampered");
    assert!(project
        .path()
        .join("onepix-output")
        .join(STAGING_PARENT_NAME)
        .join("slot-00")
        .join(INTERNAL_MARKER_NAME)
        .exists());
}

#[test]
fn marker_content_tamper_and_directory_creation_collision_retain_everything() {
    let project = TestDir::new("publication-marker-tamper");
    let spec = [artifact(0, "dir/x.txt", b"x")];
    let root = GuardedProjectRoot::open(project.path()).unwrap();
    let mut session = PublicationSession::reserve(root, request(0, "task-a", &spec)).unwrap();
    let slot = project
        .path()
        .join("onepix-output")
        .join(STAGING_PARENT_NAME)
        .join("slot-00");
    std::fs::write(slot.join(INTERNAL_MARKER_NAME), b"tampered").unwrap();
    std::fs::write(slot.join("dir"), b"collision").unwrap();
    let error = session.start_artifact(&spec[0]).unwrap_err();
    assert!(error.is_retained());
    assert_eq!(std::fs::read(slot.join("dir")).unwrap(), b"collision");
    assert_eq!(
        std::fs::read(slot.join(INTERNAL_MARKER_NAME)).unwrap(),
        b"tampered"
    );
}

#[test]
fn symlinked_project_and_internal_marker_collisions_fail_closed() {
    let parent = TestDir::new("publication-links");
    let real = parent.path().join("real");
    let linked = parent.path().join("linked");
    std::fs::create_dir(&real).unwrap();
    symlink(&real, &linked).unwrap();
    assert_eq!(
        GuardedProjectRoot::open(&linked).unwrap_err().kind(),
        PublicationErrorKind::InvalidRoot
    );

    let reserved = [artifact(0, INTERNAL_MARKER_NAME, b"x")];
    let root = GuardedProjectRoot::open(&real).unwrap();
    let mut session = PublicationSession::reserve(root, request(0, "task-a", &reserved)).unwrap();
    let error = session.start_artifact(&reserved[0]).unwrap_err();
    assert_eq!(error.kind(), PublicationErrorKind::ReservedPath);
    assert!(error.is_retained());
}

#[test]
fn exact_publish_process_streams_multiple_artifacts_and_commits() {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    use std::io::Write;

    let lease_root = TestDir::new("publish-process-leases");
    let project = TestDir::new("publish-process-project");
    let entries: &[(&str, &[u8])] = &[("a.txt", b"alpha"), ("dir/b.txt", b"beta")];
    let specs = entries
        .iter()
        .enumerate()
        .map(|(i, (path, bytes))| artifact(i as u32, path, bytes))
        .collect::<Vec<_>>();
    let digest = canonical_manifest_sha256(&specs);
    let manifest = serde_json::to_string(&specs).unwrap();
    let frames = format!(
        "{{\"frame_sequence\":0,\"type\":\"hello\",\"protocol_version\":\"2.0\"}}\n\
         {{\"frame_sequence\":1,\"type\":\"publish\",\"project_id\":\"project-a\",\"task_id\":\"task-a\",\"output_owner_task_id\":\"task-a\",\"attempt_id\":\"attempt-a\",\"expected_revision\":1,\"slot\":0,\"manifest_sha256\":\"{digest}\"}}\n\
         {{\"frame_sequence\":2,\"type\":\"manifest\",\"artifacts\":{manifest}}}\n\
         {{\"frame_sequence\":3,\"type\":\"chunk\",\"index\":0,\"chunk_sequence\":0,\"base64\":\"{}\"}}\n\
         {{\"frame_sequence\":4,\"type\":\"chunk\",\"index\":1,\"chunk_sequence\":0,\"base64\":\"{}\"}}\n\
         {{\"frame_sequence\":5,\"type\":\"commit\"}}\n",
        STANDARD.encode(entries[0].1),
        STANDARD.encode(entries[1].1),
    );
    let mut child = Command::new(env!("CARGO_BIN_EXE_onepix-fs-guard"))
        .args(["publish", "--lease-root"])
        .arg(lease_root.path())
        .arg("--project-root")
        .arg(project.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(frames.as_bytes())
        .unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let stdout = String::from_utf8(output.stdout).unwrap();
    assert_eq!(stdout.matches("\"type\":\"committed\"").count(), 1);
    assert_eq!(
        std::fs::read(project.path().join("onepix-output/task-a/media/task-a/dir/b.txt")).unwrap(),
        b"beta"
    );
}

#[test]
fn eof_after_reservation_emits_one_retained_terminal_and_preserves_slot() {
    use std::io::Write;

    let lease_root = TestDir::new("publish-eof-leases");
    let project = TestDir::new("publish-eof-project");
    let spec = [artifact(0, "x.txt", b"")];
    let digest = canonical_manifest_sha256(&spec);
    let frames = format!(
        "{{\"frame_sequence\":0,\"type\":\"hello\",\"protocol_version\":\"2.0\"}}\n\
         {{\"frame_sequence\":1,\"type\":\"publish\",\"project_id\":\"project-a\",\"task_id\":\"task-a\",\"output_owner_task_id\":\"task-a\",\"attempt_id\":\"attempt-a\",\"expected_revision\":1,\"slot\":0,\"manifest_sha256\":\"{digest}\"}}\n\
         {{\"frame_sequence\":2,\"type\":\"manifest\",\"artifacts\":[{{\"index\":0,\"relative_path\":\"x.txt\",\"byte_count\":0,\"sha256\":\"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855\"}}]}}\n"
    );
    let mut child = Command::new(env!("CARGO_BIN_EXE_onepix-fs-guard"))
        .args(["publish", "--lease-root"])
        .arg(lease_root.path())
        .arg("--project-root")
        .arg(project.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(frames.as_bytes())
        .unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(!output.status.success());
    let stdout = String::from_utf8(output.stdout).unwrap();
    assert_eq!(stdout.matches("\"type\":\"retained\"").count(), 1);
    assert!(project
        .path()
        .join("onepix-output")
        .join(STAGING_PARENT_NAME)
        .join("slot-00")
        .exists());
}

#[test]
fn thirty_two_processes_reserve_all_slots_and_process_thirty_three_fails_pre_chunk() {
    use std::io::{BufRead, Write};

    let lease_root = TestDir::new("process-slots-leases");
    let project = TestDir::new("process-slots-project");
    let empty = [artifact(0, "empty.txt", b"")];
    let digest = canonical_manifest_sha256(&empty);
    let manifest = serde_json::to_string(&empty).unwrap();
    let mut children = Vec::new();

    for slot in 0..32_u8 {
        let mut child = Command::new(env!("CARGO_BIN_EXE_onepix-fs-guard"))
            .args(["publish", "--lease-root"])
            .arg(lease_root.path())
            .arg("--project-root")
            .arg(project.path())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let frames = format!(
            "{{\"frame_sequence\":0,\"type\":\"hello\",\"protocol_version\":\"2.0\"}}\n\
             {{\"frame_sequence\":1,\"type\":\"publish\",\"project_id\":\"project-{slot}\",\"task_id\":\"task-{slot}\",\"output_owner_task_id\":\"task-{slot}\",\"attempt_id\":\"attempt-{slot}\",\"expected_revision\":1,\"slot\":{slot},\"manifest_sha256\":\"{digest}\"}}\n\
             {{\"frame_sequence\":2,\"type\":\"manifest\",\"artifacts\":{manifest}}}\n"
        );
        let stdin = child.stdin.as_mut().unwrap();
        stdin.write_all(frames.as_bytes()).unwrap();
        stdin.flush().unwrap();
        let mut reader = std::io::BufReader::new(child.stdout.take().unwrap());
        let mut transcript = String::new();
        for _ in 0..4 {
            reader.read_line(&mut transcript).unwrap();
        }
        assert!(transcript.contains("\"type\":\"artifact-verified\""));
        children.push((child, reader));
    }

    let mut denied = Command::new(env!("CARGO_BIN_EXE_onepix-fs-guard"))
        .args(["publish", "--lease-root"])
        .arg(lease_root.path())
        .arg("--project-root")
        .arg(project.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let frames = format!(
        "{{\"frame_sequence\":0,\"type\":\"hello\",\"protocol_version\":\"2.0\"}}\n\
         {{\"frame_sequence\":1,\"type\":\"publish\",\"project_id\":\"project-33\",\"task_id\":\"task-33\",\"output_owner_task_id\":\"task-33\",\"attempt_id\":\"attempt-33\",\"expected_revision\":1,\"slot\":0,\"manifest_sha256\":\"{digest}\"}}\n\
         {{\"frame_sequence\":2,\"type\":\"manifest\",\"artifacts\":{manifest}}}\n"
    );
    denied
        .stdin
        .take()
        .unwrap()
        .write_all(frames.as_bytes())
        .unwrap();
    let output = denied.wait_with_output().unwrap();
    assert!(!output.status.success());
    let transcript = String::from_utf8(output.stdout).unwrap();
    assert_eq!(transcript.matches("\"type\":\"failed\"").count(), 1);
    assert!(transcript.contains("\"code\":\"CAPACITY_FULL\""));
    assert!(!transcript.contains("\"type\":\"artifact-ready\""));

    for (mut child, _) in children {
        drop(child.stdin.take());
        assert!(!child.wait().unwrap().success());
    }
}

#[test]
fn replacing_any_anchored_directory_or_artifact_type_retains_without_cleanup() {
    for component in ["root", "output", "staging", "slot"] {
        let project = TestDir::new(&format!("replace-{component}"));
        let spec = [artifact(0, "x.txt", b"x")];
        let root = GuardedProjectRoot::open(project.path()).unwrap();
        let mut session = PublicationSession::reserve(root, request(0, "task-a", &spec)).unwrap();
        session.start_artifact(&spec[0]).unwrap();
        session.write_artifact(0, b"x").unwrap();
        session.finish_artifact(0).unwrap();
        let output = project.path().join("onepix-output");
        let staging = output.join(STAGING_PARENT_NAME);
        let slot = staging.join("slot-00");
        let target = match component {
            "root" => project.path().to_path_buf(),
            "output" => output,
            "staging" => staging,
            "slot" => slot,
            _ => unreachable!(),
        };
        let replacement = target.with_extension("replacement");
        std::fs::rename(&target, &replacement).unwrap();
        std::fs::create_dir(&target).unwrap();
        let error = session.commit_no_replace().unwrap_err();
        assert!(error.is_retained(), "{component}");
        assert!(replacement.exists(), "{component}");
    }

    for kind in ["hardlink", "fifo", "symlink", "directory"] {
        let project = TestDir::new(&format!("replace-artifact-{kind}"));
        let spec = [artifact(0, "x.txt", b"x")];
        let root = GuardedProjectRoot::open(project.path()).unwrap();
        let mut session = PublicationSession::reserve(root, request(0, "task-a", &spec)).unwrap();
        session.start_artifact(&spec[0]).unwrap();
        session.write_artifact(0, b"x").unwrap();
        session.finish_artifact(0).unwrap();
        let slot = project
            .path()
            .join("onepix-output")
            .join(STAGING_PARENT_NAME)
            .join("slot-00");
        let artifact_path = slot.join("x.txt");
        std::fs::remove_file(&artifact_path).unwrap();
        match kind {
            "hardlink" => {
                let source = slot.join("source");
                std::fs::write(&source, b"x").unwrap();
                std::fs::hard_link(&source, &artifact_path).unwrap();
            }
            "fifo" => {
                let path = std::ffi::CString::new(artifact_path.to_str().unwrap()).unwrap();
                assert_eq!(unsafe { libc::mkfifo(path.as_ptr(), 0o600) }, 0);
            }
            "symlink" => symlink("missing", &artifact_path).unwrap(),
            "directory" => std::fs::create_dir(&artifact_path).unwrap(),
            _ => unreachable!(),
        }
        let error = session.commit_no_replace().unwrap_err();
        assert!(error.is_retained(), "{kind}");
        assert!(slot.exists(), "{kind}");
    }
}

#[test]
fn abort_after_reservation_is_single_terminal_retained_and_keeps_slot() {
    use std::io::Write;

    let lease_root = TestDir::new("publish-abort-leases");
    let project = TestDir::new("publish-abort-project");
    let spec = [artifact(0, "empty.txt", b"")];
    let digest = canonical_manifest_sha256(&spec);
    let manifest = serde_json::to_string(&spec).unwrap();
    let frames = format!(
        "{{\"frame_sequence\":0,\"type\":\"hello\",\"protocol_version\":\"2.0\"}}\n\
         {{\"frame_sequence\":1,\"type\":\"publish\",\"project_id\":\"project-a\",\"task_id\":\"task-a\",\"output_owner_task_id\":\"task-a\",\"attempt_id\":\"attempt-a\",\"expected_revision\":1,\"slot\":0,\"manifest_sha256\":\"{digest}\"}}\n\
         {{\"frame_sequence\":2,\"type\":\"manifest\",\"artifacts\":{manifest}}}\n\
         {{\"frame_sequence\":3,\"type\":\"abort\"}}\n"
    );
    let mut child = Command::new(env!("CARGO_BIN_EXE_onepix-fs-guard"))
        .args(["publish", "--lease-root"])
        .arg(lease_root.path())
        .arg("--project-root")
        .arg(project.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(frames.as_bytes())
        .unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(!output.status.success());
    let stdout = String::from_utf8(output.stdout).unwrap();
    assert_eq!(stdout.matches("\"type\":\"retained\"").count(), 1);
    assert!(project
        .path()
        .join("onepix-output")
        .join(STAGING_PARENT_NAME)
        .join("slot-00")
        .exists());
}

#[test]
fn adding_a_hardlink_to_original_artifact_is_rejected_and_retained() {
    let project = TestDir::new("publication-hardlink-count");
    let spec = [artifact(0, "x.txt", b"x")];
    let root = GuardedProjectRoot::open(project.path()).unwrap();
    let mut session = PublicationSession::reserve(root, request(0, "task-a", &spec)).unwrap();
    session.start_artifact(&spec[0]).unwrap();
    session.write_artifact(0, b"x").unwrap();
    session.finish_artifact(0).unwrap();
    let slot = project
        .path()
        .join("onepix-output")
        .join(STAGING_PARENT_NAME)
        .join("slot-00");
    std::fs::hard_link(slot.join("x.txt"), slot.join("alias.txt")).unwrap();
    let error = session.commit_no_replace().unwrap_err();
    assert!(error.is_retained());
    assert!(slot.join("alias.txt").exists());
}

#[test]
fn malformed_input_before_and_after_reservation_has_one_sanitized_terminal() {
    use std::io::Write;

    for after_reservation in [false, true] {
        let lease_root = TestDir::new("publish-malformed-leases");
        let project = TestDir::new("publish-malformed-project");
        let spec = [artifact(0, "empty.txt", b"")];
        let digest = canonical_manifest_sha256(&spec);
        let manifest = serde_json::to_string(&spec).unwrap();
        let frames = if after_reservation {
            format!(
                "{{\"frame_sequence\":0,\"type\":\"hello\",\"protocol_version\":\"2.0\"}}\n\
                 {{\"frame_sequence\":1,\"type\":\"publish\",\"project_id\":\"project-a\",\"task_id\":\"task-a\",\"output_owner_task_id\":\"task-a\",\"attempt_id\":\"attempt-a\",\"expected_revision\":1,\"slot\":0,\"manifest_sha256\":\"{digest}\"}}\n\
                 {{\"frame_sequence\":2,\"type\":\"manifest\",\"artifacts\":{manifest}}}\n{{bad}}\n"
            )
        } else {
            "{bad}\n".to_owned()
        };
        let mut child = Command::new(env!("CARGO_BIN_EXE_onepix-fs-guard"))
            .args(["publish", "--lease-root"])
            .arg(lease_root.path())
            .arg("--project-root")
            .arg(project.path())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(frames.as_bytes())
            .unwrap();
        let output = child.wait_with_output().unwrap();
        assert!(!output.status.success());
        let stdout = String::from_utf8(output.stdout).unwrap();
        let terminal = if after_reservation {
            "\"type\":\"retained\""
        } else {
            "\"type\":\"failed\""
        };
        assert_eq!(stdout.matches(terminal).count(), 1);
        assert!(
            !String::from_utf8_lossy(&output.stderr).contains(lease_root.path().to_str().unwrap())
        );
        assert!(!String::from_utf8_lossy(&output.stderr).contains(project.path().to_str().unwrap()));
    }
}

#[test]
fn process_terminal_codes_are_closed_and_phase_appropriate() {
    use std::io::{BufRead, Write};

    let project = TestDir::new("publish-codes-project");
    let leases = TestDir::new("publish-codes-leases");
    let spec = [artifact(0, "empty.txt", b"")];
    let digest = canonical_manifest_sha256(&spec);
    let manifest = serde_json::to_string(&spec).unwrap();
    let frames = |slot: u8, tail: &str| {
        format!(
            "{{\"frame_sequence\":0,\"type\":\"hello\",\"protocol_version\":\"2.0\"}}\n\
             {{\"frame_sequence\":1,\"type\":\"publish\",\"project_id\":\"project-{slot}\",\"task_id\":\"task-{slot}\",\"output_owner_task_id\":\"task-{slot}\",\"attempt_id\":\"attempt-{slot}\",\"expected_revision\":1,\"slot\":{slot},\"manifest_sha256\":\"{digest}\"}}\n\
             {{\"frame_sequence\":2,\"type\":\"manifest\",\"artifacts\":{manifest}}}\n{tail}"
        )
    };
    let mut holder = Command::new(env!("CARGO_BIN_EXE_onepix-fs-guard"))
        .args(["publish", "--lease-root"])
        .arg(leases.path())
        .arg("--project-root")
        .arg(project.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    holder
        .stdin
        .as_mut()
        .unwrap()
        .write_all(frames(0, "").as_bytes())
        .unwrap();
    let mut holder_stdout = std::io::BufReader::new(holder.stdout.take().unwrap());
    let mut holder_transcript = String::new();
    for _ in 0..4 {
        holder_stdout.read_line(&mut holder_transcript).unwrap();
    }
    assert!(holder_transcript.contains("\"type\":\"artifact-verified\""));

    let occupied = frames(0, "").replace("project-0", "project-other");
    let output = run_publish_frames(leases.path(), project.path(), &occupied);
    assert_single_terminal(&output, "failed", "SLOT_OCCUPIED");

    let before = run_publish_frames(leases.path(), project.path(), "{bad}\n");
    assert_single_terminal(&before, "failed", "PROTOCOL");

    drop(holder.stdin.take());
    assert!(!holder.wait().unwrap().success());
}

#[test]
fn process_exact_probe_returns_receipt_without_modifying_the_final_tree() {
    let project = TestDir::new("probe-process-project");
    let leases = TestDir::new("probe-process-leases");
    publish(project.path(), 0, "task-a", &[("result.txt", b"done")]).unwrap();
    let spec = [artifact(0, "result.txt", b"done")];
    let digest = canonical_manifest_sha256(&spec);
    let manifest = serde_json::to_string(&spec).unwrap();
    let probe = format!(
        "{{\"frame_sequence\":0,\"type\":\"hello\",\"protocol_version\":\"2.0\"}}\n\
         {{\"frame_sequence\":1,\"type\":\"publish\",\"project_id\":\"project-a\",\"task_id\":\"task-a\",\"output_owner_task_id\":\"task-a\",\"attempt_id\":\"attempt-0\",\"expected_revision\":1,\"slot\":0,\"manifest_sha256\":\"{digest}\"}}\n\
         {{\"frame_sequence\":2,\"type\":\"probe\",\"artifacts\":{manifest}}}\n"
    );
    let final_root = project.path().join("onepix-output/task-a/media/task-a");
    let before = std::fs::metadata(final_root.join("result.txt"))
        .unwrap()
        .ino();
    let exact = run_publish_frames(leases.path(), project.path(), &probe);
    assert_eq!(
        exact
            .matches("\"type\":\"exact-publication-proof\"")
            .count(),
        1,
        "{exact}"
    );
    assert_eq!(
        std::fs::metadata(final_root.join("result.txt"))
            .unwrap()
            .ino(),
        before
    );

    std::fs::write(final_root.join("extra.txt"), b"keep").unwrap();
    let conflict = run_publish_frames(leases.path(), project.path(), &probe);
    assert_single_terminal(&conflict, "failed", "TARGET_EXISTS");
    assert_eq!(
        std::fs::read(final_root.join("extra.txt")).unwrap(),
        b"keep"
    );
}

fn run_publish_frames(lease_root: &Path, project_root: &Path, frames: &str) -> String {
    use std::io::Write;
    let mut child = Command::new(env!("CARGO_BIN_EXE_onepix-fs-guard"))
        .args(["publish", "--lease-root"])
        .arg(lease_root)
        .arg("--project-root")
        .arg(project_root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(frames.as_bytes())
        .unwrap();
    String::from_utf8(child.wait_with_output().unwrap().stdout).unwrap()
}

fn assert_single_terminal(transcript: &str, kind: &str, code: &str) {
    assert_eq!(
        transcript.matches(&format!("\"type\":\"{kind}\"")).count(),
        1,
        "{transcript}"
    );
    assert!(
        transcript.contains(&format!("\"code\":\"{code}\"")),
        "{transcript}"
    );
}
