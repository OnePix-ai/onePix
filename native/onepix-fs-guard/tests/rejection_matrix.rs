use onepix_fs_guard::protocol::*;
use sha2::{Digest, Sha256};

const EMPTY: &str = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
fn f(n: u64, b: &str) -> InputFrame {
    parse_input_line(&format!(r#"{{"frame_sequence":{n},{b}}}"#)).unwrap()
}
fn publish(n: u64, d: &str) -> InputFrame {
    f(
        n,
        &format!(
            r#""type":"publish","project_id":"p","task_id":"t","attempt_id":"a","expected_revision":0,"slot":0,"manifest_sha256":"{d}""#
        ),
    )
}
fn a(i: u32, path: &str, bytes: &[u8]) -> ArtifactSpec {
    ArtifactSpec::new(
        i,
        path.into(),
        bytes.len() as u64,
        format!("{:x}", Sha256::digest(bytes)),
    )
    .unwrap()
}
fn token(x: &Action) -> u64 {
    match x {
        Action::AcquireLease { token, .. }
        | Action::StartArtifact { token, .. }
        | Action::WriteChunk { token, .. }
        | Action::FinishArtifact { token, .. }
        | Action::Commit { token, .. } => *token,
        _ => panic!(),
    }
}
fn manifest_phase(_artifacts: &[ArtifactSpec], digest: &str) -> ProtocolMachine {
    let mut m = ProtocolMachine::new();
    m.accept(f(0, r#""type":"hello","protocol_version":"1.0""#))
        .unwrap();
    let lease = m.accept(publish(1, digest)).unwrap();
    m.ack(ActionResult::LeaseAcquired {
        token: token(&lease),
        root_identity: "r".into(),
    })
    .unwrap();
    m
}
fn assert_closed(m: &mut ProtocolMachine, n: u64) {
    assert!(matches!(
        m.accept(f(n, r#""type":"commit""#)),
        Err(GuardError::TerminalFrame)
    ));
}

#[test]
fn wrong_protocol_and_input_sequence_close() {
    let mut m = ProtocolMachine::new();
    assert!(matches!(
        m.accept(f(0, r#""type":"hello","protocol_version":"2.0""#)),
        Err(GuardError::ProtocolVersion)
    ));
    assert_closed(&mut m, 0);
    let mut m = ProtocolMachine::new();
    assert!(matches!(
        m.accept(f(1, r#""type":"hello","protocol_version":"1.0""#)),
        Err(GuardError::UnexpectedFrame)
    ));
    assert_closed(&mut m, 0);
}
#[test]
fn publish_metadata_ids_slot_and_sha_close() {
    for wire in [
        r#"{"frame_sequence":1,"type":"publish","project_id":"","task_id":"t","attempt_id":"a","expected_revision":0,"slot":0,"manifest_sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}"#,
        r#"{"frame_sequence":1,"type":"publish","project_id":"p","task_id":"t","attempt_id":"a","expected_revision":0,"slot":32,"manifest_sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}"#,
        r#"{"frame_sequence":1,"type":"publish","project_id":"p","task_id":"t","attempt_id":"a","expected_revision":0,"slot":0,"manifest_sha256":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}"#,
    ] {
        let mut m = ProtocolMachine::new();
        m.accept(f(0, r#""type":"hello","protocol_version":"1.0""#))
            .unwrap();
        assert!(matches!(
            m.accept(parse_input_line(wire).unwrap()),
            Err(GuardError::MalformedFrame)
        ));
        assert_closed(&mut m, 1);
    }
}
#[test]
fn manifest_empty_order_count_and_sha_close() {
    let digest = EMPTY.to_string();
    let mut m = manifest_phase(&[], &digest);
    assert!(matches!(
        m.accept(
            parse_input_line(r#"{"frame_sequence":2,"type":"manifest","artifacts":[]}"#).unwrap()
        ),
        Err(GuardError::InvalidManifest)
    ));
    assert_closed(&mut m, 2);
    let bad = format!(
        r#"{{"frame_sequence":2,"type":"manifest","artifacts":[{{"index":1,"relative_path":"a","byte_count":0,"sha256":"{}"}}]}}"#,
        "a".repeat(64)
    );
    let mut m = manifest_phase(&[], &digest);
    assert!(matches!(
        m.accept(parse_input_line(&bad).unwrap()),
        Err(GuardError::InvalidManifest)
    ));
    assert_closed(&mut m, 2);
    let many = (0..=MAX_ARTIFACTS)
        .map(|i| {
            format!(
                r#"{{"index":{i},"relative_path":"a{i}","byte_count":0,"sha256":"{}"}}"#,
                "a".repeat(64)
            )
        })
        .collect::<Vec<_>>()
        .join(",");
    let mut m = manifest_phase(&[], &digest);
    assert!(matches!(
        m.accept(
            parse_input_line(&format!(
                r#"{{"frame_sequence":2,"type":"manifest","artifacts":[{many}]}}"#
            ))
            .unwrap()
        ),
        Err(GuardError::InvalidManifest)
    ));
    assert_closed(&mut m, 2);
}
#[test]
fn manifest_digest_case_collision_and_path_alias_close() {
    let x = [a(0, "A.txt", b""), a(1, "a.txt", b"")];
    let mut m = manifest_phase(&x, &canonical_manifest_sha256(&x));
    let wire = r#"{"frame_sequence":2,"type":"manifest","artifacts":[{"index":0,"relative_path":"a","byte_count":0,"sha256":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}]}"#;
    assert!(matches!(
        m.accept(parse_input_line(wire).unwrap()),
        Err(GuardError::InvalidManifest)
    ));
    assert_closed(&mut m, 2);
    let mut m = manifest_phase(&x, &canonical_manifest_sha256(&x));
    assert!(matches!(
        m.accept(f(
            2,
            &format!(
                r#""type":"manifest","artifacts":{}"#,
                serde_json::to_string(&x).unwrap()
            )
        )),
        Err(GuardError::InvalidManifest)
    ));
    assert_closed(&mut m, 2);
}
#[test]
fn publication_exact_limit_is_accepted_and_plus_one_and_u64_overflow_close() {
    let exact = [ArtifactSpec::new(0, "a".into(), MAX_PUBLICATION_BYTES, EMPTY.into()).unwrap()];
    let mut m = manifest_phase(&exact, &canonical_manifest_sha256(&exact));
    assert!(matches!(
        m.accept(f(
            2,
            &format!(
                r#""type":"manifest","artifacts":{}"#,
                serde_json::to_string(&exact).unwrap()
            )
        )),
        Ok(Action::StartArtifact { .. })
    ));
    let plus = [ArtifactSpec::new(0, "a".into(), MAX_PUBLICATION_BYTES + 1, EMPTY.into()).unwrap()];
    let mut m = manifest_phase(&plus, "a".repeat(64).as_str());
    assert!(matches!(
        m.accept(f(
            2,
            &format!(
                r#""type":"manifest","artifacts":{}"#,
                serde_json::to_string(&plus).unwrap()
            )
        )),
        Err(GuardError::PublicationTooLarge)
    ));
    assert_closed(&mut m, 2);
    let overflow = [
        ArtifactSpec::new(0, "a".into(), u64::MAX, EMPTY.into()).unwrap(),
        ArtifactSpec::new(1, "b".into(), 1, EMPTY.into()).unwrap(),
    ];
    let mut m = manifest_phase(&overflow, "a".repeat(64).as_str());
    assert!(matches!(
        m.accept(f(
            2,
            &format!(
                r#""type":"manifest","artifacts":{}"#,
                serde_json::to_string(&overflow).unwrap()
            )
        )),
        Err(GuardError::PublicationTooLarge)
    ));
    assert_closed(&mut m, 2);
}
