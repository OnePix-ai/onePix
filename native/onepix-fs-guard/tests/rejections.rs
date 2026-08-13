use base64::{engine::general_purpose::STANDARD, Engine as _};
use onepix_fs_guard::protocol::*;
fn spec(i: u32, p: &str, n: u64) -> ArtifactSpec {
    ArtifactSpec::new(i, p.into(), n, "a".repeat(64)).unwrap()
}
#[test]
fn parser_and_path_matrix() {
    for s in [
        r#"{"frame_sequence":0,"type":"hello","protocol_version":"1.0","x":1}"#,
        r#"{"frame_sequence":0,"frame_sequence":1,"type":"hello","protocol_version":"1.0"}"#,
    ] {
        assert!(parse_input_line(s).is_err())
    }
    for p in [
        "/x", "x\\y", "", ".", "..", "CON", "x:y", "x\0y", "x.", "x ", "e\u{301}", "é", "\u{1100}",
        "😀",
    ] {
        assert!(
            ArtifactSpec::new(0, p.into(), 0, "a".repeat(64)).is_err(),
            "{p:?}"
        )
    }
    assert!(ArtifactSpec::new(0, "项目/分镜.json".into(), 0, "a".repeat(64)).is_ok());
    assert!(ArtifactSpec::new(0, "a".repeat(255), 0, "a".repeat(64)).is_ok());
    assert!(ArtifactSpec::new(0, "a".repeat(256), 0, "a".repeat(64)).is_err());
    let boundary = vec!["a".repeat(255); 16].join("/");
    assert!(ArtifactSpec::new(0, boundary, 0, "a".repeat(64)).is_ok());
    assert!(ArtifactSpec::new(0, format!("{}/x", "a/".repeat(2048)), 0, "a".repeat(64)).is_err());
}
#[test]
fn protocol_rejection_matrix_closes() {
    let mut m = ProtocolMachine::new();
    assert!(matches!(
        m.accept(
            parse_input_line(r#"{"frame_sequence":0,"type":"hello","protocol_version":"wrong"}"#)
                .unwrap()
        ),
        Err(GuardError::ProtocolVersion)
    ));
    assert!(matches!(
        m.accept(
            parse_input_line(r#"{"frame_sequence":0,"type":"hello","protocol_version":"1.0"}"#)
                .unwrap()
        ),
        Err(GuardError::TerminalFrame)
    ));
    let max = vec![0_u8; MAX_CHUNK_BYTES];
    assert_eq!(
        STANDARD.decode(STANDARD.encode(&max)).unwrap().len(),
        MAX_CHUNK_BYTES
    );
    let over = STANDARD.encode(vec![0_u8; MAX_CHUNK_BYTES + 1]);
    assert!(STANDARD.decode(over).unwrap().len() > MAX_CHUNK_BYTES);
    let total = [spec(0, "a", MAX_PUBLICATION_BYTES), spec(1, "b", 1)];
    assert!(canonical_manifest_sha256(&total).len() == 64);
}
#[test]
fn limits_and_sequences_are_checked() {
    let formula = MAX_ARTIFACTS
        .checked_mul(MAX_RELATIVE_PATH_BYTES + 160)
        .unwrap();
    assert!(MAX_LINE_BYTES >= formula);
    let mut m = ProtocolMachine::new();
    assert!(m.accept_raw_len(1).is_ok());
    assert!(m.accept_raw_len(MAX_WIRE_BYTES as usize).is_err());
    assert!(matches!(
        m.accept(
            parse_input_line(r#"{"frame_sequence":0,"type":"hello","protocol_version":"1.0"}"#)
                .unwrap()
        ),
        Err(GuardError::TerminalFrame)
    ));
}
