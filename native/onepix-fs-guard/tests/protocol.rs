use base64::{engine::general_purpose::STANDARD, Engine as _};
use onepix_fs_guard::protocol::{
    canonical_manifest_sha256, parse_input_line, Action, ActionResult, ArtifactSpec, GuardError,
    InputFrame, OutputFrame, ProtocolMachine, MAX_CHUNK_BYTES, MAX_PUBLICATION_BYTES,
};
use sha2::Digest;

const PROJECT: &str = "project-1";
const TASK: &str = "task-1";
const ATTEMPT: &str = "attempt-1";

fn input(sequence: u64, body: &str) -> InputFrame {
    parse_input_line(&format!(r#"{{"frame_sequence":{sequence},{body}}}"#)).unwrap()
}

fn hello(sequence: u64) -> InputFrame {
    input(sequence, r#""type":"hello","protocol_version":"1.0""#)
}

fn artifact(index: u32, path: &str, bytes: u64, sha: &str) -> ArtifactSpec {
    ArtifactSpec::new(index, path.into(), bytes, sha.into()).unwrap()
}

fn publish(sequence: u64, digest: &str) -> InputFrame {
    input(
        sequence,
        &format!(
            r#""type":"publish","project_id":"{PROJECT}","task_id":"{TASK}","attempt_id":"{ATTEMPT}","expected_revision":7,"slot":3,"manifest_sha256":"{digest}""#
        ),
    )
}

fn manifest(sequence: u64, artifacts: &[ArtifactSpec]) -> InputFrame {
    let artifacts = serde_json::to_string(artifacts).unwrap();
    input(
        sequence,
        &format!(r#""type":"manifest","artifacts":{artifacts}"#),
    )
}

fn chunk(sequence: u64, index: u32, chunk_sequence: u64, bytes: &[u8]) -> InputFrame {
    input(
        sequence,
        &format!(
            r#""type":"chunk","index":{index},"chunk_sequence":{chunk_sequence},"base64":"{}""#,
            STANDARD.encode(bytes)
        ),
    )
}

fn commit(sequence: u64) -> InputFrame {
    input(sequence, r#""type":"commit""#)
}

fn accept_ready(machine: &mut ProtocolMachine) {
    assert_eq!(
        machine.accept(hello(0)).unwrap(),
        Action::Emit(OutputFrame::Ready {
            frame_sequence: 0,
            protocol_version: "1.0".into()
        })
    );
}

#[test]
fn preserves_validated_metadata_and_gates_authoritative_output_on_acknowledgements() {
    let body = b"abc";
    let sha = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    let artifacts = [artifact(0, "报告.txt", 3, sha)];
    let digest = canonical_manifest_sha256(&artifacts);
    let mut machine = ProtocolMachine::new();
    accept_ready(&mut machine);
    assert!(
        matches!(machine.accept(publish(1, &digest)).unwrap(), Action::AcquireLease(request) if request.project_id == PROJECT && request.task_id == TASK && request.attempt_id == ATTEMPT && request.expected_revision == 7 && request.slot == 3 && request.manifest_sha256 == digest)
    );
    assert!(matches!(
        machine.accept(manifest(2, &artifacts)),
        Err(GuardError::AwaitingActionResult)
    ));
    assert_eq!(
        machine
            .ack(ActionResult::LeaseAcquired {
                root_identity: "opaque-root".into()
            })
            .unwrap(),
        Action::Emit(OutputFrame::LeaseAcquired {
            frame_sequence: 1,
            root_identity: "opaque-root".into()
        })
    );
    assert!(
        matches!(machine.accept(manifest(2, &artifacts)).unwrap(), Action::StartArtifact(spec) if spec == artifacts[0])
    );
    assert_eq!(
        machine.ack(ActionResult::ArtifactReady).unwrap(),
        Action::Emit(OutputFrame::ArtifactReady {
            frame_sequence: 2,
            index: 0
        })
    );
    assert!(
        matches!(machine.accept(chunk(3, 0, 0, body)).unwrap(), Action::WriteChunk { index: 0, chunk_sequence: 0, bytes } if bytes == body)
    );
    assert_eq!(
        machine.ack(ActionResult::ChunkWritten).unwrap(),
        Action::FinishArtifact {
            index: 0,
            sha256: sha.into()
        }
    );
    assert_eq!(
        machine.ack(ActionResult::ArtifactVerified).unwrap(),
        Action::Emit(OutputFrame::ArtifactVerified {
            frame_sequence: 3,
            index: 0
        })
    );
    assert!(
        matches!(machine.accept(commit(4)).unwrap(), Action::Commit(request) if request.manifest_sha256 == digest && request.artifacts == artifacts)
    );
    assert_eq!(
        machine.ack(ActionResult::Committed).unwrap(),
        Action::Emit(OutputFrame::Committed {
            frame_sequence: 4,
            attempt_id: ATTEMPT.into(),
            manifest_sha256: digest
        })
    );
    assert!(machine.is_terminal());
}

#[test]
fn binds_canonical_manifest_digest_to_every_ordered_field() {
    let hash_a = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    let hash_b = "cb8379ac2098aa165029e3938a51da0bcecfc008fd6795f401178647f96c5b34";
    let original = [
        artifact(0, "a.txt", 3, hash_a),
        artifact(1, "b.txt", 4, hash_b),
    ];
    let digest = canonical_manifest_sha256(&original);
    for changed in [
        vec![artifact(0, "changed.txt", 3, hash_a), original[1].clone()],
        vec![artifact(0, "a.txt", 2, hash_a), original[1].clone()],
        vec![artifact(0, "a.txt", 3, hash_b), original[1].clone()],
        vec![original[1].clone(), original[0].clone()],
    ] {
        let mut machine = ProtocolMachine::new();
        accept_ready(&mut machine);
        machine.accept(publish(1, &digest)).unwrap();
        machine
            .ack(ActionResult::LeaseAcquired {
                root_identity: "root".into(),
            })
            .unwrap();
        assert!(matches!(
            machine.accept(manifest(2, &changed)),
            Err(GuardError::ManifestDigestMismatch) | Err(GuardError::InvalidManifest)
        ));
        assert!(matches!(
            machine.accept(manifest(2, &original)),
            Err(GuardError::TerminalFrame)
        ));
    }
}

#[test]
fn streams_multiple_chunks_artifacts_and_zero_byte_artifacts() {
    let first = vec![7_u8; MAX_CHUNK_BYTES + 1];
    let second = b"done".to_vec();
    let hash_first = format!("{:x}", sha2::Sha256::digest(&first));
    let hash_second = format!("{:x}", sha2::Sha256::digest(&second));
    let empty = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
    let artifacts = [
        artifact(0, "large.bin", first.len() as u64, &hash_first),
        artifact(1, "empty.txt", 0, empty),
        artifact(2, "done.txt", 4, &hash_second),
    ];
    let digest = canonical_manifest_sha256(&artifacts);
    let mut machine = ProtocolMachine::new();
    accept_ready(&mut machine);
    machine.accept(publish(1, &digest)).unwrap();
    machine
        .ack(ActionResult::LeaseAcquired {
            root_identity: "root".into(),
        })
        .unwrap();
    machine.accept(manifest(2, &artifacts)).unwrap();
    machine.ack(ActionResult::ArtifactReady).unwrap();
    assert!(matches!(
        machine
            .accept(chunk(3, 0, 0, &first[..MAX_CHUNK_BYTES]))
            .unwrap(),
        Action::WriteChunk { .. }
    ));
    assert_eq!(
        machine.ack(ActionResult::ChunkWritten).unwrap(),
        Action::Continue
    );
    assert!(matches!(
        machine
            .accept(chunk(4, 0, 1, &first[MAX_CHUNK_BYTES..]))
            .unwrap(),
        Action::WriteChunk { .. }
    ));
    assert!(matches!(
        machine.ack(ActionResult::ChunkWritten).unwrap(),
        Action::FinishArtifact { index: 0, .. }
    ));
    machine.ack(ActionResult::ArtifactVerified).unwrap();
    assert!(matches!(
        machine.ack(ActionResult::ArtifactReady).unwrap(),
        Action::Emit(OutputFrame::ArtifactReady { index: 1, .. })
    ));
    assert!(matches!(
        machine.ack(ActionResult::ArtifactVerified).unwrap(),
        Action::Emit(OutputFrame::ArtifactVerified { index: 1, .. })
    ));
    assert!(matches!(
        machine.ack(ActionResult::ArtifactReady).unwrap(),
        Action::Emit(OutputFrame::ArtifactReady { index: 2, .. })
    ));
    assert!(matches!(
        machine.accept(chunk(5, 2, 0, &second)).unwrap(),
        Action::WriteChunk { .. }
    ));
    assert!(matches!(
        machine.ack(ActionResult::ChunkWritten).unwrap(),
        Action::FinishArtifact { index: 2, .. }
    ));
}

#[test]
fn closes_permanently_after_validation_and_wire_failures() {
    let mut machine = ProtocolMachine::new();
    assert!(matches!(
        machine.accept(input(0, r#""type":"hello","protocol_version":"wrong""#)),
        Err(GuardError::ProtocolVersion)
    ));
    assert!(matches!(
        machine.accept(hello(0)),
        Err(GuardError::TerminalFrame)
    ));
    assert!(matches!(
        parse_input_line(
            "{\"frame_sequence\":0,\"type\":\"hello\",\"protocol_version\":\"1.0\",\"extra\":1}"
        ),
        Err(GuardError::MalformedFrame)
    ));
}

#[test]
fn rejects_portable_path_aliases_and_publication_budget_overflow() {
    let hash = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    for path in [
        "C:/x", "a:b", "nul\0x", "name.", "name ", "CON", "a//b", "../x",
    ] {
        assert!(
            ArtifactSpec::new(0, path.into(), 1, hash.into()).is_err(),
            "{path:?}"
        );
    }
    assert!(ArtifactSpec::new(0, "生成结果/报告.txt".into(), 1, hash.into()).is_ok());
    let duplicate = [artifact(0, "A.txt", 1, hash), artifact(1, "a.txt", 1, hash)];
    let mut machine = ProtocolMachine::new();
    accept_ready(&mut machine);
    machine
        .accept(publish(1, &canonical_manifest_sha256(&duplicate)))
        .unwrap();
    machine
        .ack(ActionResult::LeaseAcquired {
            root_identity: "root".into(),
        })
        .unwrap();
    assert!(matches!(
        machine.accept(manifest(2, &duplicate)),
        Err(GuardError::InvalidManifest)
    ));
    let too_large = [artifact(0, "large", MAX_PUBLICATION_BYTES + 1, hash)];
    assert!(matches!(
        canonical_manifest_sha256_checked(&too_large),
        Err(GuardError::PublicationTooLarge)
    ));
}

fn canonical_manifest_sha256_checked(artifacts: &[ArtifactSpec]) -> Result<String, GuardError> {
    onepix_fs_guard::protocol::validate_manifest_digestable(artifacts)
}
