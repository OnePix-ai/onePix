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
    for mode in ["publish", "lease"] {
        let output = run(
            &[mode],
            b"{\"frame_sequence\":0,\"type\":\"hello\",\"protocol_version\":\"1.0\"}\n",
        );
        assert!(!output.status.success());
        assert_eq!(
            String::from_utf8(output.stdout).unwrap(),
            "{\"type\":\"ready\",\"frame_sequence\":0,\"protocol_version\":\"1.0\"}\n"
        );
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
