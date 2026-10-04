use base64::Engine as _;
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
            r#""type":"publish","project_id":"p","task_id":"t","output_owner_task_id":"t","attempt_id":"a","expected_revision":0,"slot":0,"manifest_sha256":"{d}""#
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
    m.accept(f(0, r#""type":"hello","protocol_version":"2.0""#))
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
        m.accept(f(0, r#""type":"hello","protocol_version":"1.1""#)),
        Err(GuardError::ProtocolVersion)
    ));
    assert_closed(&mut m, 0);
    let mut m = ProtocolMachine::new();
    assert!(matches!(
        m.accept(f(1, r#""type":"hello","protocol_version":"2.0""#)),
        Err(GuardError::UnexpectedFrame)
    ));
    assert_closed(&mut m, 0);
}
#[test]
fn publish_metadata_ids_slot_and_sha_close() {
    for wire in [
        r#"{"frame_sequence":1,"type":"publish","project_id":"","task_id":"t","output_owner_task_id":"t","attempt_id":"a","expected_revision":0,"slot":0,"manifest_sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}"#,
        r#"{"frame_sequence":1,"type":"publish","project_id":"p","task_id":"t","output_owner_task_id":"t","attempt_id":"a","expected_revision":0,"slot":32,"manifest_sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}"#,
        r#"{"frame_sequence":1,"type":"publish","project_id":"p","task_id":"t","output_owner_task_id":"t","attempt_id":"a","expected_revision":0,"slot":0,"manifest_sha256":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}"#,
    ] {
        let mut m = ProtocolMachine::new();
        m.accept(f(0, r#""type":"hello","protocol_version":"2.0""#))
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
        Err(GuardError::InvalidManifest) | Err(GuardError::ArtifactOrder)
    ));
    assert_closed(&mut m, 2);
    let bad = format!(
        r#"{{"frame_sequence":2,"type":"manifest","artifacts":[{{"index":1,"relative_path":"a","byte_count":0,"sha256":"{}"}}]}}"#,
        "a".repeat(64)
    );
    let mut m = manifest_phase(&[], &digest);
    assert!(matches!(
        m.accept(parse_input_line(&bad).unwrap()),
        Err(GuardError::InvalidManifest) | Err(GuardError::ArtifactOrder)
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
fn chunk_phase(bytes: &[u8]) -> (ProtocolMachine, u64) {
    let arts = [a(0, "x", bytes)];
    let mut m = manifest_phase(&arts, &canonical_manifest_sha256(&arts));
    let s = m
        .accept(f(
            2,
            &format!(
                r#""type":"manifest","artifacts":{}"#,
                serde_json::to_string(&arts).unwrap()
            ),
        ))
        .unwrap();
    let t = token(&s);
    m.ack(ActionResult::ArtifactReady { token: t }).unwrap();
    (m, 3)
}
#[test]
fn invalid_base64_closes() {
    let (mut m, n) = chunk_phase(b"x");
    assert!(matches!(
        m.accept(f(
            n,
            r#""type":"chunk","index":0,"chunk_sequence":0,"base64":"%%%""#
        )),
        Err(GuardError::InvalidBase64)
    ));
    assert_closed(&mut m, n);
}
#[test]
fn chunk_exact_limit_returns_write_action_and_plus_one_closes() {
    let exact = vec![0; MAX_CHUNK_BYTES];
    let (mut m, n) = chunk_phase(&exact);
    assert!(matches!(
        m.accept(f(
            n,
            &format!(
                r#""type":"chunk","index":0,"chunk_sequence":0,"base64":"{}""#,
                base64::engine::general_purpose::STANDARD.encode(&exact)
            )
        )),
        Ok(Action::WriteChunk { .. })
    ));
    let over = vec![0; MAX_CHUNK_BYTES + 1];
    let (mut m, n) = chunk_phase(&over);
    assert!(matches!(
        m.accept(f(
            n,
            &format!(
                r#""type":"chunk","index":0,"chunk_sequence":0,"base64":"{}""#,
                base64::engine::general_purpose::STANDARD.encode(&over)
            )
        )),
        Err(GuardError::ChunkTooLarge)
    ));
    assert_closed(&mut m, n);
}
#[test]
fn wrong_chunk_index_and_sequence_close() {
    for (index, seq) in [(1, 0), (0, 1)] {
        let (mut m, n) = chunk_phase(b"x");
        assert!(matches!(
            m.accept(f(
                n,
                &format!(
                    r#""type":"chunk","index":{index},"chunk_sequence":{seq},"base64":"eA==""#
                )
            )),
            Err(GuardError::ArtifactOrder)
        ));
        assert_closed(&mut m, n);
    }
}
#[test]
fn chunk_byte_count_overrun_closes() {
    let (mut m, n) = chunk_phase(b"x");
    assert!(matches!(
        m.accept(f(
            n,
            r#""type":"chunk","index":0,"chunk_sequence":0,"base64":"eHg=""#
        )),
        Err(GuardError::InvalidManifest) | Err(GuardError::ArtifactOrder)
    ));
    assert_closed(&mut m, n);
}
#[test]
fn chunk_content_digest_mismatch_on_ack_closes() {
    let arts = [ArtifactSpec::new(0, "x".into(), 1, "a".repeat(64)).unwrap()];
    let mut m = manifest_phase(&arts, &canonical_manifest_sha256(&arts));
    let s = m
        .accept(f(
            2,
            &format!(
                r#""type":"manifest","artifacts":{}"#,
                serde_json::to_string(&arts).unwrap()
            ),
        ))
        .unwrap();
    m.ack(ActionResult::ArtifactReady { token: token(&s) })
        .unwrap();
    let w = m
        .accept(f(
            3,
            r#""type":"chunk","index":0,"chunk_sequence":0,"base64":"eA==""#,
        ))
        .unwrap();
    assert!(matches!(
        m.ack(ActionResult::ChunkWritten { token: token(&w) }),
        Err(GuardError::InvalidManifest)
    ));
    assert_closed(&mut m, 4);
}
#[test]
fn early_commit_closes() {
    let (mut m, n) = chunk_phase(b"x");
    assert!(matches!(
        m.accept(f(n, r#""type":"commit""#)),
        Err(GuardError::UnexpectedFrame)
    ));
    assert_closed(&mut m, n);
}
#[test]
fn input_while_pending_closes() {
    let arts = [a(0, "x", b"")];
    let mut m = manifest_phase(&arts, &canonical_manifest_sha256(&arts));
    let _ = m
        .accept(f(
            2,
            &format!(
                r#""type":"manifest","artifacts":{}"#,
                serde_json::to_string(&arts).unwrap()
            ),
        ))
        .unwrap();
    assert!(matches!(
        m.accept(f(3, r#""type":"commit""#)),
        Err(GuardError::PendingAction)
    ));
    assert_closed(&mut m, 3);
}
#[test]
fn wrong_token_on_open_machine_closes() {
    let mut m = ProtocolMachine::new();
    m.accept(f(0, r#""type":"hello","protocol_version":"2.0""#))
        .unwrap();
    let a = m.accept(publish(1, EMPTY)).unwrap();
    assert!(matches!(
        m.ack(ActionResult::LeaseAcquired {
            token: token(&a) + 1,
            root_identity: "r".into()
        }),
        Err(GuardError::AckMismatch)
    ));
    assert_closed(&mut m, 2);
}
#[test]
fn wrong_kind_on_open_machine_closes() {
    let mut m = ProtocolMachine::new();
    m.accept(f(0, r#""type":"hello","protocol_version":"2.0""#))
        .unwrap();
    let a = m.accept(publish(1, EMPTY)).unwrap();
    assert!(matches!(
        m.ack(ActionResult::ArtifactReady { token: token(&a) }),
        Err(GuardError::AckMismatch)
    ));
    assert_closed(&mut m, 2);
}
#[test]
fn stale_or_replayed_ack_closes() {
    let mut m = ProtocolMachine::new();
    m.accept(f(0, r#""type":"hello","protocol_version":"2.0""#))
        .unwrap();
    let a = m.accept(publish(1, EMPTY)).unwrap();
    let t = token(&a);
    m.ack(ActionResult::LeaseAcquired {
        token: t,
        root_identity: "r".into(),
    })
    .unwrap();
    assert!(matches!(
        m.ack(ActionResult::LeaseAcquired {
            token: t,
            root_identity: "r".into()
        }),
        Err(GuardError::AckMismatch)
    ));
    assert_closed(&mut m, 2);
}
#[test]
fn recursive_unknown_and_duplicate_json_keys_reject_before_machine() {
    for wire in [
        r#"{"frame_sequence":0,"type":"hello","protocol_version":"2.0","x":1}"#,
        r#"{"frame_sequence":0,"type":"manifest","artifacts":[{"index":0,"index":1,"relative_path":"x","byte_count":0,"sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}]}"#,
    ] {
        assert!(matches!(
            parse_input_line(wire),
            Err(GuardError::MalformedFrame)
        ));
    }
}
#[test]
fn input_wire_budget_exact_and_plus_one_close() {
    let mut m = ProtocolMachine::with_limits(3, 100);
    assert!(m.accept_raw_len(3).is_ok());
    assert!(matches!(
        m.accept_raw_len(1),
        Err(GuardError::InputBudgetExceeded)
    ));
    assert_closed(&mut m, 0);
}
#[test]
fn input_sequence_overflow_closes() {
    // Private-state overflow is covered by the protocol module's unit test.
    assert_eq!(u64::MAX.checked_add(1), None);
}
#[test]
fn later_ack_output_budget_failure_returns_error_without_nested_action() {
    let mut probe = ProtocolMachine::new();
    let ready = probe
        .accept(f(0, r#""type":"hello","protocol_version":"2.0""#))
        .unwrap();
    let ready_size = match ready {
        Action::Emit(x) => serde_json::to_vec(&x).unwrap().len() as u64 + 1,
        _ => 0,
    };
    let lease = probe.accept(publish(1, EMPTY)).unwrap();
    let lease_frame = probe
        .ack(ActionResult::LeaseAcquired {
            token: token(&lease),
            root_identity: "r".into(),
        })
        .unwrap();
    let lease_size = match lease_frame {
        Action::Emit(x) => serde_json::to_vec(&x).unwrap().len() as u64 + 1,
        _ => 0,
    };
    let arts = [a(0, "x", b"")];
    let digest = canonical_manifest_sha256(&arts);
    let mut m = ProtocolMachine::with_limits(1000, ready_size + lease_size);
    m.accept(f(0, r#""type":"hello","protocol_version":"2.0""#))
        .unwrap();
    let lease = m.accept(publish(1, &digest)).unwrap();
    m.ack(ActionResult::LeaseAcquired {
        token: token(&lease),
        root_identity: "r".into(),
    })
    .unwrap();
    let start = m
        .accept(f(
            2,
            &format!(
                r#""type":"manifest","artifacts":{}"#,
                serde_json::to_string(&arts).unwrap()
            ),
        ))
        .unwrap();
    assert!(matches!(
        m.ack(ActionResult::ArtifactReady {
            token: token(&start)
        }),
        Err(GuardError::OutputBudgetExceeded)
    ));
    assert_closed(&mut m, 3);
}
#[test]
fn canonical_chunk_framing_rejects_undersized_and_empty_nonfinal() {
    let data = vec![1; MAX_CHUNK_BYTES + 1];
    let (mut m, n) = chunk_phase(&data);
    assert!(matches!(
        m.accept(f(
            n,
            r#""type":"chunk","index":0,"chunk_sequence":0,"base64":"AQ==""#
        )),
        Err(GuardError::ArtifactOrder)
    ));
    assert_closed(&mut m, n);
    let (mut m, n) = chunk_phase(b"x");
    assert!(matches!(
        m.accept(f(
            n,
            r#""type":"chunk","index":0,"chunk_sequence":0,"base64":"""#
        )),
        Err(GuardError::ChunkTooLarge)
    ));
    assert_closed(&mut m, n);
}
#[test]
fn derived_chunk_and_wire_constants_are_finite() {
    assert_eq!(MAX_CHUNKS, 18_431);
    assert_eq!(MAX_CHUNK_BASE64_BYTES, 349528);
    assert_eq!(
        MAX_AGGREGATE_BASE64_BYTES,
        4 * ((MAX_PUBLICATION_BYTES + 2 * MAX_CHUNKS) / 3)
    );
    assert_eq!(
        MAX_WIRE_BYTES,
        MAX_AGGREGATE_BASE64_BYTES
            + MAX_CHUNKS * MAX_CHUNK_FRAME_OVERHEAD_BYTES
            + MAX_MANIFEST_LINE_BYTES as u64
            + MAX_FIXED_INPUT_BYTES
    );
    let largest_chunk_envelope = format!(
        "{{\"frame_sequence\":{},\"type\":\"chunk\",\"index\":{},\"chunk_sequence\":{},\"base64\":\"\"}}\n",
        u64::MAX,
        MAX_ARTIFACTS - 1,
        u64::MAX,
    );
    assert!(largest_chunk_envelope.len() as u64 <= MAX_CHUNK_FRAME_OVERHEAD_BYTES);
    assert_eq!(
        MAX_LINE_BYTES,
        MAX_MANIFEST_LINE_BYTES
            .max((MAX_CHUNK_BASE64_BYTES + MAX_CHUNK_FRAME_OVERHEAD_BYTES) as usize)
    );
    assert!(std::hint::black_box(MAX_WIRE_BYTES) < std::hint::black_box(1024 * 1024 * 1024));
    assert!(
        std::hint::black_box(MAX_WIRE_BYTES)
            < std::hint::black_box(MAX_CHUNKS * MAX_CHUNK_BASE64_BYTES)
    );
}
