use crate::platform;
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

pub struct DeadlineReader<R> {
    _inner: R,
    input_handle: isize,
    started: Instant,
    window: DeadlineWindow,
}

impl<R> DeadlineReader<R> {
    pub fn new(inner: R, input_handle: isize) -> Self {
        Self {
            _inner: inner,
            input_handle,
            started: Instant::now(),
            window: DeadlineWindow::new(MAX_TOTAL_RUNTIME, MAX_IDLE_FRAME_INTERVAL),
        }
    }

    pub fn mark_frame(&mut self) {
        self.window.mark_frame(self.started.elapsed());
    }
}

impl<R: Read> Read for DeadlineReader<R> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let remaining = self
            .window
            .remaining(self.started.elapsed())
            .ok_or_else(timeout_error)?;
        match platform::wait_readable(self.input_handle, remaining) {
            Ok(true) => platform::read_input(self.input_handle, buffer)
                .map_err(|_| io::Error::new(io::ErrorKind::Other, "native input read failed")),
            Ok(false) => Err(timeout_error()),
            Err(_) => Err(io::Error::new(
                io::ErrorKind::Other,
                "native input wait failed",
            )),
        }
    }
}

fn timeout_error() -> io::Error {
    io::Error::new(io::ErrorKind::TimedOut, "native input deadline exceeded")
}
