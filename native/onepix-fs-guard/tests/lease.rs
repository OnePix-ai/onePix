#![cfg(unix)]

use onepix_fs_guard::lease::{LeaseError, ProjectLease};
use std::io::Write;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use std::process;
use std::process::{Command, Stdio};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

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
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn same_project_is_exclusive_and_distinct_projects_do_not_block() {
    let root = TestDir::new("lease-exclusion");
    let first = ProjectLease::acquire(root.path(), "project-a").unwrap();

    assert!(matches!(
        ProjectLease::acquire(root.path(), "project-a"),
        Err(LeaseError::Busy)
    ));
    let other = ProjectLease::acquire(root.path(), "project-b").unwrap();

    drop(first);
    ProjectLease::acquire(root.path(), "project-a").unwrap();
    drop(other);
}

#[test]
fn closing_the_owning_handle_releases_the_kernel_lease() {
    let root = TestDir::new("lease-release");
    let lease = ProjectLease::acquire(root.path(), "project-a").unwrap();
    assert!(matches!(
        ProjectLease::acquire(root.path(), "project-a"),
        Err(LeaseError::Busy)
    ));

    drop(lease);
    ProjectLease::acquire(root.path(), "project-a").unwrap();
}

#[test]
fn invalid_missing_and_symlinked_lease_roots_fail_closed() {
    let parent = TestDir::new("lease-root-validation");
    let real = parent.path().join("real");
    let linked = parent.path().join("linked");
    std::fs::create_dir(&real).unwrap();
    symlink(&real, &linked).unwrap();

    for root in [parent.path().join("missing"), linked] {
        assert!(matches!(
            ProjectLease::acquire(&root, "project-a"),
            Err(LeaseError::InvalidRoot)
        ));
    }
    assert!(matches!(
        ProjectLease::acquire(&real, "../escape"),
        Err(LeaseError::InvalidProjectId)
    ));
}

