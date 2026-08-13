use std::io::{self, BufRead, Write};

use onepix_fs_guard::protocol::{
    parse_input_line, Action, GuardError, ProtocolMachine, MAX_LINE_BYTES,
};

fn main() {
    let mut arguments = std::env::args_os();
    let _program = arguments.next();
    let mode = arguments.next();
    if arguments.next().is_some()
        || !matches!(mode.as_deref(), Some(value) if value == "publish" || value == "lease")
    {
        fail(GuardError::MalformedFrame);
    }
    let stdin = io::stdin();
    let mut stdout = io::BufWriter::new(io::stdout().lock());
    let mut machine = ProtocolMachine::new();
    for line in stdin.lock().lines() {
        let line = line.unwrap_or_else(|_| fail(GuardError::MalformedFrame));
        if line.len() > MAX_LINE_BYTES {
            fail(GuardError::InputBudgetExceeded);
        }
        let input = parse_input_line(&line).unwrap_or_else(|error| fail(error));
        let Action::Output(output) = machine.accept(input).unwrap_or_else(|error| fail(error));
        let encoded =
            serde_json::to_string(&output).unwrap_or_else(|_| fail(GuardError::MalformedFrame));
        if encoded.len() > MAX_LINE_BYTES
            || writeln!(stdout, "{encoded}").is_err()
            || stdout.flush().is_err()
        {
            fail(GuardError::OutputBudgetExceeded);
        }
    }
    fail(GuardError::UnexpectedFrame);
}

fn fail(error: GuardError) -> ! {
    eprintln!("onepix-fs-guard: {error}");
    std::process::exit(1);
}
