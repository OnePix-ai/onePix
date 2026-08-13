use onepix_fs_guard::deadline::DeadlineReader;
use onepix_fs_guard::fs_guard::{
    GuardedProjectRoot, ProbeOutcome, PublicationError, PublicationErrorKind, PublicationRequest,
    PublicationSession,
};
use onepix_fs_guard::lease::{LeaseError, ProjectLease};
use onepix_fs_guard::protocol::{
    parse_input_line, Action, ActionResult, BoundedLineReader, GuardError, NativeCode, OutputFrame,
    ProtocolMachine, MAX_LINE_BYTES, PROTOCOL_VERSION,
};
use onepix_fs_guard::supervisor::{
    spawn_watchdog, LifecycleState, SharedLifecycle, TotalDeadline, TERMINAL_WRITE_GRACE,
};
use std::io;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

fn main() {
    std::process::exit(run());
}

fn run() -> i32 {
    let total_deadline = TotalDeadline::after(onepix_fs_guard::deadline::MAX_TOTAL_RUNTIME);
    let cli = match Cli::parse(std::env::args_os().skip(1)) {
        Ok(cli) => cli,
        Err(()) => return 1,
    };
    match cli {
        Cli::Publish {
            lease_root,
            project_root,
        } => run_publish(lease_root, project_root, total_deadline),
        Cli::Lease { lease_root } => run_lease(lease_root, total_deadline),
    }
}

enum Cli {
    Publish {
        lease_root: PathBuf,
        project_root: PathBuf,
    },
    Lease {
        lease_root: PathBuf,
    },
}

impl Cli {
    fn parse(arguments: impl Iterator<Item = std::ffi::OsString>) -> Result<Self, ()> {
        let args = arguments.collect::<Vec<_>>();
        match args.first().and_then(|value| value.to_str()) {
            Some("publish") if args.len() == 5 => {
                let flags = [(args[1].to_str(), &args[2]), (args[3].to_str(), &args[4])];
                let mut lease_root = None;
                let mut project_root = None;
                for (flag, value) in flags {
                    match flag {
                        Some("--lease-root") if lease_root.is_none() => {
                            lease_root = Some(PathBuf::from(value))
                        }
                        Some("--project-root") if project_root.is_none() => {
                            project_root = Some(PathBuf::from(value))
                        }
                        _ => return Err(()),
                    }
                }
                let lease_root = lease_root.filter(|path| path.is_absolute()).ok_or(())?;
                let project_root = project_root.filter(|path| path.is_absolute()).ok_or(())?;
                Ok(Self::Publish {
                    lease_root,
                    project_root,
                })
            }
            Some("lease") if args.len() == 3 && args[1] == "--lease-root" => {
                let lease_root = PathBuf::from(&args[2]);
                if !lease_root.is_absolute() {
                    return Err(());
                }
                Ok(Self::Lease { lease_root })
            }
            _ => Err(()),
        }
    }
}

struct PublishExecutor {
    lease_root: PathBuf,
    project_root_path: PathBuf,
    lease: Option<ProjectLease>,
    project: Option<GuardedProjectRoot>,
    request: Option<onepix_fs_guard::protocol::LeaseRequest>,
    session: Option<PublicationSession>,
    reserved_ever: bool,
    committed: bool,
    lifecycle: SharedLifecycle,
    deadline: TotalDeadline,
}

#[derive(Debug, Clone, Copy)]
struct NativeFailure {
    code: NativeCode,
    retained: bool,
}

impl NativeFailure {
    fn failed(code: NativeCode) -> Self {
        Self {
            code,
            retained: false,
        }
    }
}

impl PublishExecutor {
    fn new(
        lease_root: PathBuf,
        project_root: PathBuf,
        lifecycle: SharedLifecycle,
        deadline: TotalDeadline,
    ) -> Self {
        Self {
            lease_root,
            project_root_path: project_root,
            lease: None,
            project: None,
            request: None,
            session: None,
            reserved_ever: false,
            committed: false,
            lifecycle,
            deadline,
        }
    }

    fn has_reserved_slot(&self) -> bool {
        self.reserved_ever
    }

