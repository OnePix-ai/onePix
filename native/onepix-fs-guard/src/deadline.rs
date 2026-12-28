use crate::platform;
use crate::supervisor::TotalDeadline;
use std::io::{self, Read};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub const MAX_TOTAL_RUNTIME: Duration = Duration::from_secs(10 * 60);
pub const MAX_IDLE_FRAME_INTERVAL: Duration = Duration::from_secs(2);
// A long journal refresh can stall the owner's event loop for several seconds.
// Only an acquired, payload-free execution lock receives this heartbeat window.
pub const EXECUTION_HEARTBEAT_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_PUBLICATION_MANIFEST_INTERVAL: Duration = Duration::from_secs(30);
const READ_BUFFER_BYTES: usize = 8 * 1024;

/// Ownership has no operation payload: only a live, ordered owner may retain
/// its original lock. Once its idle fence expires it can never be renewed.
pub struct ExecutionLeaseDeadline {
    state: Mutex<ExecutionLeaseClock>,
}

struct ExecutionLeaseClock {
    idle: Duration,
    last_frame: Instant,
    expired: bool,
}

impl ExecutionLeaseDeadline {
    pub fn new() -> Self {
        Self::with_idle(MAX_IDLE_FRAME_INTERVAL)
    }

    fn with_idle(idle: Duration) -> Self {
        Self { state: Mutex::new(ExecutionLeaseClock { idle, last_frame: Instant::now(), expired: false }) }
    }

    pub fn remaining(&self) -> Option<Duration> {
        let mut state = self.state.lock().ok()?;
        if state.expired { return None; }
        match state.idle.checked_sub(state.last_frame.elapsed()).filter(|value| !value.is_zero()) {
            Some(value) => Some(value),
            None => { state.expired = true; None }
        }
    }

    /// Called only after decoding an accepted action and verifying the same lock.
    pub fn accepted_frame(&self, lock_held: bool) -> bool {
        let Ok(mut state) = self.state.lock() else { return false; };
        let accepted_at = Instant::now();
        if state.expired || accepted_at.duration_since(state.last_frame) >= state.idle {
            state.expired = true;
            return false;
        }
        // Validate the previous deadline first: a late acquisition cannot extend it.
        if lock_held {
            state.idle = EXECUTION_HEARTBEAT_TIMEOUT;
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
    input: [u8; READ_BUFFER_BYTES],
    position: usize,
    filled: usize,
}

impl DeadlineReader {
    pub fn new(input_handle: isize, total_deadline: TotalDeadline) -> Self {
        Self {
            input_handle,
            started: Instant::now(),
            window: DeadlineWindow::new(MAX_TOTAL_RUNTIME, MAX_IDLE_FRAME_INTERVAL),
            total_deadline: Some(total_deadline),
            execution_deadline: None,
            input: [0; READ_BUFFER_BYTES],
            position: 0,
            filled: 0,
        }
    }

    pub fn execution(input_handle: isize, deadline: Arc<ExecutionLeaseDeadline>) -> Self {
        Self {
            input_handle,
            started: Instant::now(),
            window: DeadlineWindow::new(MAX_TOTAL_RUNTIME, MAX_IDLE_FRAME_INTERVAL),
            total_deadline: None,
            execution_deadline: Some(deadline),
            input: [0; READ_BUFFER_BYTES],
            position: 0,
            filled: 0,
        }
    }

    pub fn mark_frame(&mut self) {
        self.window.idle = MAX_IDLE_FRAME_INTERVAL;
        self.window.mark_frame(self.started.elapsed());
    }

    /// Let the publisher revalidate the owner after receiving the acquired lease.
    pub fn mark_publication_lease_acquired(&mut self) {
        self.window.idle = MAX_PUBLICATION_MANIFEST_INTERVAL;
        self.window.mark_frame(self.started.elapsed());
    }

    fn remaining(&self) -> io::Result<Duration> {
        if let Some(deadline) = &self.execution_deadline {
            return deadline.remaining().ok_or_else(timeout_error);
        }
        let idle_remaining = self
            .window
            .remaining(self.started.elapsed())
            .ok_or_else(timeout_error)?;
        let total_remaining = self.total_deadline
            .and_then(TotalDeadline::remaining)
            .filter(|remaining| !remaining.is_zero())
            .ok_or_else(timeout_error)?;
        Ok(idle_remaining.min(total_remaining))
    }
}

impl Read for DeadlineReader {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        if buffer.is_empty() {
            return Ok(0);
        }
        let remaining = self.remaining()?;
        if self.position == self.filled {
            let count = read_with_deadline(self.input_handle, &mut self.input, remaining)?;
            // Native waits may finish after their deadline. Admit no bytes
            // (including a frame terminator) until the original clock is checked.
            self.remaining()?;
            self.position = 0;
            self.filled = count;
        }
        let count = buffer.len().min(self.filled - self.position);
        buffer[..count].copy_from_slice(&self.input[self.position..self.position + count]);
        self.position += count;
        Ok(count)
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
            assert!(deadline.accepted_frame(false));
            assert!(deadline.remaining().unwrap() > Duration::from_secs(1));
        }
    }

