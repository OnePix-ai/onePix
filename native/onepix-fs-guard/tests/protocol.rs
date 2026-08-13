use onepix_fs_guard::protocol::{
    parse_input_line, Action, ArtifactSpec, GuardError, InputFrame, OutputFrame, ProtocolMachine,
    MAX_ARTIFACTS, MAX_CHUNK_BYTES,
};

fn frame(sequence: u64, body: &str) -> String {
    format!(r#"{{"frame_sequence":{sequence},{body}}}"#)
}

fn hello(sequence: u64) -> InputFrame {
    parse_input_line(&frame(
        sequence,
        r#""type":"hello","protocol_version":"1.0""#,
    ))
    .unwrap()
}

fn publish(sequence: u64) -> InputFrame {
    parse_input_line(&frame(sequence, r#""type":"publish","project_id":"project-1","task_id":"task-1","attempt_id":"attempt-1","expected_revision":7,"slot":3,"manifest_sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa""#)).unwrap()
}

fn manifest(sequence: u64, artifacts: &str) -> InputFrame {
    parse_input_line(&frame(
        sequence,
        &format!(r#""type":"manifest","artifacts":{artifacts}"#),
    ))
    .unwrap()
}

fn chunk(sequence: u64, index: u32, chunk_sequence: u64, data: &str) -> InputFrame {
    parse_input_line(&frame(
        sequence,
        &format!(
            r#""type":"chunk","index":{index},"chunk_sequence":{chunk_sequence},"base64":"{data}""#
        ),
    ))
    .unwrap()
}

fn commit(sequence: u64) -> InputFrame {
    parse_input_line(&frame(sequence, r#""type":"commit""#)).unwrap()
}

fn artifact(index: u32, path: &str, byte_count: u64, sha256: &str) -> String {
    format!(
        r#"{{"index":{index},"relative_path":"{path}","byte_count":{byte_count},"sha256":"{sha256}"}}"#
    )
}

#[test]
fn accepts_only_the_publish_sequence_and_binds_the_committed_receipt() {
    let digest = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    let mut machine = ProtocolMachine::new();
    let steps = [
        (
            hello(0),
            Action::Output(OutputFrame::Ready {
                protocol_version: "1.0".into(),
            }),
        ),
        (
            publish(1),
            Action::Output(OutputFrame::LeaseAcquired {
                root_identity: "pending".into(),
            }),
        ),
        (
            manifest(2, &format!("[{}]", artifact(0, "report.txt", 3, digest))),
            Action::Output(OutputFrame::ArtifactReady { index: 0 }),
        ),
        (
            chunk(3, 0, 0, "YWJj"),
            Action::Output(OutputFrame::ArtifactVerified { index: 0 }),
        ),
        (
            commit(4),
            Action::Output(OutputFrame::Committed {
                attempt_id: "attempt-1".into(),
                manifest_sha256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
                    .into(),
            }),
        ),
    ];

    for (input, expected) in steps {
        assert_eq!(machine.accept(input).unwrap(), expected);
    }
}

#[test]
fn rejects_unrecognized_and_duplicate_frame_keys_before_the_state_machine() {
    for line in [
        r#"{"frame_sequence":0,"type":"hello","protocol_version":"1.0","surprise":true}"#,
        r#"{"frame_sequence":0,"frame_sequence":1,"type":"hello","protocol_version":"1.0"}"#,
    ] {
        assert!(matches!(
            parse_input_line(line),
            Err(GuardError::MalformedFrame)
        ));
    }
}

#[test]
fn rejects_wrong_protocol_and_out_of_order_or_duplicate_terminal_frames() {
    let mut machine = ProtocolMachine::new();
    let wrong = parse_input_line(r#"{"frame_sequence":0,"type":"hello","protocol_version":"1.1"}"#)
        .unwrap();
    assert!(matches!(
        machine.accept(wrong),
        Err(GuardError::ProtocolVersion)
    ));

    let mut machine = ProtocolMachine::new();
    assert!(matches!(
        machine.accept(publish(0)),
        Err(GuardError::UnexpectedFrame)
    ));
    let mut machine = ProtocolMachine::new();
    machine.accept(hello(0)).unwrap();
    machine.accept(publish(1)).unwrap();
    let digest = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
    machine
        .accept(manifest(
            2,
            &format!("[{}]", artifact(0, "report.txt", 0, digest)),
        ))
        .unwrap();
    machine.accept(chunk(3, 0, 0, "")).unwrap();
    machine.accept(commit(4)).unwrap();
    assert!(matches!(
        machine.accept(commit(5)),
        Err(GuardError::TerminalFrame)
    ));
}

#[test]
fn rejects_unsafe_relative_paths_and_manifest_order_changes() {
    let hash = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    for path in [
        "/absolute",
        r"back\\slash",
        "",
        ".",
        "..",
        "dir//file",
        "dir/./file",
        "dir/../file",
        "CON.txt",
    ] {
        assert!(
            ArtifactSpec::new(0, path.into(), 1, hash.into()).is_err(),
            "{path}"
        );
    }
    let long_segment = "a".repeat(256);
    assert!(ArtifactSpec::new(0, long_segment, 1, hash.into()).is_err());
    let long_path = "a".repeat(4097);
    assert!(ArtifactSpec::new(0, long_path, 1, hash.into()).is_err());

    let mut machine = ProtocolMachine::new();
    machine.accept(hello(0)).unwrap();
    machine.accept(publish(1)).unwrap();
    let changed_order = manifest(2, &format!("[{}]", artifact(1, "report.txt", 3, hash)));
    assert!(matches!(
        machine.accept(changed_order),
        Err(GuardError::InvalidManifest)
    ));
}

#[test]
fn rejects_oversized_or_invalid_chunks_and_reordered_chunk_indexes() {
    let hash = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    let prepared_machine = || {
        let mut machine = ProtocolMachine::new();
        machine.accept(hello(0)).unwrap();
        machine.accept(publish(1)).unwrap();
        machine
            .accept(manifest(
                2,
                &format!("[{}]", artifact(0, "report.txt", 3, hash)),
            ))
            .unwrap();
        machine
    };
    assert!(matches!(
        prepared_machine().accept(chunk(3, 1, 0, "YWJj")),
        Err(GuardError::ArtifactOrder)
    ));
    assert!(matches!(
        prepared_machine().accept(chunk(3, 0, 0, "%%%")),
        Err(GuardError::InvalidBase64)
    ));

    let oversized = base64::Engine::encode(
        &base64::engine::general_purpose::STANDARD,
        vec![0_u8; MAX_CHUNK_BYTES + 1],
    );
    assert!(matches!(
        prepared_machine().accept(chunk(3, 0, 0, &oversized)),
        Err(GuardError::ChunkTooLarge)
    ));
}

#[test]
fn rejects_artifact_count_integer_overflow_and_input_or_output_budget_exhaustion() {
    let hash = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    let excessive = (0..=MAX_ARTIFACTS)
        .map(|index| artifact(index as u32, &format!("a{index}"), 0, hash))
        .collect::<Vec<_>>()
        .join(",");
    let mut machine = ProtocolMachine::new();
    machine.accept(hello(0)).unwrap();
    machine.accept(publish(1)).unwrap();
    assert!(matches!(
        machine.accept(manifest(2, &format!("[{excessive}]"))),
        Err(GuardError::InvalidManifest)
    ));

    let overflowing = format!(
        "[{},{}]",
        artifact(0, "a", u64::MAX, hash),
        artifact(1, "b", 1, hash)
    );
    let mut machine = ProtocolMachine::new();
    machine.accept(hello(0)).unwrap();
    machine.accept(publish(1)).unwrap();
    assert!(matches!(
        machine.accept(manifest(2, &overflowing)),
        Err(GuardError::InvalidManifest)
    ));

    let mut input_limited = ProtocolMachine::with_budgets(1, usize::MAX);
    assert!(matches!(
        input_limited.accept(hello(0)),
        Err(GuardError::InputBudgetExceeded)
    ));
    let mut output_limited = ProtocolMachine::with_budgets(usize::MAX, 1);
    assert!(matches!(
        output_limited.accept(hello(0)),
        Err(GuardError::OutputBudgetExceeded)
    ));
}
