use base64::{engine::general_purpose::STANDARD, Engine as _};
use onepix_fs_guard::protocol::*;
use sha2::{Digest, Sha256};

fn frame(sequence: u64, body: &str) -> InputFrame {
    parse_input_line(&format!(r#"{{"frame_sequence":{sequence},{body}}}"#)).unwrap()
}
fn artifact(index: u32, path: &str, bytes: &[u8]) -> ArtifactSpec {
    ArtifactSpec::new(
        index,
        path.into(),
        bytes.len() as u64,
        format!("{:x}", Sha256::digest(bytes)),
    )
    .unwrap()
}
fn output(action: Action) -> OutputFrame {
    let Action::Emit(frame) = action else {
        panic!("expected output")
    };
    frame
}
fn token(action: &Action) -> u64 {
    match action {
        Action::AcquireLease { token, .. }
        | Action::StartArtifact { token, .. }
        | Action::WriteChunk { token, .. }
        | Action::FinishArtifact { token, .. }
        | Action::Commit { token, .. } => *token,
        _ => panic!("expected token action"),
    }
}

#[test]
fn publishes_multi_chunk_multi_artifact_and_zero_byte_with_exact_actions() {
    let one = vec![1_u8; MAX_CHUNK_BYTES + 1];
    let none = vec![];
    let two = b"xy".to_vec();
    let artifacts = [
        artifact(0, "one.bin", &one),
        artifact(1, "empty.txt", &none),
        artifact(2, "two.txt", &two),
    ];
    let digest = canonical_manifest_sha256(&artifacts);
    let mut m = ProtocolMachine::new();
    assert!(matches!(
        output(
            m.accept(frame(0, r#""type":"hello","protocol_version":"2.0""#))
                .unwrap()
        ),
        OutputFrame::Ready {
            frame_sequence: 0,
            ..
        }
    ));
    let lease=m.accept(frame(1,&format!(r#""type":"publish","project_id":"p","task_id":"t","output_owner_task_id":"t","attempt_id":"a","expected_revision":1,"slot":0,"manifest_sha256":"{digest}""#))).unwrap();
    let lt = token(&lease);
    assert!(matches!(
        output(
            m.ack(ActionResult::LeaseAcquired {
                token: lt,
                root_identity: "root".into()
            })
            .unwrap()
        ),
        OutputFrame::LeaseAcquired {
            frame_sequence: 1,
            ..
        }
    ));
    let listed = serde_json::to_string(&artifacts).unwrap();
    let start = m
        .accept(frame(
            2,
            &format!(r#""type":"manifest","artifacts":{listed}"#),
        ))
        .unwrap();
    assert!(matches!(start,Action::StartArtifact{artifact:ref a,..} if *a==artifacts[0]));
    let st = token(&start);
    assert!(matches!(
        output(m.ack(ActionResult::ArtifactReady { token: st }).unwrap()),
        OutputFrame::ArtifactReady {
            frame_sequence: 2,
            index: 0
        }
    ));
    let w1 = m
        .accept(frame(
            3,
            &format!(
                r#""type":"chunk","index":0,"chunk_sequence":0,"base64":"{}""#,
                STANDARD.encode(&one[..MAX_CHUNK_BYTES])
            ),
        ))
        .unwrap();
    let wt = token(&w1);
    assert_eq!(
        m.ack(ActionResult::ChunkWritten { token: wt }).unwrap(),
        Action::AwaitInput
    );
    let w2 = m
        .accept(frame(
            4,
            &format!(
                r#""type":"chunk","index":0,"chunk_sequence":1,"base64":"{}""#,
                STANDARD.encode(&one[MAX_CHUNK_BYTES..])
            ),
        ))
        .unwrap();
    let wt = token(&w2);
    let finish = m.ack(ActionResult::ChunkWritten { token: wt }).unwrap();
    let ft = token(&finish);
    let next = m.ack(ActionResult::ArtifactVerified { token: ft }).unwrap();
    let Action::EmitAndAct {
        frame: out_frame,
        action,
    } = next
    else {
        panic!()
    };
    assert!(matches!(
        out_frame,
        OutputFrame::ArtifactVerified {
            frame_sequence: 3,
            index: 0
        }
    ));
    let st = token(&action);
    assert!(matches!(*action,Action::StartArtifact{artifact:ref a,..} if *a==artifacts[1]));
    let zero = m.ack(ActionResult::ArtifactReady { token: st }).unwrap();
    let Action::EmitAndAct {
        frame: out_frame,
        action,
    } = zero
    else {
        panic!()
    };
    assert!(matches!(
        out_frame,
        OutputFrame::ArtifactReady {
            frame_sequence: 4,
            index: 1
        }
    ));
    let ft = token(&action);
    assert!(matches!(*action, Action::FinishArtifact { index: 1, .. }));
    let third = m.ack(ActionResult::ArtifactVerified { token: ft }).unwrap();
    let Action::EmitAndAct {
        frame: out_frame,
        action,
    } = third
    else {
        panic!()
    };
    assert!(matches!(
        out_frame,
        OutputFrame::ArtifactVerified {
            frame_sequence: 5,
            index: 1
        }
    ));
    let st = token(&action);
    assert!(matches!(*action,Action::StartArtifact{artifact:ref a,..} if *a==artifacts[2]));
    output(m.ack(ActionResult::ArtifactReady { token: st }).unwrap());
    let w = m
        .accept(frame(
            5,
            &format!(
                r#""type":"chunk","index":2,"chunk_sequence":0,"base64":"{}""#,
                STANDARD.encode(&two)
            ),
        ))
        .unwrap();
    let ft = token(
        &m.ack(ActionResult::ChunkWritten { token: token(&w) })
            .unwrap(),
    );
    assert!(matches!(
        output(m.ack(ActionResult::ArtifactVerified { token: ft }).unwrap()),
        OutputFrame::ArtifactVerified {
            frame_sequence: 7,
            index: 2
        }
    ));
    let commit = m.accept(frame(6, r#""type":"commit""#)).unwrap();
    let ct = token(&commit);
    assert!(matches!(
        output(m.ack(ActionResult::Committed { token: ct }).unwrap()),
        OutputFrame::Committed {
            frame_sequence: 8,
            ..
        }
    ));
    assert!(m.is_terminal());
}
#[test]
fn duplicate_terminal_input_and_ack_close() {
    fn done() -> ProtocolMachine {
        let arts = [artifact(0, "x", &[])];
        let digest = canonical_manifest_sha256(&arts);
        let mut m = ProtocolMachine::new();
        m.accept(frame(0, r#""type":"hello","protocol_version":"2.0""#))
            .unwrap();
        let l=m.accept(frame(1,&format!(r#""type":"publish","project_id":"p","task_id":"t","output_owner_task_id":"t","attempt_id":"a","expected_revision":0,"slot":0,"manifest_sha256":"{digest}""#))).unwrap();
        m.ack(ActionResult::LeaseAcquired {
            token: token(&l),
            root_identity: "r".into(),
        })
        .unwrap();
        let s = m
            .accept(frame(
                2,
                &format!(
                    r#""type":"manifest","artifacts":{}"#,
                    serde_json::to_string(&arts).unwrap()
                ),
            ))
            .unwrap();
        let z = m
            .ack(ActionResult::ArtifactReady { token: token(&s) })
            .unwrap();
        let Action::EmitAndAct { action, .. } = z else {
            panic!()
        };
        m.ack(ActionResult::ArtifactVerified {
            token: token(&action),
        })
        .unwrap();
        let c = m.accept(frame(3, r#""type":"commit""#)).unwrap();
        m.ack(ActionResult::Committed { token: token(&c) }).unwrap();
        m
    }
    let mut a = done();
    assert!(matches!(
        a.accept(frame(4, r#""type":"commit""#)),
        Err(GuardError::TerminalFrame)
    ));
    let mut b = done();
    assert!(matches!(
        b.ack(ActionResult::Committed { token: 99 }),
        Err(GuardError::AckMismatch)
    ));
}

#[test]
fn exact_committed_probe_is_a_read_only_terminal_protocol_action() {
    let artifacts = [artifact(0, "result.txt", b"done")];
    let digest = canonical_manifest_sha256(&artifacts);
    let mut machine = ProtocolMachine::new();
    output(
        machine
            .accept(frame(0, r#""type":"hello","protocol_version":"2.0""#))
            .unwrap(),
    );
    let lease = machine
        .accept(frame(
            1,
            &format!(
                r#""type":"publish","project_id":"project-a","task_id":"task-a","output_owner_task_id":"task-a","attempt_id":"attempt-a","expected_revision":1,"slot":7,"manifest_sha256":"{digest}""#
            ),
        ))
        .unwrap();
    output(
        machine
            .ack(ActionResult::LeaseAcquired {
                token: token(&lease),
                root_identity: "root".into(),
            })
            .unwrap(),
    );

    let probe = machine
        .accept(frame(
            2,
            &format!(
                r#""type":"probe","artifacts":{}"#,
                serde_json::to_string(&artifacts).unwrap()
            ),
        ))
        .unwrap();
    let Action::ProbeCommitted { token, request } = probe else {
        panic!("expected read-only probe action")
    };
    assert_eq!(request.publication.project_id, "project-a");
    assert_eq!(request.publication.task_id, "task-a");
    assert_eq!(request.publication.attempt_id, "attempt-a");
    assert_eq!(request.publication.slot, 7);
    assert_eq!(request.artifacts, artifacts);

    assert!(matches!(
        output(
            machine
                .ack(ActionResult::ExactPublicationProof { token })
                .unwrap()
        ),
        OutputFrame::ExactPublicationProof {
            frame_sequence: 2,
            attempt_id,
            manifest_sha256,
        } if attempt_id == "attempt-a" && manifest_sha256 == digest
    ));
    assert!(machine.is_terminal());
}
