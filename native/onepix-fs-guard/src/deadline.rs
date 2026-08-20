use crate::platform;
use crate::supervisor::TotalDeadline;
use std::io::{self, Read};
use std::time::{Duration, Instant};

pub const MAX_TOTAL_RUNTIME: Duration = Duration::from_secs(10 * 60);
pub const MAX_IDLE_FRAME_INTERVAL: Duration = Duration::from_secs(2);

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
    total_deadline: TotalDeadline,
}

impl DeadlineReader {
    pub fn new(input_handle: isize, total_deadline: TotalDeadline) -> Self {
        Self {
            input_handle,
            started: Instant::now(),
            window: DeadlineWindow::new(MAX_TOTAL_RUNTIME, MAX_IDLE_FRAME_INTERVAL),
            total_deadline,
        }
    }

    pub fn mark_frame(&mut self) {
        self.window.mark_frame(self.started.elapsed());
    }
}

impl Read for DeadlineReader {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let idle_remaining = self
            .window
            .remaining(self.started.elapsed())
            .ok_or_else(timeout_error)?;
        let total_remaining = self.total_deadline.remaining().ok_or_else(timeout_error)?;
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