    #[test]
    fn an_expired_idle_window_cannot_be_revived_by_a_later_frame() {
        let deadline = ExecutionLeaseDeadline::with_idle(Duration::from_secs(2));
        deadline.state.lock().unwrap().last_frame = Instant::now() - Duration::from_secs(3);
        assert_eq!(deadline.remaining(), None);
        assert!(!deadline.accepted_frame(true));
        assert_eq!(deadline.remaining(), None);
    }

    #[test]
    fn late_acceptance_without_a_watchdog_read_also_fails_closed() {
        let deadline = ExecutionLeaseDeadline::with_idle(Duration::from_secs(2));
        deadline.state.lock().unwrap().last_frame = Instant::now() - Duration::from_secs(3);
        assert!(!deadline.accepted_frame(true));
        assert_eq!(deadline.remaining(), None);
    }

    #[test]
    fn only_on_time_acquisition_extends_the_heartbeat_window_and_expiry_is_final() {
        let deadline = ExecutionLeaseDeadline::new();
        assert!(deadline.accepted_frame(false));
        assert!(deadline.remaining().unwrap() <= MAX_IDLE_FRAME_INTERVAL);
        assert!(deadline.accepted_frame(true));
        deadline.state.lock().unwrap().last_frame = Instant::now() - Duration::from_secs(6);
        assert!(deadline.accepted_frame(true));
        deadline.state.lock().unwrap().last_frame = Instant::now() - EXECUTION_HEARTBEAT_TIMEOUT;
        assert!(!deadline.accepted_frame(true));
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

#[cfg(all(test, unix))]
mod buffered_input_tests {
    use super::*;
    use crate::protocol::{BoundedLineReader, GuardError};
    use std::io::Write;
    use std::net::Shutdown;
    use std::os::fd::AsRawFd;
    use std::os::unix::net::UnixStream;

    fn input(bytes: &[u8]) -> (UnixStream, DeadlineReader) {
        let (mut sender, receiver) = UnixStream::pair().unwrap();
        sender.write_all(bytes).unwrap();
        sender.shutdown(Shutdown::Write).unwrap();
        let reader = DeadlineReader::new(receiver.as_raw_fd() as isize, TotalDeadline::after(MAX_TOTAL_RUNTIME));
        (receiver, reader)
    }

    fn queued(receiver: &UnixStream) -> usize {
        let mut count: libc::c_int = 0;
        // The receiver owns a live stream fd and FIONREAD writes one int.
        assert_eq!(unsafe { libc::ioctl(receiver.as_raw_fd(), libc::FIONREAD, &mut count) }, 0);
        count as usize
    }

    #[test]
    fn byte_reads_consume_native_input_in_batches_across_frames() {
        let mut wire = b"a\n".to_vec();
        let body: Vec<u8> = (0..1024).map(|i| b'A' + (i % 26) as u8).collect();
        wire.extend_from_slice(&body);
        wire.extend_from_slice(b"\nend");
        let (socket, reader) = input(&wire);
        let mut lines = BoundedLineReader::new(reader, body.len());
        let first = lines.next_line().unwrap().unwrap();
        assert_eq!((first.bytes.as_slice(), first.consumed), (&b"a"[..], 2));
        assert_eq!(queued(&socket), 0, "one refill must serve byte-sized reads");
        let second = lines.next_line().unwrap().unwrap();
        assert_eq!((second.bytes, second.consumed), (body, 1025));
        assert_eq!(queued(&socket), 0);
        let last = lines.next_line().unwrap().unwrap();
        assert_eq!((last.bytes.as_slice(), last.consumed), (&b"end"[..], 3));
        assert_eq!(lines.next_line().unwrap(), None);
    }

    #[test]
    fn lines_spanning_multiple_refills_preserve_every_byte() {
        let (mut sender, socket) = UnixStream::pair().unwrap();
        let body: Vec<u8> = (0..(8192 * 2 + 1)).map(|i| b'A' + (i % 26) as u8).collect();
        let mut wire = body.clone();
        wire.extend_from_slice(b"\n!");
        let writer = std::thread::spawn(move || sender.write_all(&wire).unwrap());
        let reader = DeadlineReader::new(socket.as_raw_fd() as isize, TotalDeadline::after(MAX_TOTAL_RUNTIME));
        let mut lines = BoundedLineReader::new(reader, body.len());
        let frame = lines.next_line().unwrap().unwrap();
        assert_eq!(frame.consumed, body.len() + 1);
        assert_eq!(frame.bytes, body);
        assert_eq!(lines.next_line().unwrap().unwrap().bytes, b"!");
        assert_eq!(lines.next_line().unwrap(), None);
        writer.join().unwrap();
    }

    #[test]
    fn expiry_during_a_wait_cannot_deliver_the_newline() {
        let (mut sender, socket) = UnixStream::pair().unwrap();
        let lease = Arc::new(ExecutionLeaseDeadline::new());
        let mut reader = DeadlineReader::execution(socket.as_raw_fd() as isize, lease.clone());
        let writer = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(40));
            lease.state.lock().unwrap().last_frame = Instant::now() - MAX_IDLE_FRAME_INTERVAL;
            sender.write_all(b"\n").unwrap();
        });
        let mut byte = [b'?'];
        assert_eq!(reader.read(&mut byte).unwrap_err().kind(), io::ErrorKind::TimedOut);
        assert_eq!(byte, [b'?']);
        writer.join().unwrap();
    }

    #[test]
    fn buffered_input_respects_original_line_limit() {
        let (_socket, reader) = input(b"ok\ntoolong\n");
        let mut lines = BoundedLineReader::new(reader, 2);
        assert_eq!(lines.next_line().unwrap().unwrap().consumed, 3);
        assert_eq!(lines.next_line(), Err(GuardError::InputBudgetExceeded));
    }

    #[test]
    fn empty_read_never_waits_or_consumes_input() {
        let (socket, mut reader) = input(b"x");
        reader.total_deadline = Some(TotalDeadline::after(Duration::ZERO));
        assert_eq!(reader.read(&mut []).unwrap(), 0);
        assert_eq!(queued(&socket), 1);
        assert_eq!(reader.read(&mut [0]).unwrap_err().kind(), io::ErrorKind::TimedOut);
    }

    #[test]
    fn a_prefetched_second_frame_cannot_cross_the_idle_or_total_deadline() {
        for expire_total in [false, true] {
            let (socket, reader) = input(b"a\nb\n");
            let mut lines = BoundedLineReader::new(reader, 1);
            assert_eq!(lines.next_line().unwrap().unwrap().bytes, b"a");
            assert_eq!(queued(&socket), 0);
            let reader = lines.reader_mut();
            if expire_total {
                reader.total_deadline = Some(TotalDeadline::after(Duration::ZERO));
            } else {
                reader.started = Instant::now() - MAX_IDLE_FRAME_INTERVAL;
            }
            assert_eq!(lines.next_line(), Err(GuardError::Timeout));
        }
    }

    #[test]
    fn publication_manifest_wait_expires_and_respects_the_absolute_deadline() {
        let (_socket, mut reader) = input(b"manifest\n");
        reader.mark_publication_lease_acquired();
        let started = reader.window.last_frame;
        assert_eq!(reader.window.remaining(started), Some(Duration::from_secs(30)));
        assert_eq!(reader.window.remaining(started + Duration::from_secs(30)), None);
        reader.total_deadline = Some(TotalDeadline::after(Duration::ZERO));
        assert_eq!(reader.read(&mut [0]).unwrap_err().kind(), io::ErrorKind::TimedOut);
    }

    #[test]
    fn expired_execution_lease_rejects_prefetched_frames_without_renewal() {
        let (socket, _) = input(b"a\nb\n");
        let lease = Arc::new(ExecutionLeaseDeadline::new());
        let reader = DeadlineReader::execution(socket.as_raw_fd() as isize, lease.clone());
        let mut lines = BoundedLineReader::new(reader, 1);
        assert_eq!(lines.next_line().unwrap().unwrap().bytes, b"a");
        assert_eq!(queued(&socket), 0);
        lease.state.lock().unwrap().last_frame = Instant::now() - MAX_IDLE_FRAME_INTERVAL;
        assert_eq!(lines.next_line(), Err(GuardError::Timeout));
        assert!(!lease.accepted_frame(true));
        assert_eq!(lines.next_line(), Err(GuardError::Timeout));
    }
}
