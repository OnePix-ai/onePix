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
    Published,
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
    in_flight_output_sequence: AtomicU64,
    output_phase: AtomicU8,
    #[cfg(test)]
    output_race_hook: std::sync::Mutex<Option<Arc<OutputRaceHook>>>,
}

#[cfg(test)]
struct OutputRaceHook {
    prepared: std::sync::Barrier,
    resume_writer: std::sync::Barrier,
    stolen: std::sync::Barrier,
    resume_watchdog: std::sync::Barrier,
}

#[cfg(test)]
impl OutputRaceHook {
    fn new() -> Self {
        Self {
            prepared: std::sync::Barrier::new(2),
            resume_writer: std::sync::Barrier::new(2),
            stolen: std::sync::Barrier::new(2),
            resume_watchdog: std::sync::Barrier::new(2),
        }
    }
}

const NO_OUTPUT_IN_FLIGHT: u64 = u64::MAX;
const OUTPUT_IDLE: u8 = 0;
const OUTPUT_PREPARED: u8 = 1;
const OUTPUT_STARTED: u8 = 2;
const OUTPUT_STOLEN: u8 = 3;
const OUTPUT_ABANDONED: u8 = 4;

impl Default for LifecycleState {
    fn default() -> Self {
        Self {
            slot_owned: AtomicBool::new(false),
            terminal: AtomicU8::new(TerminalState::Open as u8),
            terminal_frame_claimed: AtomicBool::new(false),
            next_output_sequence: AtomicU64::new(0),
            in_flight_output_sequence: AtomicU64::new(NO_OUTPUT_IN_FLIGHT),
            output_phase: AtomicU8::new(OUTPUT_IDLE),
            #[cfg(test)]
            output_race_hook: std::sync::Mutex::new(None),
        }
    }
}

impl LifecycleState {
    pub fn begin_slot_create(&self) {
        self.slot_owned.store(true, Ordering::Release);
    }

    pub fn clear_slot_create(&self) {
        self.slot_owned.store(false, Ordering::Release);
    }