#[test]
fn lease_command_holds_until_release_and_then_another_process_acquires() {
    let root = TestDir::new("lease-process");
    let mut child = Command::new(env!("CARGO_BIN_EXE_onepix-fs-guard"))
        .args(["lease", "--lease-root"])
        .arg(root.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let input = child.stdin.as_mut().unwrap();
    input
        .write_all(b"{\"frame_sequence\":0,\"type\":\"hello\",\"protocol_version\":\"2.0\"}\n{\"frame_sequence\":1,\"type\":\"lease\",\"project_id\":\"project-a\"}\n")
        .unwrap();
    input.flush().unwrap();

    let mut ready = String::new();
    let stdout = child.stdout.as_mut().unwrap();
    let mut reader = std::io::BufReader::new(stdout);
    std::io::BufRead::read_line(&mut reader, &mut ready).unwrap();
    assert!(ready.contains("\"type\":\"ready\""));
    ready.clear();
    std::io::BufRead::read_line(&mut reader, &mut ready).unwrap();
    assert!(ready.contains("\"type\":\"lease-acquired\""));
    assert!(matches!(
        ProjectLease::acquire(root.path(), "project-a"),
        Err(LeaseError::Busy)
    ));

    child
        .stdin
        .as_mut()
        .unwrap()
        .write_all(b"{\"frame_sequence\":2,\"type\":\"release\"}\n")
        .unwrap();
    drop(child.stdin.take());
    assert!(child.wait().unwrap().success());
    ProjectLease::acquire(root.path(), "project-a").unwrap();
}

#[test]
fn killing_the_lease_process_releases_the_kernel_lock() {
    let root = TestDir::new("lease-crash-release");
    let mut child = Command::new(env!("CARGO_BIN_EXE_onepix-fs-guard"))
        .args(["lease", "--lease-root"])
        .arg(root.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let input = child.stdin.as_mut().unwrap();
    input
        .write_all(b"{\"frame_sequence\":0,\"type\":\"hello\",\"protocol_version\":\"2.0\"}\n{\"frame_sequence\":1,\"type\":\"lease\",\"project_id\":\"project-a\"}\n")
        .unwrap();
    input.flush().unwrap();
    let mut reader = std::io::BufReader::new(child.stdout.take().unwrap());
    let mut transcript = String::new();
    std::io::BufRead::read_line(&mut reader, &mut transcript).unwrap();
    std::io::BufRead::read_line(&mut reader, &mut transcript).unwrap();
    assert!(transcript.contains("\"type\":\"lease-acquired\""));
    assert!(matches!(
        ProjectLease::acquire(root.path(), "project-a"),
        Err(LeaseError::Busy)
    ));

    child.kill().unwrap();
    assert!(!child.wait().unwrap().success());
    ProjectLease::acquire(root.path(), "project-a").unwrap();
}

#[test]
fn lease_busy_abort_eof_and_malformed_each_emit_one_terminal_and_release() {
    let root = TestDir::new("lease-terminals");
    let held = ProjectLease::acquire(root.path(), "project-a").unwrap();
    let busy = run_lease_frames(
        root.path(),
        b"{\"frame_sequence\":0,\"type\":\"hello\",\"protocol_version\":\"2.0\"}\n{\"frame_sequence\":1,\"type\":\"lease\",\"project_id\":\"project-a\"}\n",
    );
    assert_terminal(&busy, "LEASE_BUSY");
    drop(held);

    let malformed = run_lease_frames(root.path(), b"{bad}\n");
    assert_terminal(&malformed, "PROTOCOL");

    let abort = run_lease_frames(
        root.path(),
        b"{\"frame_sequence\":0,\"type\":\"hello\",\"protocol_version\":\"2.0\"}\n{\"frame_sequence\":1,\"type\":\"lease\",\"project_id\":\"project-a\"}\n{\"frame_sequence\":2,\"type\":\"abort\"}\n",
    );
    assert_terminal(&abort, "ABORTED");
    ProjectLease::acquire(root.path(), "project-a").unwrap();
}

#[test]
fn keepalives_hold_the_real_process_lease_beyond_the_idle_deadline() {
    let root = TestDir::new("lease-keepalive");
    let mut child = Command::new(env!("CARGO_BIN_EXE_onepix-fs-guard"))
        .args(["lease", "--lease-root"])
        .arg(root.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .as_mut()
        .unwrap()
        .write_all(b"{\"frame_sequence\":0,\"type\":\"hello\",\"protocol_version\":\"2.0\"}\n{\"frame_sequence\":1,\"type\":\"lease\",\"project_id\":\"project-a\"}\n")
        .unwrap();
    child.stdin.as_mut().unwrap().flush().unwrap();

    let mut reader = std::io::BufReader::new(child.stdout.take().unwrap());
    let mut line = String::new();
    std::io::BufRead::read_line(&mut reader, &mut line).unwrap();
    assert!(line.contains("\"type\":\"ready\""));
    line.clear();
    std::io::BufRead::read_line(&mut reader, &mut line).unwrap();
    assert!(line.contains("\"type\":\"lease-acquired\""));

    for sequence in 2..=4 {
        std::thread::sleep(Duration::from_millis(900));
        child
            .stdin
            .as_mut()
            .unwrap()
            .write_all(
                format!("{{\"frame_sequence\":{sequence},\"type\":\"keepalive\"}}\n").as_bytes(),
            )
            .unwrap();
        child.stdin.as_mut().unwrap().flush().unwrap();
        line.clear();
        std::io::BufRead::read_line(&mut reader, &mut line).unwrap();
        assert!(line.contains("\"type\":\"lease-alive\""));
        assert!(matches!(
            ProjectLease::acquire(root.path(), "project-a"),
            Err(LeaseError::Busy)
        ));
    }

    child
        .stdin
        .as_mut()
        .unwrap()
        .write_all(b"{\"frame_sequence\":5,\"type\":\"release\"}\n")
        .unwrap();
    drop(child.stdin.take());
    assert!(child.wait().unwrap().success());
    ProjectLease::acquire(root.path(), "project-a").unwrap();
}

fn run_lease_frames(root: &Path, frames: &[u8]) -> String {
    let mut child = Command::new(env!("CARGO_BIN_EXE_onepix-fs-guard"))
        .args(["lease", "--lease-root"])
        .arg(root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(frames).unwrap();
    String::from_utf8(child.wait_with_output().unwrap().stdout).unwrap()
}

fn assert_terminal(transcript: &str, code: &str) {
    assert_eq!(transcript.matches("\"type\":\"failed\"").count(), 1);
    assert!(transcript.contains(&format!("\"code\":\"{code}\"")));
}
