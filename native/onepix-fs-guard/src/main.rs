use std::io::{self, Write};

use onepix_fs_guard::protocol::{
    parse_input_line, Action, BoundedLineReader, GuardError, ProtocolMachine, MAX_LINE_BYTES,
};

fn main() {
    let mut args = std::env::args_os();
    let _ = args.next();
    let mode = args.next();
    if !matches!(mode.as_deref(), Some(value) if value == "publish" || value == "lease")
        || args.next().is_some()
    {
        fail(GuardError::MalformedFrame);
    }
    let mut machine = ProtocolMachine::new();
    let stdin = io::stdin();
    let mut stdout = io::BufWriter::new(io::stdout().lock());
    let mut reader = BoundedLineReader::new(stdin.lock(), MAX_LINE_BYTES);
    while let Some(raw) = reader.next_line().unwrap_or_else(|e| fail(e)) {
        machine
            .accept_raw_len(raw.consumed)
            .unwrap_or_else(|e| fail(e));
        if raw.bytes.is_empty() {
            fail(GuardError::MalformedFrame);
        }
        let text =
            std::str::from_utf8(&raw.bytes).unwrap_or_else(|_| fail(GuardError::MalformedFrame));
        let action = machine
            .accept(parse_input_line(text).unwrap_or_else(|e| fail(e)))
            .unwrap_or_else(|e| fail(e));
        match action {
            Action::Emit(frame) => write_frame(&mut stdout, frame),
            // Task 1 intentionally exits closed for every unacknowledged native action.
            _ => fail(GuardError::PendingAction),
        }
    }
    if machine.is_terminal() {
        return;
    }
    fail(GuardError::UnexpectedFrame);
}
fn write_frame(out: &mut impl Write, frame: onepix_fs_guard::protocol::OutputFrame) {
    let json = serde_json::to_string(&frame).unwrap_or_else(|_| fail(GuardError::MalformedFrame));
    if json.len() > MAX_LINE_BYTES || writeln!(out, "{json}").is_err() || out.flush().is_err() {
        fail(GuardError::OutputBudgetExceeded);
    }
}
fn fail(error: GuardError) -> ! {
    eprintln!("onepix-fs-guard: {error}");
    std::process::exit(1)
}
