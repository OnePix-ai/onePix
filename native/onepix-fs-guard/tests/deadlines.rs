#![cfg(unix)]

use onepix_fs_guard::deadline::DeadlineWindow;
use std::io::Read;
use std::process::{Command, Stdio};
use std::time::Duration;

#[test]
fn total_and_idle_deadlines_advance_independently() {
    let mut window = DeadlineWindow::new(Duration::from_secs(20), Duration::from_secs(5));
    assert_eq!(
        window.remaining(Duration::ZERO),
        Some(Duration::from_secs(5))
    );
    window.mark_frame(Duration::from_secs(4));
    assert_eq!(
        window.remaining(Duration::from_secs(8)),
        Some(Duration::from_secs(1))
    );
    window.mark_frame(Duration::from_secs(17));
    assert_eq!(
        window.remaining(Duration::from_secs(18)),
        Some(Duration::from_secs(2))
    );
    assert_eq!(window.remaining(Duration::from_secs(20)), None);
}

#[test]
fn publish_child_enforces_its_own_idle_deadline_without_parent_closing_stdin() {
    let lease_root = tempfile_dir("deadline-leases");
    let project_root = tempfile_dir("deadline-project");
    let mut child = Command::new(env!("CARGO_BIN_EXE_onepix-fs-guard"))
        .args(["publish", "--lease-root"])
        .arg(&lease_root)
        .arg("--project-root")
        .arg(&project_root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let _held_stdin = child.stdin.take().unwrap();
    let mut stdout = String::new();
    child
        .stdout
        .take()
        .unwrap()
        .read_to_string(&mut stdout)
        .unwrap();
    let status = child.wait().unwrap();
    assert!(!status.success());
    assert_eq!(stdout.matches("\"type\":\"failed\"").count(), 1);
    assert!(stdout.contains("\"code\":\"TIMEOUT\""));
    std::fs::remove_dir_all(lease_root).unwrap();
    std::fs::remove_dir_all(project_root).unwrap();
}

#[test]
fn lease_child_times_out_and_releases_the_kernel_lock() {
    use onepix_fs_guard::lease::{LeaseError, ProjectLease};
    use std::io::{BufRead, Write};

    let lease_root = tempfile_dir("deadline-lease-release");
    let mut child = Command::new(env!("CARGO_BIN_EXE_onepix-fs-guard"))
        .args(["lease", "--lease-root"])
        .arg(&lease_root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .as_mut()
        .unwrap()
        .write_all(b"{\"frame_sequence\":0,\"type\":\"hello\",\"protocol_version\":\"1.1\"}\n{\"frame_sequence\":1,\"type\":\"lease\",\"project_id\":\"project-a\"}\n")
        .unwrap();
    let mut reader = std::io::BufReader::new(child.stdout.take().unwrap());
    let mut transcript = String::new();
    reader.read_line(&mut transcript).unwrap();
    reader.read_line(&mut transcript).unwrap();
    assert!(matches!(
        ProjectLease::acquire(&lease_root, "project-a"),
        Err(LeaseError::Busy)
    ));
    reader.read_line(&mut transcript).unwrap();
    assert!(!child.wait().unwrap().success());
    assert_eq!(transcript.matches("\"type\":\"failed\"").count(), 1);
    assert!(transcript.contains("\"code\":\"TIMEOUT\""));
    ProjectLease::acquire(&lease_root, "project-a").unwrap();
    std::fs::remove_dir_all(lease_root).unwrap();
}

fn tempfile_dir(label: &str) -> std::path::PathBuf {
    let path = std::env::temp_dir().join(format!(
        "onepix-{label}-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir(&path).unwrap();
    std::fs::canonicalize(path).unwrap()
}
