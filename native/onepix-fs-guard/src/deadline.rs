use crate::platform;
use crate::supervisor::TotalDeadline;
use std::io::{self, Read};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub const MAX_TOTAL_RUNTIME: Duration = Duration::from_secs(10 * 60);
pub const MAX_IDLE_FRAME_INTERVAL: Duration = Duration::from_secs(2);

/// Ownership has no operation payload: only a live, ordered owner may retain
/// its original lock. Once its idle fence expires it can never be renewed.
pub struct ExecutionLeaseDeadline {
    idle: Duration,
    state: Mutex<ExecutionLeaseClock>,
}

struct ExecutionLeaseClock {
    last_frame: Instant,
    expired: bool,
}

impl ExecutionLeaseDeadline {
    pub fn new() -> Self {
        Self::with_idle(MAX_IDLE_FRAME_INTERVAL)
    }

    fn with_idle(idle: Duration) -> Self {
        Self { idle, state: Mutex::new(ExecutionLeaseClock { last_frame: Instant::now(), expired: false }) }
    }

    pub fn remaining(&self) -> Option<Duration> {
        let mut state = self.state.lock().ok()?;
        if state.expired { return None; }
        match self.idle.checked_sub(state.last_frame.elapsed()).filter(|value| !value.is_zero()) {
            Some(value) => Some(value),
            None => { state.expired = true; None }
        }
    }

    /// Called only after decoding an accepted action and verifying the same lock.
    pub fn accepted_frame(&self) -> bool {
        let Ok(mut state) = self.state.lock() else { return false; };
        let accepted_at = Instant::now();
        if state.expired || accepted_at.duration_since(state.last_frame) >= self.idle {
            state.expired = true;
            return false;
        }
        state.last_frame = accepted_at;
        true
    }
}

#[derive(Debug, Clone)]
pub struct DeadlineWindow {
    total: Duration,
    idle: Duration,
    last_frame: Duration,
}

impl DeadlineWindow {
    pub fn new(total: Duration, idle: Duration) -> Self {
        Self {
            total,
            idle,
            last_frame: Duration::ZERO,
        }
    }

    pub fn remaining(&self, elapsed: Duration) -> Option<Duration> {
        let total = self.total.checked_sub(elapsed)?;
        let idle_elapsed = elapsed.checked_sub(self.last_frame)?;
        let idle = self.idle.checked_sub(idle_elapsed)?;
        let remaining = total.min(idle);
        (!remaining.is_zero()).then_some(remaining)
    }

    pub fn mark_frame(&mut self, elapsed: Duration) {
        self.last_frame = elapsed;
    }
}

pub struct DeadlineReader {
    input_handle: isize,
    started: Instant,
    window: DeadlineWindow,
    total_deadline: Option<TotalDeadline>,
    execution_deadline: Option<Arc<ExecutionLeaseDeadline>>,
}

impl DeadlineReader {
    pub fn new(input_handle: isize, total_deadline: TotalDeadline) -> Self {
        Self {
            input_handle,
            started: Instant::now(),
            window: DeadlineWindow::new(MAX_TOTAL_RUNTIME, MAX_IDLE_FRAME_INTERVAL),
            total_deadline: Some(total_deadline),
            execution_deadline: None,
        }
    }

    pub fn execution(input_handle: isize, deadline: Arc<ExecutionLeaseDeadline>) -> Self {
        Self {
            input_handle,
            started: Instant::now(),
            window: DeadlineWindow::new(MAX_TOTAL_RUNTIME, MAX_IDLE_FRAME_INTERVAL),
            total_deadline: None,
            execution_deadline: Some(deadline),
        }
    }

    pub fn mark_frame(&mut self) {
        self.window.mark_frame(self.started.elapsed());
    }
}

impl Read for DeadlineReader {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        if let Some(deadline) = &self.execution_deadline {
            return read_with_deadline(self.input_handle, buffer, deadline.remaining().ok_or_else(timeout_error)?);
        }
        let idle_remaining = self
            .window
            .remaining(self.started.elapsed())
            .ok_or_else(timeout_error)?;
        let total_remaining = self.total_deadline.and_then(TotalDeadline::remaining).ok_or_else(timeout_error)?;
        let remaining = idle_remaining.min(total_remaining);
        read_with_deadline(self.input_handle, buffer, remaining)
    }
}

#[cfg(unix)]
fn read_with_deadline(handle: isize, buffer: &mut [u8], remaining: Duration) -> io::Result<usize> {
    match platform::wait_readable(handle, remaining) {
        Ok(true) => platform::read_input(handle, buffer)
            .map_err(|_| io::Error::new(io::ErrorKind::Other, "native input read failed")),
        Ok(false) => Err(timeout_error()),
        Err(_) => Err(io::Error::new(
            io::ErrorKind::Other,
            "native input wait failed",
        )),
    }
}

#[cfg(windows)]
fn read_with_deadline(handle: isize, buffer: &mut [u8], remaining: Duration) -> io::Result<usize> {
    map_input_read(platform::read_input_deadline(handle, buffer, remaining))
}

#[cfg(windows)]
fn map_input_read(result: Result<usize, platform::InputReadError>) -> io::Result<usize> {
    result.map_err(|error| match error {
        platform::InputReadError::TimedOut => timeout_error(),
        _ => io::Error::new(io::ErrorKind::Other, "native input read failed"),
    })
}

fn timeout_error() -> io::Error {
    io::Error::new(io::ErrorKind::TimedOut, "native input deadline exceeded")
}

#[cfg(test)]
mod execution_lease_deadline_tests {
    use super::*;

    #[test]
    fn accepted_frames_keep_only_the_original_live_idle_window() {
        let deadline = ExecutionLeaseDeadline::with_idle(Duration::from_secs(2));
        for _ in 0..3 {
            deadline.state.lock().unwrap().last_frame = Instant::now() - Duration::from_secs(1);
            assert!(deadline.accepted_frame());
            assert!(deadline.remaining().unwrap() > Duration::from_secs(1));
        }
    }

    #[test]
    fn an_expired_idle_window_cannot_be_revived_by_a_later_frame() {
        let deadline = ExecutionLeaseDeadline::with_idle(Duration::from_secs(2));
        deadline.state.lock().unwrap().last_frame = Instant::now() - Duration::from_secs(3);
        assert_eq!(deadline.remaining(), None);
        assert!(!deadline.accepted_frame());
        assert_eq!(deadline.remaining(), None);
    }

    #[test]
    fn late_acceptance_without_a_watchdog_read_also_fails_closed() {
        let deadline = ExecutionLeaseDeadline::with_idle(Duration::from_secs(2));
        deadline.state.lock().unwrap().last_frame = Instant::now() - Duration::from_secs(3);
        assert!(!deadline.accepted_frame());
        assert_eq!(deadline.remaining(), None);
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use crate::platform::InputReadError;

    #[test]
    fn cancelled_native_read_is_a_timeout() {
        let error = map_input_read(Err(InputReadError::TimedOut)).unwrap_err();

        assert_eq!(error.kind(), io::ErrorKind::TimedOut);
    }

    #[test]
    fn other_native_read_failure_is_io() {
        let error = map_input_read(Err(InputReadError::Io)).unwrap_err();

        assert_eq!(error.kind(), io::ErrorKind::Other);
    }

    #[test]
    fn native_eof_is_preserved() {
        assert_eq!(map_input_read(Ok(0)).unwrap(), 0);
    }
}
