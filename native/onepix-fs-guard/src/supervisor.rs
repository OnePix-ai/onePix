use crate::platform;
use crate::protocol::{NativeCode, OutputFrame};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TimeoutOutcome {
    Failed,
    Retained,
    Silent,
}

#[derive(Debug, Default)]
pub struct LifecycleState {
    slot_might_exist: bool,
    terminal_claimed: bool,
    committed_or_released: bool,
    terminal_frame_claimed: bool,
    next_output_sequence: u64,
}

impl LifecycleState {
    pub fn mark_slot_might_exist(&mut self) {
        self.slot_might_exist = true;
    }

    pub fn slot_might_exist(&self) -> bool {
        self.slot_might_exist
    }

    pub fn is_terminal_claimed(&self) -> bool {
        self.terminal_claimed
    }

    pub fn mark_committed(&mut self) {
        self.committed_or_released = true;
        self.terminal_claimed = true;
    }

    pub fn mark_released(&mut self) {
        self.mark_committed();
    }

    pub fn committed_or_released(&self) -> bool {
        self.committed_or_released
    }

    pub fn record_output(&mut self, frame_sequence: u64) {
        self.next_output_sequence = frame_sequence.saturating_add(1);
    }

    pub fn next_output_sequence(&self) -> u64 {
        self.next_output_sequence
    }

    pub fn claim_terminal(&mut self) -> bool {
        if self.terminal_claimed {
            false
        } else {
            self.terminal_claimed = true;
            true
        }
    }

    pub fn claim_output(&mut self, frame: &OutputFrame) -> bool {
        let allowed = match frame {
            OutputFrame::Committed { .. }
            | OutputFrame::AlreadyCommittedExact { .. }
            | OutputFrame::Released { .. } => {
                self.committed_or_released && !self.terminal_frame_claimed
            }
            OutputFrame::Retained { .. } | OutputFrame::Failed { .. } => {
                !self.terminal_frame_claimed && self.claim_terminal()
            }
            _ => !self.terminal_claimed,
        };
        if allowed {
            self.record_output(frame_sequence(frame));
            if matches!(
                frame,
                OutputFrame::Committed { .. }
                    | OutputFrame::AlreadyCommittedExact { .. }
                    | OutputFrame::Released { .. }
                    | OutputFrame::Retained { .. }
                    | OutputFrame::Failed { .. }
            ) {
                self.terminal_frame_claimed = true;
            }
        }
        allowed
    }

    pub fn abandon_output(&mut self) {
        self.terminal_claimed = true;
        self.terminal_frame_claimed = true;
    }

    pub fn claim_timeout(&mut self) -> TimeoutOutcome {
        if self.terminal_claimed || self.committed_or_released {
            TimeoutOutcome::Silent
        } else {
            self.terminal_claimed = true;
            if self.slot_might_exist {
                TimeoutOutcome::Retained
            } else {
                TimeoutOutcome::Failed
            }
        }
    }
}

pub type SharedLifecycle = Arc<Mutex<LifecycleState>>;

#[derive(Debug, Clone, Copy)]
pub struct TotalDeadline {
    expires: Instant,
}

pub const TERMINAL_WRITE_GRACE: Duration = Duration::from_millis(100);

