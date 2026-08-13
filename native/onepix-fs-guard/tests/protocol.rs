use onepix_fs_guard::protocol::*;
fn i(n: u64, b: &str) -> InputFrame {
    parse_input_line(&format!(r#"{{"frame_sequence":{n},{b}}}"#)).unwrap()
}
#[test]
fn token_ack_is_required_and_mismatch_closes() {
    let mut m = ProtocolMachine::new();
    assert!(matches!(
        m.accept(i(0, r#""type":"hello","protocol_version":"1.0""#)),
        Ok(Action::Emit(_))
    ));
    let digest = "a".repeat(64);
    let a=m.accept(i(1,&format!(r#""type":"publish","project_id":"p","task_id":"t","attempt_id":"a","expected_revision":0,"slot":0,"manifest_sha256":"{digest}""#))).unwrap();
    let Action::AcquireLease { token, .. } = a else {
        panic!()
    };
    assert!(matches!(
        m.accept(i(2, r#""type":"commit""#)),
        Err(GuardError::PendingAction)
    ));
    assert!(matches!(
        m.ack(ActionResult::LeaseAcquired {
            token: token + 1,
            root_identity: "r".into()
        }),
        Err(GuardError::AckMismatch)
    ));
    assert!(matches!(
        m.accept(i(2, r#""type":"commit""#)),
        Err(GuardError::TerminalFrame)
    ));
}
#[test]
fn rejects_duplicate_and_unsafe_paths() {
    assert!(parse_input_line(
        r#"{"frame_sequence":0,"frame_sequence":1,"type":"hello","protocol_version":"1.0"}"#
    )
    .is_err());
    let h = "a".repeat(64);
    for p in [
        "C:/x", "a:b", ".", "..", "CON", "a\\b", "a\0b", "e\u{301}", "é", "\u{1100}", "Ä",
    ] {
        assert!(ArtifactSpec::new(0, p.into(), 0, h.clone()).is_err());
    }
    assert!(ArtifactSpec::new(0, "项目/分镜.json".into(), 0, h).is_ok());
}
#[test]
fn bounded_reader_never_allocates_past_limit() {
    let mut r = BoundedLineReader::new(&b"abcdef"[..], 3);
    assert!(matches!(
        r.next_line(),
        Err(GuardError::InputBudgetExceeded)
    ));
}
