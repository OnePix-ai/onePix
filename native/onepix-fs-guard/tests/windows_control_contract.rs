#![cfg(not(windows))]

#[test]
fn windows_control_handles_are_explicit_overlapped_pipes() {
    let platform = include_str!("../src/platform/mod.rs");
    let main = include_str!("../src/main.rs");
    let desktop_resolver = include_str!("../../../apps/desktop/src/native-fs-guard/resolver.ts");
    assert!(desktop_resolver.contains("packages/node-engine/src/internal/native-fs-guard/resolver.js"));
    let resolver = include_str!("../../../packages/node-engine/src/internal/native-fs-guard/resolver.ts");

    assert!(main.contains("--control-input-handle"));
    assert!(main.contains("--control-output-handle"));
    assert!(main.contains("stdio-input"));
    assert!(main.contains("stdio-output"));
    assert!(main.contains("GetStdHandle"));
    assert!(main.contains("STD_INPUT_HANDLE"));
    assert!(main.contains("STD_OUTPUT_HANDLE"));
    assert!(!main.contains("parse::<usize>()"));
    assert!(main.contains("control_input_handle(provided"));
    assert!(main.contains("control_output_handle(provided"));
    assert!(platform.contains("validate_control_handle"));
    assert!(platform.contains("GetFileType"));
    assert!(platform.contains("FILE_TYPE_PIPE"));
    assert!(platform.contains("NtQueryInformationFile"));
    assert!(platform.contains("FILE_SYNCHRONOUS_IO_ALERT"));
    assert!(platform.contains("FILE_SYNCHRONOUS_IO_NONALERT"));
    assert!(resolver.contains("[\"overlapped\", \"overlapped\", \"pipe\"]"));
    assert!(resolver.contains("stdio-input"));
    assert!(resolver.contains("stdio-output"));
    assert!(!resolver.contains("_handle"));
    assert!(!resolver.contains("named pipe"));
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
fn windows_self_verification_is_fixed_argv_handle_relative_and_acl_strict() {
    let platform = include_str!("../src/platform/windows.rs");
    let main = include_str!("../src/main.rs");
    let resolver = include_str!("../../../packages/node-engine/src/internal/native-fs-guard/resolver.ts");

    assert!(main.contains("Some(\"verify-self\") if args.len() == 1"));
    assert!(main.contains("inspect_current_executable"));
    assert!(platform.contains("GetModuleFileNameW"));
    assert!(platform.contains("FILE_FLAG_OPEN_REPARSE_POINT"));
    assert!(platform.contains("READ_CONTROL"));
    assert!(platform.contains("GetFileInformationByHandleEx"));
    assert!(platform.contains("FILE_ATTRIBUTE_REPARSE_POINT"));
    assert!(platform.contains("GetSecurityInfo"));
    assert!(platform.contains("WinWorldSid"));
    assert!(platform.contains("WinAuthenticatedUserSid"));
    assert!(platform.contains("WinBuiltinUsersSid"));
    assert!(platform.contains("FILE_GENERIC_WRITE"));
    assert!(platform.contains("GENERIC_WRITE"));
    assert!(platform.contains("GENERIC_ALL"));
    assert!(platform.contains("ACCESS_ALLOWED_COMPOUND_ACE_TYPE"));
    assert!(platform.contains("ACCESS_ALLOWED_OBJECT_ACE_TYPE"));
    assert!(platform.contains("ACCESS_ALLOWED_CALLBACK_ACE_TYPE"));
    assert!(platform.contains("ACCESS_ALLOWED_CALLBACK_OBJECT_ACE_TYPE"));
    assert!(platform.contains("sid_length > available_sid_bytes"));
    assert!(platform.contains("WRITE_DAC"));
    assert!(platform.contains("WRITE_OWNER"));
    assert!(resolver.contains("[\"verify-self\"]"));
    assert!(!resolver.contains("powershell"));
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
