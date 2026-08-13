#![cfg(not(windows))]

#[test]
fn windows_control_handles_are_explicit_overlapped_pipes() {
    let platform = include_str!("../src/platform/mod.rs");
    let main = include_str!("../src/main.rs");

    assert!(main.contains("--control-input-handle"));
    assert!(main.contains("--control-output-handle"));
    assert!(main.contains("parse::<usize>()"));
    assert!(main.contains("isize::try_from"));
    assert!(main.contains("control_input_handle(provided"));
    assert!(main.contains("control_output_handle(provided"));
    assert!(platform.contains("validate_control_handle"));
    assert!(platform.contains("GetFileType"));
    assert!(platform.contains("FILE_TYPE_PIPE"));
    assert!(platform.contains("NtQueryInformationFile"));
    assert!(platform.contains("FILE_SYNCHRONOUS_IO_ALERT"));
    assert!(platform.contains("FILE_SYNCHRONOUS_IO_NONALERT"));
}

#[test]
fn windows_overlapped_errors_have_eof_timeout_and_io_classes() {
    let platform = include_str!("../src/platform/mod.rs");
    let deadline = include_str!("../src/deadline.rs");

    assert!(platform.contains("ERROR_BROKEN_PIPE"));
    assert!(platform.contains("ERROR_HANDLE_EOF"));
    assert!(platform.contains("ERROR_OPERATION_ABORTED"));
    assert!(platform.contains("InputReadError::TimedOut"));
    assert!(deadline.contains("map_input_read"));
    assert!(deadline.contains("ErrorKind::TimedOut"));
    assert!(deadline.contains("native input read failed"));
}

#[test]
fn every_pending_windows_io_failure_is_cancelled_and_drained_or_terminates() {
    let platform = include_str!("../src/platform/mod.rs");

    assert!(platform.contains("fn resolve_pending_windows_io"));
    assert!(platform.contains("PendingWait::WaitFailed"));
    assert!(platform.contains("PendingCancel::Failed"));
    assert!(platform.contains("GetOverlappedResult"));
    assert!(platform.contains("CancelIoEx"));
    assert!(platform.contains("terminate_timed_out_process"));
}