pub fn spawn_watchdog(deadline: TotalDeadline, lifecycle: SharedLifecycle, output_handle: isize) {
    std::thread::spawn(move || {
        if let Some(remaining) = deadline.remaining() {
            std::thread::sleep(remaining);
        }
        if let Ok(mut state) = lifecycle.try_lock() {
            let frame_sequence = state.next_output_sequence();
            let frame = match state.claim_timeout() {
                TimeoutOutcome::Failed => Some(OutputFrame::Failed {
                    frame_sequence,
                    code: NativeCode::Timeout,
                }),
                TimeoutOutcome::Retained => Some(OutputFrame::Retained {
                    frame_sequence,
                    code: NativeCode::Timeout,
                }),
                TimeoutOutcome::Silent => None,
            };
            if let Some(frame) = frame {
                if let Ok(mut bytes) = serde_json::to_vec(&frame) {
                    bytes.push(b'\n');
                    let _ = platform::write_output(output_handle, &bytes, TERMINAL_WRITE_GRACE);
                }
            }
        }
        terminate_process();
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fs_guard::exercise_blocked_phase;
    use crate::lease::exercise_blocked_acquire;
    use std::io::Read;
    use std::os::fd::FromRawFd;
    use std::path::PathBuf;
    use std::process;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    static DIRECTORY_SEQUENCE: AtomicU64 = AtomicU64::new(0);

    struct TestDir(PathBuf);
    impl TestDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "onepix-watchdog-{}-{}-{}",
                process::id(),
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap()
                    .as_nanos(),
                DIRECTORY_SEQUENCE.fetch_add(1, Ordering::Relaxed)
            ));
            std::fs::create_dir(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    #[cfg(unix)]
    fn watchdog_bounds_blocked_open_and_lease_actions() {
        for action in ["open", "lease", "write", "fsync", "probe", "rename"] {
            let _directory = TestDir::new();
            let mut pipe = [-1; 2];
            assert_eq!(unsafe { libc::pipe(pipe.as_mut_ptr()) }, 0);
            let child = unsafe { libc::fork() };
            assert_ne!(child, -1);
            if child == 0 {
                unsafe { libc::close(pipe[0]) };
                platform::prepare_output(pipe[1] as isize).unwrap();
                let lifecycle = Arc::new(Mutex::new(LifecycleState::default()));
                if !matches!(action, "open" | "lease") {
                    lifecycle.lock().unwrap().mark_slot_might_exist();
                }
                spawn_watchdog(
                    TotalDeadline::after(Duration::from_millis(40)),
                    lifecycle,
                    pipe[1] as isize,
                );
                if action == "lease" {
                    exercise_blocked_acquire();
                } else {
                    exercise_blocked_phase(action);
                }
                unsafe { libc::_exit(9) };
            }
            unsafe { libc::close(pipe[1]) };
            let started = Instant::now();
            let mut read = unsafe { std::fs::File::from_raw_fd(pipe[0]) };
            let mut bytes = Vec::new();
            read.read_to_end(&mut bytes).unwrap();
            assert!(started.elapsed() < Duration::from_millis(400));
            let transcript = String::from_utf8(bytes).unwrap();
            let terminal = if matches!(action, "open" | "lease") {
                "\"type\":\"failed\""
            } else {
                "\"type\":\"retained\""
            };
            assert_eq!(
                transcript.matches(terminal).count(),
                1,
                "{action}: {transcript:?}"
            );
            let mut status = 0;
            assert_eq!(unsafe { libc::waitpid(child, &mut status, 0) }, child);
            assert!(libc::WIFEXITED(status));
            assert_eq!(libc::WEXITSTATUS(status), 1);
        }
    }
}

fn frame_sequence(frame: &OutputFrame) -> u64 {
    match frame {
        OutputFrame::Ready { frame_sequence, .. }
        | OutputFrame::LeaseAcquired { frame_sequence, .. }
        | OutputFrame::ArtifactReady { frame_sequence, .. }
        | OutputFrame::ArtifactVerified { frame_sequence, .. }
        | OutputFrame::Committed { frame_sequence, .. }
        | OutputFrame::AlreadyCommittedExact { frame_sequence, .. }
        | OutputFrame::Released { frame_sequence }
        | OutputFrame::Retained { frame_sequence, .. }
        | OutputFrame::Failed { frame_sequence, .. } => *frame_sequence,
    }
}

#[cfg(unix)]
fn terminate_process() -> ! {
    unsafe { libc::_exit(1) }
}

#[cfg(windows)]
fn terminate_process() -> ! {
    unsafe { windows_sys::Win32::System::Threading::ExitProcess(1) }
}

impl TotalDeadline {
    pub fn after(duration: Duration) -> Self {
        Self {
            expires: Instant::now() + duration,
        }
    }

    pub fn remaining(self) -> Option<Duration> {
        self.expires.checked_duration_since(Instant::now())
    }

    pub fn is_expired(self) -> bool {
        self.remaining().is_none_or(|remaining| remaining.is_zero())
    }
}

#[cfg(all(test, unix))]
mod binary_deadline_tests {
    use super::*;
    use std::io::Read;
    use std::os::fd::FromRawFd;

    #[test]
    fn real_child_is_terminated_by_total_deadline_during_an_action() {
        let mut pipe = [-1; 2];
        assert_eq!(unsafe { libc::pipe(pipe.as_mut_ptr()) }, 0);
        let child = unsafe { libc::fork() };
        assert_ne!(child, -1);
        if child == 0 {
            unsafe { libc::close(pipe[0]) };
            platform::prepare_output(pipe[1] as isize).unwrap();
            let lifecycle = Arc::new(Mutex::new(LifecycleState::default()));
            spawn_watchdog(
                TotalDeadline::after(Duration::from_millis(50)),
                lifecycle,
                pipe[1] as isize,
            );
            std::thread::sleep(Duration::from_secs(30));
            unsafe { libc::_exit(9) };
        }
        unsafe { libc::close(pipe[1]) };
        let started = Instant::now();
        let mut read = unsafe { std::fs::File::from_raw_fd(pipe[0]) };
        let mut transcript = String::new();
        read.read_to_string(&mut transcript).unwrap();
        let mut status = 0;
        assert_eq!(unsafe { libc::waitpid(child, &mut status, 0) }, child);
        assert!(started.elapsed() < Duration::from_millis(500));
        assert_eq!(transcript.matches("\"type\":\"failed\"").count(), 1);
        assert!(transcript.contains("\"code\":\"TIMEOUT\""));
        assert_eq!(libc::WEXITSTATUS(status), 1);
    }
}
