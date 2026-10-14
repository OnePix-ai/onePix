#![cfg(unix)]

use onepix_fs_guard::platform;
use onepix_fs_guard::supervisor::{LifecycleState, RenameOutcome, TimeoutOutcome};
use std::os::fd::RawFd;
use std::time::{Duration, Instant};

#[test]
fn total_timeout_decision_tracks_ownership_and_linearization() {
    let state = LifecycleState::default();
    assert_eq!(state.claim_timeout(), TimeoutOutcome::Failed);
    assert_eq!(state.claim_timeout(), TimeoutOutcome::Silent);

    let retained = LifecycleState::default();
    retained.mark_slot_owned();
    assert_eq!(retained.claim_timeout(), TimeoutOutcome::Retained);

    for terminal in ["committed", "released"] {
        let state = LifecycleState::default();
        if terminal == "committed" {
            state.mark_committed();
        } else {
            state.mark_released();
        }
        assert_eq!(state.claim_timeout(), TimeoutOutcome::Silent);
    }
}

#[test]
fn timeout_can_claim_while_rename_is_in_flight_without_committed_contradiction() {
    let state = LifecycleState::default();
    state.mark_slot_owned();
    assert!(state.begin_rename());
    assert_eq!(state.claim_timeout(), TimeoutOutcome::Retained);
    assert_eq!(state.finish_rename_success(), RenameOutcome::TimedOut);
    assert!(state.is_terminal_claimed());
}

#[test]
fn a_full_stdout_pipe_cannot_block_past_the_write_deadline() {
    let (read, write) = pipe();
    platform::prepare_output(write as isize).unwrap();
    let fill = [0_u8; 4096];
    loop {
        let result = unsafe { libc::write(write, fill.as_ptr().cast(), fill.len()) };
        if result < 0 {
            assert_eq!(
                std::io::Error::last_os_error().raw_os_error(),
                Some(libc::EAGAIN)
            );
            break;
        }
    }

    let started = Instant::now();
    assert!(
        platform::write_output(write as isize, b"terminal\n", Duration::from_millis(40)).is_err()
    );
    assert!(started.elapsed() < Duration::from_millis(250));
    unsafe {
        libc::close(read);
        libc::close(write);
    }
}

fn pipe() -> (RawFd, RawFd) {
    let mut descriptors = [-1; 2];
    assert_eq!(unsafe { libc::pipe(descriptors.as_mut_ptr()) }, 0);
    (descriptors[0], descriptors[1])
}

#[test]
fn rename_success_is_not_a_durable_terminal() {
    let state = LifecycleState::default();
    state.mark_slot_owned();
    assert!(state.begin_rename());
    state.finish_rename_success();
    assert!(!state.committed_or_released());
    assert!(!state.is_terminal_claimed());
    assert_eq!(state.claim_timeout(), TimeoutOutcome::Retained);
}
