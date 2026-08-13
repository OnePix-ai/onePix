use crate::platform;
use crate::protocol::{NativeCode, OutputFrame, MAX_LINE_BYTES};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TimeoutOutcome {
    Failed,
    Retained,
    Silent,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RenameOutcome {
    Committed,
    TimedOut,
}

#[repr(u8)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TerminalState {
    Open = 0,
    TimedOut = 1,
    Committed = 2,
    Released = 3,
    Failed = 4,
}

pub struct LifecycleState {
    slot_owned: AtomicBool,
    terminal: AtomicU8,
    terminal_frame_claimed: AtomicBool,
    next_output_sequence: AtomicU64,
}

impl Default for LifecycleState {
    fn default() -> Self {
        Self {
            slot_owned: AtomicBool::new(false),
            terminal: AtomicU8::new(TerminalState::Open as u8),
            terminal_frame_claimed: AtomicBool::new(false),
            next_output_sequence: AtomicU64::new(0),
        }
    }
}

impl LifecycleState {
    pub fn mark_slot_owned(&self) {
        self.slot_owned.store(true, Ordering::Release);
    }

    pub fn slot_might_exist(&self) -> bool {
        self.slot_owned.load(Ordering::Acquire)
    }

    pub fn is_terminal_claimed(&self) -> bool {
        self.terminal.load(Ordering::Acquire) != TerminalState::Open as u8
    }

    pub fn mark_committed(&self) -> bool {
        self.transition_open(TerminalState::Committed)
    }

    pub fn mark_released(&self) -> bool {
        self.transition_open(TerminalState::Released)
    }

    pub fn committed_or_released(&self) -> bool {
        matches!(
            self.terminal.load(Ordering::Acquire),
            value if value == TerminalState::Committed as u8
                || value == TerminalState::Released as u8
        )
    }

    pub fn record_output(&self, frame_sequence: u64) {
        self.next_output_sequence
            .fetch_max(frame_sequence.saturating_add(1), Ordering::AcqRel);
    }

    pub fn next_output_sequence(&self) -> u64 {
        self.next_output_sequence.load(Ordering::Acquire)
    }

    pub fn claim_terminal(&self) -> bool {
        self.transition_open(TerminalState::Failed)
    }

    pub fn claim_output(&self, frame: &OutputFrame) -> bool {
        let terminal = self.terminal.load(Ordering::Acquire);
        let allowed = match frame {
            OutputFrame::Committed { .. } | OutputFrame::AlreadyCommittedExact { .. } => {
                terminal == TerminalState::Committed as u8
            }
            OutputFrame::Released { .. } => terminal == TerminalState::Released as u8,
            OutputFrame::Retained { code, .. } | OutputFrame::Failed { code, .. } => {
                if terminal == TerminalState::TimedOut as u8 {
                    *code == NativeCode::Timeout
                } else {
                    terminal == TerminalState::Open as u8 && self.claim_terminal()
                }
            }
            _ => terminal == TerminalState::Open as u8,
        };
        if allowed && !is_terminal_frame(frame) {
            self.record_output(frame_sequence(frame));
            return true;
        }
        allowed
            && self
                .terminal_frame_claimed
                .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                .is_ok()
    }

    pub fn abandon_output(&self) {
        let _ = self.claim_terminal();
        self.terminal_frame_claimed.store(true, Ordering::Release);
    }

    pub fn claim_timeout(&self) -> TimeoutOutcome {
        if !self.transition_open(TerminalState::TimedOut) {
            TimeoutOutcome::Silent
        } else if self.slot_might_exist() {
            TimeoutOutcome::Retained
        } else {
            TimeoutOutcome::Failed
        }
    }

    pub fn begin_rename(&self) -> bool {
        self.terminal.load(Ordering::Acquire) == TerminalState::Open as u8
    }

    pub fn finish_rename_success(&self) -> RenameOutcome {
        if self.mark_committed() {
            RenameOutcome::Committed
        } else {
            RenameOutcome::TimedOut
        }
    }

    fn transition_open(&self, target: TerminalState) -> bool {
        self.terminal
            .compare_exchange(
                TerminalState::Open as u8,
                target as u8,
                Ordering::AcqRel,
                Ordering::Acquire,
            )
            .is_ok()
    }
}

pub type SharedLifecycle = Arc<LifecycleState>;

#[derive(Debug, Clone, Copy)]
pub struct TotalDeadline {
    expires: Instant,
}

pub const TERMINAL_WRITE_GRACE: Duration = Duration::from_millis(100);

pub struct DeadlineOutput {
    output_handle: isize,
    deadline: TotalDeadline,
    lifecycle: SharedLifecycle,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OutputClosed;

impl DeadlineOutput {
    pub fn new(output_handle: isize, deadline: TotalDeadline, lifecycle: SharedLifecycle) -> Self {
        Self {
            output_handle,
            deadline,
            lifecycle,
        }
    }