    fn is_committed(&self) -> bool {
        self.committed
    }

    fn execute(&mut self, action: Action) -> Result<(u64, ActionResult), NativeFailure> {
        if self.deadline.is_expired() {
            return Err(NativeFailure {
                code: NativeCode::Timeout,
                retained: self.reserved_ever,
            });
        }
        match action {
            Action::AcquireLease { token, request } => {
                let lease = ProjectLease::acquire(&self.lease_root, &request.project_id)
                    .map_err(map_lease_error)?;
                let project = GuardedProjectRoot::open(&self.project_root_path)
                    .map_err(map_publication_error)?;
                let root_identity = project.opaque_identity();
                self.lease = Some(lease);
                self.project = Some(project);
                self.request = Some(request);
                Ok((
                    token,
                    ActionResult::LeaseAcquired {
                        token,
                        root_identity,
                    },
                ))
            }
            Action::StartArtifact { token, artifact } => {
                if self.session.is_none() {
                    let request = self
                        .request
                        .as_ref()
                        .ok_or_else(|| NativeFailure::failed(NativeCode::Protocol))?;
                    let project = self
                        .project
                        .take()
                        .ok_or_else(|| NativeFailure::failed(NativeCode::Protocol))?;
                    let reserved = PublicationSession::reserve_supervised(
                        project,
                        PublicationRequest {
                            protocol_version: "1.0".into(),
                            project_id: request.project_id.clone(),
                            task_id: request.task_id.clone(),
                            attempt_id: request.attempt_id.clone(),
                            slot: request.slot,
                            manifest_sha256: request.manifest_sha256.clone(),
                        },
                        &self.lifecycle,
                    );
                    match reserved {
                        Ok(session) => {
                            self.reserved_ever = true;
                            self.session = Some(session);
                        }
                        Err(error) => {
                            self.reserved_ever |= error.is_retained();
                            return Err(map_publication_error(error));
                        }
                    }
                }
                self.session
                    .as_mut()
                    .ok_or_else(|| NativeFailure::failed(NativeCode::Protocol))?
                    .start_artifact(&artifact)
                    .map_err(map_publication_error)?;
                Ok((token, ActionResult::ArtifactReady { token }))
            }
            Action::WriteChunk {
                token,
                index,
                bytes,
                ..
            } => {
                self.session
                    .as_mut()
                    .ok_or_else(|| NativeFailure::failed(NativeCode::Protocol))?
                    .write_artifact(index, &bytes)
                    .map_err(map_publication_error)?;
                Ok((token, ActionResult::ChunkWritten { token }))
            }
            Action::FinishArtifact { token, index, .. } => {
                self.session
                    .as_mut()
                    .ok_or_else(|| NativeFailure::failed(NativeCode::Protocol))?
                    .finish_artifact(index)
                    .map_err(map_publication_error)?;
                Ok((token, ActionResult::ArtifactVerified { token }))
            }
            Action::Commit { token, .. } => {
                self.session
                    .take()
                    .ok_or_else(|| NativeFailure::failed(NativeCode::Protocol))?
                    .commit_no_replace_supervised(&self.lifecycle, self.deadline)
                    .map_err(map_publication_error)?;
                self.committed = true;
                Ok((token, ActionResult::Committed { token }))
            }
            Action::ProbeCommitted { token, request } => {
                let project = self
                    .project
                    .as_ref()
                    .ok_or_else(|| NativeFailure::failed(NativeCode::Protocol))?;
                let publication = PublicationRequest {
                    protocol_version: PROTOCOL_VERSION.into(),
                    project_id: request.publication.project_id,
                    task_id: request.publication.task_id,
                    attempt_id: request.publication.attempt_id,
                    slot: request.publication.slot,
                    manifest_sha256: request.publication.manifest_sha256,
                };
                let result = project
                    .probe_committed_exact(&publication, &request.artifacts)
                    .map_err(map_publication_error)?;
                match result {
                    ProbeOutcome::AlreadyCommittedExact(_) => {
                        self.lifecycle
                            .lock()
                            .unwrap_or_else(|poison| poison.into_inner())
                            .mark_committed();
                        self.committed = true;
                        Ok((token, ActionResult::AlreadyCommittedExact { token }))
                    }
                    ProbeOutcome::Conflict => {
                        Ok((token, ActionResult::CommittedConflict { token }))
                    }
                }
            }
            _ => Err(NativeFailure::failed(NativeCode::Protocol)),
        }
    }
}