    pub fn mark_slot_owned(&self) {
        self.begin_slot_create();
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

    fn begin_nonterminal_output(&self, frame_sequence: u64) -> bool {
        self.in_flight_output_sequence
            .store(frame_sequence, Ordering::Release);
        if self
            .output_phase
            .compare_exchange(
                OUTPUT_IDLE,
                OUTPUT_PREPARED,
                Ordering::AcqRel,
                Ordering::Acquire,
            )
            .is_err()
        {
            self.in_flight_output_sequence
                .store(NO_OUTPUT_IN_FLIGHT, Ordering::Release);
            return false;
        }
        #[cfg(test)]
        let hook = { self.output_race_hook.lock().unwrap().clone() };
        #[cfg(test)]
        if let Some(hook) = hook {
            hook.prepared.wait();
            hook.resume_writer.wait();
        }
        if self.terminal.load(Ordering::Acquire) != TerminalState::Open as u8 {
            if self
                .output_phase
                .compare_exchange(
                    OUTPUT_PREPARED,
                    OUTPUT_IDLE,
                    Ordering::AcqRel,
                    Ordering::Acquire,
                )
                .is_ok()
            {
                self.in_flight_output_sequence
                    .store(NO_OUTPUT_IN_FLIGHT, Ordering::Release);
            }
            return false;
        }
        true
    }

    fn start_nonterminal_output(&self) -> bool {
        self.output_phase
            .compare_exchange(
                OUTPUT_PREPARED,
                OUTPUT_STARTED,
                Ordering::AcqRel,
                Ordering::Acquire,
            )
            .is_ok()
    }

    fn finish_nonterminal_output(&self, frame_sequence: u64, written: bool) {
        if self.output_phase.load(Ordering::Acquire) == OUTPUT_STOLEN {
            return;
        }
        if written {
            self.record_completed_output(frame_sequence);
            self.in_flight_output_sequence
                .store(NO_OUTPUT_IN_FLIGHT, Ordering::Release);
            self.output_phase.store(OUTPUT_IDLE, Ordering::Release);
        } else {
            self.output_phase.store(OUTPUT_ABANDONED, Ordering::Release);
        }
    }

    fn record_completed_output(&self, frame_sequence: u64) {
        self.next_output_sequence
            .fetch_max(frame_sequence.saturating_add(1), Ordering::AcqRel);
    }

    fn timeout_output_sequence(&self) -> Option<u64> {
        let started = Instant::now();
        loop {
            match self.output_phase.load(Ordering::Acquire) {
                OUTPUT_IDLE => {
                    let sequence = self.next_output_sequence.load(Ordering::Acquire);
                    if self.output_phase.load(Ordering::Acquire) == OUTPUT_IDLE {
                        return Some(sequence);
                    }
                }
                OUTPUT_PREPARED => {
                    if self
                        .output_phase
                        .compare_exchange(
                            OUTPUT_PREPARED,
                            OUTPUT_STOLEN,
                            Ordering::AcqRel,
                            Ordering::Acquire,
                        )
                        .is_ok()
                    {
                        #[cfg(test)]
                        let hook = { self.output_race_hook.lock().unwrap().clone() };
                        #[cfg(test)]
                        if let Some(hook) = hook {
                            hook.stolen.wait();
                            hook.resume_watchdog.wait();
                        }
                        return Some(self.in_flight_output_sequence.load(Ordering::Acquire));
                    }
                }
                OUTPUT_STARTED => {
                    if started.elapsed() >= TERMINAL_WRITE_GRACE {
                        return None;
                    }
                    std::thread::yield_now();
                }
                OUTPUT_STOLEN => {
                    return Some(self.in_flight_output_sequence.load(Ordering::Acquire));
                }
                OUTPUT_ABANDONED => return None,
                _ => return None,
            }
        }
    }

    pub fn claim_terminal(&self) -> bool {
        self.transition_open(TerminalState::Failed)
    }

    pub fn claim_output(&self, frame: &OutputFrame) -> bool {
        let terminal = self.terminal.load(Ordering::Acquire);
        let allowed = match frame {
            OutputFrame::Committed { .. } => {
                terminal == TerminalState::Committed as u8
            }
            OutputFrame::Released { .. } | OutputFrame::ExactPublicationProof { .. } => terminal == TerminalState::Released as u8,
            OutputFrame::Retained { code, .. } | OutputFrame::Failed { code, .. } => {
                if terminal == TerminalState::TimedOut as u8 {
                    *code == NativeCode::Timeout
                } else {
                    terminal == TerminalState::Open as u8 && self.claim_terminal()
                }
            }
            _ => terminal == TerminalState::Open as u8,
        };
        if !allowed || !is_terminal_frame(frame) {
            return allowed;
        }
        self.terminal_frame_claimed
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
    }

    pub fn abandon_output(&self) {
        if self.claim_terminal() {
            self.terminal_frame_claimed.store(true, Ordering::Release);
        }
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
        if self.begin_rename() {
            RenameOutcome::Published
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
    deadline: Option<TotalDeadline>,
    lifecycle: SharedLifecycle,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OutputClosed;

impl DeadlineOutput {
    pub fn new(output_handle: isize, deadline: TotalDeadline, lifecycle: SharedLifecycle) -> Self {
        Self {
            output_handle,
            deadline: Some(deadline),
            lifecycle,
        }
    }

    pub fn execution(output_handle: isize, lifecycle: SharedLifecycle) -> Self {
        Self { output_handle, deadline: None, lifecycle }
    }

    pub fn frame(&mut self, frame: OutputFrame) -> Result<(), OutputClosed> {
        let mut bytes = serde_json::to_vec(&frame).map_err(|_| OutputClosed)?;
        if bytes.len() > MAX_LINE_BYTES {
            return Err(OutputClosed);
        }
        bytes.push(b'\n');
        let remaining = match self.deadline {
            Some(deadline) => deadline.remaining()
                .map(|remaining| remaining.min(TERMINAL_WRITE_GRACE))
                .or_else(|| is_timeout_terminal(&frame).then_some(TERMINAL_WRITE_GRACE)),
            None => Some(TERMINAL_WRITE_GRACE),
        }.ok_or(OutputClosed)?;
        let sequence = frame_sequence(&frame);
        if !is_terminal_frame(&frame) {
            if !self.lifecycle.begin_nonterminal_output(sequence) {
                return Err(OutputClosed);
            }
            let lifecycle = self.lifecycle.clone();
            let terminal_before_start = self.lifecycle.is_terminal_claimed();
            let written = platform::write_output_with_start(
                self.output_handle,
                &bytes,
                remaining,
                move || lifecycle.start_nonterminal_output(),
            )
            .is_ok();
            self.lifecycle.finish_nonterminal_output(sequence, written);
            if !written {
                if !terminal_before_start {
                    self.lifecycle.abandon_output();
                }
                return Err(OutputClosed);
            }
        } else {
            if !self.lifecycle.claim_output(&frame) {
                return Err(OutputClosed);
            }
            if platform::write_output(self.output_handle, &bytes, remaining).is_err() {
                self.lifecycle.abandon_output();
                return Err(OutputClosed);
            }
        }
        Ok(())
    }
}

pub fn spawn_watchdog(deadline: TotalDeadline, lifecycle: SharedLifecycle, output_handle: isize) {
    std::thread::spawn(move || {
        if let Some(remaining) = deadline.remaining() {
            std::thread::sleep(remaining);
        }
        terminate_expired(lifecycle, output_handle);
    });
}

pub fn spawn_execution_watchdog(
    deadline: Arc<crate::deadline::ExecutionLeaseDeadline>,
    lifecycle: SharedLifecycle,
    output_handle: isize,
) {
    std::thread::spawn(move || {
        while let Some(remaining) = deadline.remaining() {
            std::thread::sleep(remaining);
        }
        terminate_expired(lifecycle, output_handle);
    });
}

fn terminate_expired(lifecycle: SharedLifecycle, output_handle: isize) {
        let frame = match lifecycle.claim_timeout() {
            TimeoutOutcome::Failed => {
                lifecycle
                    .timeout_output_sequence()
                    .map(|frame_sequence| OutputFrame::Failed {
                        frame_sequence,
                        code: NativeCode::Timeout,
                    })
            }
            TimeoutOutcome::Retained => {
                lifecycle
                    .timeout_output_sequence()
                    .map(|frame_sequence| OutputFrame::Retained {
                        frame_sequence,
                        code: NativeCode::Timeout,
                    })
            }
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
}

fn is_terminal_frame(frame: &OutputFrame) -> bool {
    matches!(
        frame,
        OutputFrame::Committed { .. }
            | OutputFrame::ExactPublicationProof { .. }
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
        | OutputFrame::ExactPublicationProof { frame_sequence, .. }
        | OutputFrame::Released { frame_sequence }
        | OutputFrame::LeaseAlive { frame_sequence }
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

#[cfg(test)]
mod output_state_tests {
    use super::*;

    #[test]
    fn writer_cleanup_cannot_erase_a_sequence_stolen_by_timeout() {
        let lifecycle = Arc::new(LifecycleState::default());
        lifecycle.mark_slot_owned();
        let hook = Arc::new(OutputRaceHook::new());
        *lifecycle.output_race_hook.lock().unwrap() = Some(hook.clone());

        let writer_lifecycle = lifecycle.clone();
        let writer = std::thread::spawn(move || writer_lifecycle.begin_nonterminal_output(0));
        hook.prepared.wait();

        assert_eq!(lifecycle.claim_timeout(), TimeoutOutcome::Retained);
        let watchdog_lifecycle = lifecycle.clone();
        let watchdog = std::thread::spawn(move || watchdog_lifecycle.timeout_output_sequence());
        hook.stolen.wait();

        hook.resume_writer.wait();
        assert!(!writer.join().unwrap());
        hook.resume_watchdog.wait();

        assert_eq!(watchdog.join().unwrap(), Some(0));
        assert_eq!(
            lifecycle.output_phase.load(Ordering::Acquire),
            OUTPUT_STOLEN
        );
        assert_eq!(
            lifecycle.in_flight_output_sequence.load(Ordering::Acquire),
            0
        );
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
    fn execution_watchdog_owns_terminal_when_its_bounded_output_is_stuck() {
        let mut pipe = [-1; 2];
        assert_eq!(unsafe { libc::pipe(pipe.as_mut_ptr()) }, 0);
        let child = unsafe { libc::fork() };
        assert_ne!(child, -1);
        if child == 0 {
            unsafe { libc::close(pipe[0]) };
            platform::prepare_output(pipe[1] as isize).unwrap();
            platform::block_next_output_write();
            let lifecycle = Arc::new(LifecycleState::default());
            spawn_execution_watchdog(
                Arc::new(crate::deadline::ExecutionLeaseDeadline::new()),
                lifecycle.clone(),
                pipe[1] as isize,
            );
            let mut output = DeadlineOutput::execution(pipe[1] as isize, lifecycle);
            let _ = output.frame(OutputFrame::Ready {
                frame_sequence: 0,
                protocol_version: crate::protocol::PROTOCOL_VERSION.into(),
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
        assert!(started.elapsed() < Duration::from_secs(4));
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
                protocol_version: "2.0".into(),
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
        let frames = transcript
            .lines()
            .map(|line| serde_json::from_str::<serde_json::Value>(line).unwrap())
            .collect::<Vec<_>>();
        assert_eq!(frames.len(), 1, "{transcript:?}");
        assert_eq!(frames[0]["type"], "retained");
        assert_eq!(frames[0]["code"], "TIMEOUT");
        assert_eq!(frames[0]["frame_sequence"], 0);
        assert_eq!(libc::WEXITSTATUS(status), 1);
    }

    #[test]
    fn watchdog_never_appends_a_terminal_after_an_output_write_has_started() {
        let mut pipe = [-1; 2];
        assert_eq!(unsafe { libc::pipe(pipe.as_mut_ptr()) }, 0);
        let child = unsafe { libc::fork() };
        assert_ne!(child, -1);
        if child == 0 {
            unsafe { libc::close(pipe[0]) };
            platform::prepare_output(pipe[1] as isize).unwrap();
            platform::block_next_started_output_write();
            let lifecycle = Arc::new(LifecycleState::default());
            lifecycle.mark_slot_owned();
            let deadline = TotalDeadline::after(Duration::from_millis(40));
            spawn_watchdog(deadline, lifecycle.clone(), pipe[1] as isize);
            let mut output = DeadlineOutput::new(pipe[1] as isize, deadline, lifecycle);
            let _ = output.frame(OutputFrame::Ready {
                frame_sequence: 0,
                protocol_version: "2.0".into(),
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
        assert!(transcript.is_empty(), "{transcript:?}");
        assert_eq!(libc::WEXITSTATUS(status), 1);
    }

    #[test]
    fn partial_failed_output_is_never_followed_by_a_timeout_terminal() {
        let mut pipe = [-1; 2];
        assert_eq!(unsafe { libc::pipe(pipe.as_mut_ptr()) }, 0);
        let child = unsafe { libc::fork() };
        assert_ne!(child, -1);
        if child == 0 {
            unsafe { libc::close(pipe[0]) };
            platform::prepare_output(pipe[1] as isize).unwrap();
            platform::partial_fail_next_started_output_write();
            let lifecycle = Arc::new(LifecycleState::default());
            lifecycle.mark_slot_owned();
            let deadline = TotalDeadline::after(Duration::from_millis(20));
            spawn_watchdog(deadline, lifecycle.clone(), pipe[1] as isize);
            let mut output = DeadlineOutput::new(pipe[1] as isize, deadline, lifecycle);
            let _ = output.frame(OutputFrame::Ready {
                frame_sequence: 0,
                protocol_version: "2.0".into(),
            });
            std::thread::sleep(Duration::from_secs(30));
            unsafe { libc::_exit(9) };
        }
        unsafe { libc::close(pipe[1]) };
        let started = Instant::now();
        let mut read = unsafe { std::fs::File::from_raw_fd(pipe[0]) };
        let mut transcript = Vec::new();
        read.read_to_end(&mut transcript).unwrap();
        let mut status = 0;
        assert_eq!(unsafe { libc::waitpid(child, &mut status, 0) }, child);
        assert!(started.elapsed() < Duration::from_millis(500));
        assert_eq!(transcript, b"{\"type");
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