    pub fn frame(&mut self, frame: OutputFrame) -> Result<(), OutputClosed> {
        let mut bytes = serde_json::to_vec(&frame).map_err(|_| OutputClosed)?;
        if bytes.len() > MAX_LINE_BYTES {
            return Err(OutputClosed);
        }
        bytes.push(b'\n');
        let remaining = self
            .deadline
            .remaining()
            .map(|remaining| remaining.min(TERMINAL_WRITE_GRACE))
            .or_else(|| is_timeout_terminal(&frame).then_some(TERMINAL_WRITE_GRACE))
            .ok_or(OutputClosed)?;
        if !self.lifecycle.claim_output(&frame) {
            return Err(OutputClosed);
        }
        if platform::write_output(self.output_handle, &bytes, remaining).is_err() {
            self.lifecycle.abandon_output();
            return Err(OutputClosed);
        }
        Ok(())
    }
}

pub fn spawn_watchdog(deadline: TotalDeadline, lifecycle: SharedLifecycle, output_handle: isize) {
    std::thread::spawn(move || {
        if let Some(remaining) = deadline.remaining() {
            std::thread::sleep(remaining);
        }
        let frame_sequence = lifecycle.next_output_sequence();
        let frame = match lifecycle.claim_timeout() {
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
            if lifecycle.claim_output(&frame) {
                if let Ok(mut bytes) = serde_json::to_vec(&frame) {
                    bytes.push(b'\n');
                    let _ = platform::write_output(output_handle, &bytes, TERMINAL_WRITE_GRACE);
                }
            }
        }
        terminate_process();
    });
}

fn is_terminal_frame(frame: &OutputFrame) -> bool {
    matches!(
        frame,
        OutputFrame::Committed { .. }
            | OutputFrame::AlreadyCommittedExact { .. }
            | OutputFrame::Released { .. }
            | OutputFrame::Retained { .. }
            | OutputFrame::Failed { .. }
    )
}

fn is_timeout_terminal(frame: &OutputFrame) -> bool {
    matches!(
        frame,
        OutputFrame::Retained {
            code: NativeCode::Timeout,
            ..
        } | OutputFrame::Failed {
            code: NativeCode::Timeout,
            ..
        }
    )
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
            let lifecycle = Arc::new(LifecycleState::default());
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

    #[test]
    fn watchdog_owns_terminal_when_actual_deadline_output_is_stuck() {
        let mut pipe = [-1; 2];
        assert_eq!(unsafe { libc::pipe(pipe.as_mut_ptr()) }, 0);
        let child = unsafe { libc::fork() };
        assert_ne!(child, -1);
        if child == 0 {
            unsafe { libc::close(pipe[0]) };
            platform::prepare_output(pipe[1] as isize).unwrap();
            platform::block_next_output_write();
            let lifecycle = Arc::new(LifecycleState::default());
            lifecycle.mark_slot_owned();
            let deadline = TotalDeadline::after(Duration::from_millis(40));
            spawn_watchdog(deadline, lifecycle.clone(), pipe[1] as isize);
            let mut output = DeadlineOutput::new(pipe[1] as isize, deadline, lifecycle);
            let _ = output.frame(OutputFrame::Ready {
                frame_sequence: 0,
                protocol_version: "1.0".into(),
            });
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
        assert_eq!(transcript.matches("\"type\":\"retained\"").count(), 1);
        assert_eq!(transcript.matches("\"type\":\"committed\"").count(), 0);
        assert_eq!(libc::WEXITSTATUS(status), 1);
    }

    #[test]
    fn watchdog_exits_bounded_when_terminal_output_is_unwritable() {
        let mut pipe = [-1; 2];
        assert_eq!(unsafe { libc::pipe(pipe.as_mut_ptr()) }, 0);
        platform::prepare_output(pipe[1] as isize).unwrap();
        let fill = [b'x'; 4096];
        while unsafe { libc::write(pipe[1], fill.as_ptr().cast(), fill.len()) } > 0 {}
        let child = unsafe { libc::fork() };
        assert_ne!(child, -1);
        if child == 0 {
            unsafe { libc::close(pipe[0]) };
            let lifecycle = Arc::new(LifecycleState::default());
            lifecycle.mark_slot_owned();
            spawn_watchdog(
                TotalDeadline::after(Duration::from_millis(40)),
                lifecycle,
                pipe[1] as isize,
            );
            std::thread::sleep(Duration::from_secs(30));
            unsafe { libc::_exit(9) };
        }
        unsafe { libc::close(pipe[1]) };
        let started = Instant::now();
        let mut status = 0;
        assert_eq!(unsafe { libc::waitpid(child, &mut status, 0) }, child);
        assert!(started.elapsed() < Duration::from_millis(500));
        let mut read = unsafe { std::fs::File::from_raw_fd(pipe[0]) };
        let mut transcript = String::new();
        read.read_to_string(&mut transcript).unwrap();
        assert!(!transcript.contains("\"type\""));
        assert_eq!(libc::WEXITSTATUS(status), 1);
    }
}