fn run_publish(lease_root: PathBuf, project_root: PathBuf, total_deadline: TotalDeadline) -> i32 {
    let lifecycle = Arc::new(Mutex::new(LifecycleState::default()));
    let output_handle = stdout_handle();
    if onepix_fs_guard::platform::prepare_output(output_handle).is_err() {
        return 1;
    }
    spawn_watchdog(total_deadline, lifecycle.clone(), output_handle);
    let mut machine = ProtocolMachine::new();
    let mut executor =
        PublishExecutor::new(lease_root, project_root, lifecycle.clone(), total_deadline);
    let stdin = io::stdin();
    let locked = stdin.lock();
    let handle = stdin_handle(&locked);
    let mut reader = BoundedLineReader::new(
        DeadlineReader::new(locked, handle, total_deadline),
        MAX_LINE_BYTES,
    );
    let mut stdout = DeadlineOutput::new(output_handle, total_deadline, lifecycle.clone());
    loop {
        let raw = match reader.next_line() {
            Ok(Some(raw)) => {
                reader.reader_mut().mark_frame();
                raw
            }
            Ok(None) => {
                let frame = if executor.has_reserved_slot() {
                    machine.terminal_retained(NativeCode::ParentClosed)
                } else {
                    machine.terminal_failed(NativeCode::ParentClosed)
                };
                let _ = emit_action(&mut stdout, frame, &mut machine, &mut executor);
                return 1;
            }
            Err(error) => {
                let code = if error == GuardError::Timeout {
                    NativeCode::Timeout
                } else {
                    NativeCode::Protocol
                };
                return terminal_error(&mut stdout, &mut machine, &executor, code, false);
            }
        };
        let action = match decode(&mut machine, raw) {
            Ok(action) => action,
            Err(()) => {
                return terminal_error(
                    &mut stdout,
                    &mut machine,
                    &executor,
                    NativeCode::Protocol,
                    false,
                )
            }
        };
        if matches!(action, Action::Abort { .. }) {
            let frame = if executor.has_reserved_slot() {
                machine.terminal_retained(NativeCode::Aborted)
            } else {
                machine.terminal_failed(NativeCode::Aborted)
            };
            let _ = emit_action(&mut stdout, frame, &mut machine, &mut executor);
            return 1;
        }
        if let Err(error) = emit_action(&mut stdout, Ok(action), &mut machine, &mut executor) {
            if machine.is_terminal() || executor.is_committed() {
                return 1;
            }
            return terminal_error(
                &mut stdout,
                &mut machine,
                &executor,
                error.code,
                error.retained,
            );
        }
        if machine.is_terminal() {
            return if executor.is_committed() { 0 } else { 1 };
        }
    }
}

