use std::io::Write;
use std::process::{Command, Stdio};

fn run(args: &[&str], input: &[u8]) -> std::process::Output {
    let mut child = Command::new(env!("CARGO_BIN_EXE_onepix-fs-guard"))
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(input).unwrap();
    child.wait_with_output().unwrap()
}

#[test]
fn trusted_modes_emit_only_ready_then_fail_closed_without_executor() {
    for args in [&["publish"][..], &["lease"][..]] {
        let output = run(
            args,
            b"{\"frame_sequence\":0,\"type\":\"hello\",\"protocol_version\":\"1.1\"}\n",
        );
        assert!(!output.status.success());
        assert!(output.stdout.is_empty());
        assert!(!String::from_utf8(output.stderr).unwrap().contains("hello"));
    }
}

#[test]
fn invalid_cli_eof_and_malformed_input_are_nonzero() {
    for (args, input) in [
        (&[][..], &b""[..]),
        (&["bad"][..], &b""[..]),
        (&["publish", "x"][..], &b""[..]),
        (&["publish"][..], &b"{bad}\n"[..]),
    ] {
        assert!(!run(args, input).status.success());
    }
}

#[test]
fn publish_requires_exact_named_absolute_roots_without_echoing_them() {
    let secret = "/private/a-path-that-must-never-be-printed";
    for args in [
        vec!["publish", "--lease-root", secret],
        vec![
            "publish",
            "--project-root",
            secret,
            "--lease-root",
            "relative",
        ],
        vec![
            "publish",
            "--lease-root",
            secret,
            "--project-root",
            secret,
            "--extra",
            "x",
        ],
    ] {
        let output = run(&args, b"");
        assert!(!output.status.success());
        assert!(!String::from_utf8_lossy(&output.stdout).contains(secret));
        assert!(!String::from_utf8_lossy(&output.stderr).contains(secret));
    }
}
