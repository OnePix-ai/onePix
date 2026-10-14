use onepix_fs_guard::protocol::*;
fn i(n: u64, b: &str) -> InputFrame {
    parse_input_line(&format!(r#"{{"frame_sequence":{n},{b}}}"#)).unwrap()
}
#[test]
fn token_ack_is_required_and_mismatch_closes() {
    let mut m = ProtocolMachine::new();
    assert!(matches!(
        m.accept(i(0, r#""type":"hello","protocol_version":"2.0""#)),
        Ok(Action::Emit(_))
    ));
    let digest = "a".repeat(64);
    let a=m.accept(i(1,&format!(r#""type":"publish","project_id":"p","task_id":"t","output_owner_task_id":"t","attempt_id":"a","expected_revision":0,"slot":0,"manifest_sha256":"{digest}""#))).unwrap();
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
        r#"{"frame_sequence":0,"frame_sequence":1,"type":"hello","protocol_version":"2.0"}"#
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
#[test]
fn raw_line_counts_newline_and_eof_exactly() {
    let mut r = BoundedLineReader::new(&b" \nabc\nend"[..], 3);
    assert_eq!(r.next_line().unwrap().unwrap().consumed, 2);
    assert_eq!(r.next_line().unwrap().unwrap().consumed, 4);
    assert_eq!(r.next_line().unwrap().unwrap().consumed, 3);
}
#[test]
fn output_budget_is_fallible_and_terminal() {
    let hello = i(0, r#""type":"hello","protocol_version":"2.0""#);
    let mut probe = ProtocolMachine::new();
    let size = match probe.accept(hello.clone()).unwrap() {
        Action::Emit(frame) => serde_json::to_vec(&frame).unwrap().len() as u64 + 1,
        _ => 0,
    };
    let mut exact = ProtocolMachine::with_limits(1000, size);
    assert!(matches!(exact.accept(hello.clone()), Ok(Action::Emit(_))));
    let mut small = ProtocolMachine::with_limits(1000, size - 1);
    assert!(matches!(
        small.accept(hello),
        Err(GuardError::OutputBudgetExceeded)
    ));
    assert!(matches!(
        small.accept(i(0, r#""type":"hello","protocol_version":"2.0""#)),
        Err(GuardError::TerminalFrame)
    ));
}

#[test]
fn mutation_lease_keepalive_is_strictly_sequenced_and_acknowledged() {
    let mut machine = ProtocolMachine::new_lease();
    assert!(matches!(
        machine.accept(i(0, r#""type":"hello","protocol_version":"2.0""#)),
        Ok(Action::Emit(OutputFrame::Ready {
            frame_sequence: 0,
            protocol_version,
        })) if protocol_version == "2.0"
    ));
    let Action::AcquireMutationLease { token, .. } = machine
        .accept(i(1, r#""type":"lease","project_id":"project-a""#))
        .unwrap()
    else {
        panic!("expected mutation lease acquisition");
    };
    assert!(matches!(
        machine
            .ack(ActionResult::MutationLeaseAcquired {
                token,
                lease_identity: "opaque".into(),
            })
            .unwrap(),
        Action::Emit(OutputFrame::LeaseAcquired {
            frame_sequence: 1,
            ..
        })
    ));

    let Action::KeepAlive { token } = machine.accept(i(2, r#""type":"keepalive""#)).unwrap() else {
        panic!("expected keepalive action");
    };
    assert!(matches!(
        machine.ack(ActionResult::LeaseAlive { token }).unwrap(),
        Action::Emit(OutputFrame::LeaseAlive { frame_sequence: 2 })
    ));
    let Action::KeepAlive { token } = machine.accept(i(3, r#""type":"keepalive""#)).unwrap() else {
        panic!("expected second keepalive action");
    };
    assert!(matches!(
        machine.ack(ActionResult::LeaseAlive { token }).unwrap(),
        Action::Emit(OutputFrame::LeaseAlive { frame_sequence: 3 })
    ));
}

#[test]
fn mutation_lease_keepalive_rejects_wrong_state_order_duplicates_and_extra_keys() {
    assert!(
        parse_input_line(r#"{"frame_sequence":2,"type":"keepalive","unexpected":true}"#).is_err()
    );

    let mut before_lease = ProtocolMachine::new_lease();
    before_lease
        .accept(i(0, r#""type":"hello","protocol_version":"2.0""#))
        .unwrap();
    assert!(matches!(
        before_lease.accept(i(1, r#""type":"keepalive""#)),
        Err(GuardError::UnexpectedFrame)
    ));

    let mut out_of_order = held_mutation_lease();
    assert!(matches!(
        out_of_order.accept(i(3, r#""type":"keepalive""#)),
        Err(GuardError::UnexpectedFrame)
    ));

    let mut duplicate = held_mutation_lease();
    let Action::KeepAlive { token } = duplicate.accept(i(2, r#""type":"keepalive""#)).unwrap()
    else {
        panic!("expected keepalive action");
    };
    duplicate.ack(ActionResult::LeaseAlive { token }).unwrap();
    assert!(matches!(
        duplicate.accept(i(2, r#""type":"keepalive""#)),
        Err(GuardError::UnexpectedFrame)
    ));
}

fn held_mutation_lease() -> ProtocolMachine {
    let mut machine = ProtocolMachine::new_lease();
    machine
        .accept(i(0, r#""type":"hello","protocol_version":"2.0""#))
        .unwrap();
    let Action::AcquireMutationLease { token, .. } = machine
        .accept(i(1, r#""type":"lease","project_id":"project-a""#))
        .unwrap()
    else {
        panic!("expected mutation lease acquisition");
    };
    machine
        .ack(ActionResult::MutationLeaseAcquired {
            token,
            lease_identity: "opaque".into(),
        })
        .unwrap();
    machine
}

#[test]
fn publication_requires_an_independent_valid_output_owner() {
    let digest = "a".repeat(64);
    let missing = format!(r#"{{"frame_sequence":1,"type":"publish","project_id":"p","task_id":"run","attempt_id":"a","expected_revision":0,"slot":0,"manifest_sha256":"{digest}"}}"#);
    assert!(parse_input_line(&missing).is_err());
    for owner in ["../escape", "", "a/b"] {
        let mut machine = ProtocolMachine::new();
        machine.accept(i(0, r#""type":"hello","protocol_version":"2.0""#)).unwrap();
        let frame = format!(r#""type":"publish","project_id":"p","task_id":"run","output_owner_task_id":"{owner}","attempt_id":"a","expected_revision":0,"slot":0,"manifest_sha256":"{digest}""#);
        assert!(matches!(machine.accept(i(1, &frame)), Err(GuardError::MalformedFrame)));
    }
}
#[test]
fn native_identity_keeps_every_bit_with_a_platform_tag() {
    use onepix_fs_guard::platform::{opaque, FileIdentity};
    let value = FileIdentity { volume: 0xfedcba9876543210, mount: 7,
        file: [0x80,0xff,1,2,3,4,5,6,7,8,9,10,11,12,13,0xfe] };
    let tag = if cfg!(windows) { "windows" } else if cfg!(target_os="macos") { "darwin" } else { "linux" };
    let expected = if cfg!(windows) {
        format!("nfi1:{tag}:fedcba9876543210:80ff0102030405060708090a0b0c0dfe")
    } else { format!("nfi1:{tag}:fedcba9876543210:0000000000000007:80ff0102030405060708090a0b0c0dfe") };
    assert_eq!(opaque(value), expected);
}