fn run_lease(lease_root: PathBuf, total_deadline: TotalDeadline) -> i32 {
    let lifecycle = Arc::new(Mutex::new(LifecycleState::default()));
    let output_handle = stdout_handle();
    if onepix_fs_guard::platform::prepare_output(output_handle).is_err() {
        return 1;
    }
    spawn_watchdog(total_deadline, lifecycle.clone(), output_handle);
    let mut machine = ProtocolMachine::new_lease();
    let mut lease: Option<ProjectLease> = None;
    let stdin = io::stdin();
    let locked = stdin.lock();
    let handle = stdin_handle(&locked);
    let mut reader = BoundedLineReader::new(
        DeadlineReader::new(locked, handle, total_deadline),
        MAX_LINE_BYTES,
    );
    let mut stdout = DeadlineOutput::new(output_handle, total_deadline, lifecycle.clone());
    loop {
        let raw = match reader.next_line() {
            Ok(Some(raw)) => {
                reader.reader_mut().mark_frame();
                raw
            }
            Ok(None) => {
                lease.take();
                return lease_terminal(&mut stdout, &mut machine, NativeCode::ParentClosed);
            }
            Err(error) => {
                lease.take();
                let code = if error == GuardError::Timeout {
                    NativeCode::Timeout
                } else {
                    NativeCode::Protocol
                };
                return lease_terminal(&mut stdout, &mut machine, code);
            }
        };
        let action = match decode(&mut machine, raw) {
            Ok(action) => action,
            Err(()) => {
                lease.take();
                return lease_terminal(&mut stdout, &mut machine, NativeCode::Protocol);
            }
        };
        let result = match action {
            Action::Emit(frame) => write_frame(&mut stdout, frame).map(|()| None),
            Action::AcquireMutationLease { token, project_id } => {
                let acquired = ProjectLease::acquire(&lease_root, &project_id);
                match acquired {
                    Ok(acquired) => {
                        let identity = acquired.identity().to_owned();
                        lease = Some(acquired);
                        machine
                            .ack(ActionResult::MutationLeaseAcquired {
                                token,
                                lease_identity: identity,
                            })
                            .map(Some)
                            .map_err(|_| ())
                    }
                    Err(error) => {
                        let code = map_lease_error(error).code;
                        lease.take();
                        return lease_terminal(&mut stdout, &mut machine, code);
                    }
                }
            }
            Action::ReleaseLease { token } => {
                lease.take();
                lifecycle
                    .lock()
                    .unwrap_or_else(|poison| poison.into_inner())
                    .mark_released();
                machine
                    .ack(ActionResult::LeaseReleased { token })
                    .map(Some)
                    .map_err(|_| ())
            }
            Action::Abort { .. } => {
                lease.take();
                return lease_terminal(&mut stdout, &mut machine, NativeCode::Aborted);
            }
            _ => Err(()),
        };
        match result {
            Ok(Some(Action::Emit(frame))) => {
                if write_frame(&mut stdout, frame).is_err() {
                    return 1;
                }
            }
            Ok(Some(_)) | Ok(None) => {}
            Err(()) => {
                lease.take();
                return lease_terminal(&mut stdout, &mut machine, NativeCode::Protocol);
            }
        }
        if machine.is_terminal() {
            return 0;
        }
    }
}

fn decode(
    machine: &mut ProtocolMachine,
    raw: onepix_fs_guard::protocol::RawLine,
) -> Result<Action, ()> {
    machine.accept_raw_len(raw.consumed).map_err(|_| ())?;
    if raw.bytes.is_empty() {
        return Err(());
    }
    let text = std::str::from_utf8(&raw.bytes).map_err(|_| ())?;
    let input = parse_input_line(text).map_err(|_| ())?;
    machine.accept(input).map_err(|_| ())
}

fn emit_action(
    stdout: &mut DeadlineOutput,
    initial: Result<Action, GuardError>,
    machine: &mut ProtocolMachine,
    executor: &mut PublishExecutor,
) -> Result<(), NativeFailure> {
    let mut action = initial.map_err(|_| NativeFailure::failed(NativeCode::Protocol))?;
    loop {
        match action {
            Action::Emit(frame) => {
                return write_frame(stdout, frame)
                    .map_err(|_| NativeFailure::failed(NativeCode::Io))
            }
            Action::EmitAndAct {
                frame,
                action: next,
            } => {
                write_frame(stdout, frame).map_err(|_| NativeFailure::failed(NativeCode::Io))?;
                action = *next;
            }
            Action::AwaitInput => return Ok(()),
            native_action => {
                let (_, result) = executor.execute(native_action)?;
                action = machine
                    .ack(result)
                    .map_err(|_| NativeFailure::failed(NativeCode::Protocol))?;
            }
        }
    }
}

fn terminal_error(
    stdout: &mut DeadlineOutput,
    machine: &mut ProtocolMachine,
    executor: &PublishExecutor,
    code: NativeCode,
    force_retained: bool,
) -> i32 {
    if executor.is_committed() {
        return 1;
    }
    let frame = if force_retained || executor.has_reserved_slot() {
        machine.terminal_retained(code)
    } else {
        machine.terminal_failed(code)
    };
    if let Ok(Action::Emit(frame)) = frame {
        let _ = write_frame(stdout, frame);
    }
    1
}

fn lease_terminal(
    stdout: &mut DeadlineOutput,
    machine: &mut ProtocolMachine,
    code: NativeCode,
) -> i32 {
    if machine.is_terminal() {
        return 1;
    }
    if let Ok(Action::Emit(frame)) = machine.terminal_failed(code) {
        let _ = write_frame(stdout, frame);
    }
    1
}

fn map_publication_error(error: PublicationError) -> NativeFailure {
    let code = match error.kind() {
        PublicationErrorKind::InvalidRoot | PublicationErrorKind::InvalidRequest => {
            NativeCode::InvalidRequest
        }
        PublicationErrorKind::ReservedPath
        | PublicationErrorKind::ArtifactOrder
        | PublicationErrorKind::ArtifactMismatch => NativeCode::Failed,
        PublicationErrorKind::CapacityFull => NativeCode::CapacityFull,
        PublicationErrorKind::SlotOccupied => NativeCode::SlotOccupied,
        PublicationErrorKind::TargetExists => NativeCode::TargetExists,
        PublicationErrorKind::UnsupportedFilesystem => NativeCode::UnsupportedFilesystem,
        PublicationErrorKind::IdentityChanged => NativeCode::IdentityChanged,
        PublicationErrorKind::Timeout => NativeCode::Timeout,
        PublicationErrorKind::Failed => NativeCode::Io,
    };
    NativeFailure {
        code,
        retained: error.is_retained(),
    }
}

fn map_lease_error(error: LeaseError) -> NativeFailure {
    let code = match error {
        LeaseError::InvalidRoot | LeaseError::InvalidProjectId => NativeCode::InvalidRequest,
        LeaseError::Busy => NativeCode::LeaseBusy,
        LeaseError::Unsupported => NativeCode::UnsupportedFilesystem,
        LeaseError::IdentityChanged => NativeCode::IdentityChanged,
        LeaseError::Failed => NativeCode::Io,
    };
    NativeFailure::failed(code)
}

#[cfg(unix)]
fn stdin_handle(lock: &io::StdinLock<'_>) -> isize {
    use std::os::fd::AsRawFd;
    lock.as_raw_fd() as isize
}

#[cfg(windows)]
fn stdin_handle(lock: &io::StdinLock<'_>) -> isize {
    use std::os::windows::io::AsRawHandle;
    lock.as_raw_handle() as isize
}

#[cfg(unix)]
fn stdout_handle() -> isize {
    use std::os::fd::AsRawFd;
    io::stdout().as_raw_fd() as isize
}

#[cfg(windows)]
fn stdout_handle() -> isize {
    use std::os::windows::io::AsRawHandle;
    io::stdout().as_raw_handle() as isize
}

struct DeadlineOutput {
    output_handle: isize,
    deadline: TotalDeadline,
    lifecycle: SharedLifecycle,
}

impl DeadlineOutput {
    fn new(output_handle: isize, deadline: TotalDeadline, lifecycle: SharedLifecycle) -> Self {
        Self {
            output_handle,
            deadline,
            lifecycle,
        }
    }

    fn frame(&mut self, frame: OutputFrame) -> Result<(), ()> {
        let mut bytes = serde_json::to_vec(&frame).map_err(|_| ())?;
        if bytes.len() > MAX_LINE_BYTES {
            return Err(());
        }
        bytes.push(b'\n');
        let remaining = self
            .deadline
            .remaining()
            .map(|remaining| remaining.min(TERMINAL_WRITE_GRACE))
            .or_else(|| is_timeout_terminal(&frame).then_some(TERMINAL_WRITE_GRACE))
            .ok_or(())?;
        let mut state = self
            .lifecycle
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        if !state.claim_output(&frame) {
            return Err(());
        }
        if onepix_fs_guard::platform::write_output(self.output_handle, &bytes, remaining).is_err() {
            state.abandon_output();
            return Err(());
        }
        Ok(())
    }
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

fn write_frame(out: &mut DeadlineOutput, frame: OutputFrame) -> Result<(), ()> {
    out.frame(frame)
}
