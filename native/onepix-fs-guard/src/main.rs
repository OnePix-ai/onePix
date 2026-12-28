use onepix_fs_guard::deadline::{DeadlineReader, ExecutionLeaseDeadline};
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
    spawn_execution_watchdog, spawn_watchdog, DeadlineOutput, LifecycleState, SharedLifecycle, TotalDeadline,
};
#[cfg(unix)]
use std::io;
use std::path::PathBuf;
use std::sync::Arc;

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
        #[cfg(windows)]
        Cli::VerifySelf => run_verify_self(),
        Cli::Source { project_root, control_input_handle, control_output_handle } =>
            run_source(project_root, control_input_handle, control_output_handle, total_deadline),
        Cli::Record { lease_root, project_root, control_input_handle, control_output_handle } =>
            run_record(lease_root, project_root, control_input_handle, control_output_handle, total_deadline),
        Cli::Workspace {
            lease_root,
            project_root,
            control_input_handle,
            control_output_handle,
        } => run_workspace(
            lease_root,
            project_root,
            control_input_handle,
            control_output_handle,
            total_deadline,
        ),
        Cli::Publish {
            lease_root,
            project_root,
            control_input_handle,
            control_output_handle,
        } => run_publish(
            lease_root,
            project_root,
            control_input_handle,
            control_output_handle,
            total_deadline,
        ),
        Cli::Lease {
            lease_root,
            control_input_handle,
            control_output_handle,
        } => run_lease(
            lease_root,
            control_input_handle,
            control_output_handle,
            total_deadline,
            false,
        ),
        Cli::Execution { lease_root, control_input_handle, control_output_handle } => run_lease(lease_root, control_input_handle, control_output_handle, total_deadline, true),
    }
}

enum Cli {
    Source { project_root: PathBuf, control_input_handle: Option<isize>, control_output_handle: Option<isize> },
    Execution { lease_root: PathBuf, control_input_handle: Option<isize>, control_output_handle: Option<isize> },
    #[cfg(windows)]
    VerifySelf,
    Record {
        lease_root: PathBuf,
        project_root: PathBuf,
        control_input_handle: Option<isize>,
        control_output_handle: Option<isize>,
    },
    Workspace {
        lease_root: PathBuf,
        project_root: PathBuf,
        control_input_handle: Option<isize>,
        control_output_handle: Option<isize>,
    },
    Publish {
        lease_root: PathBuf,
        project_root: PathBuf,
        control_input_handle: Option<isize>,
        control_output_handle: Option<isize>,
    },
    Lease {
        lease_root: PathBuf,
        control_input_handle: Option<isize>,
        control_output_handle: Option<isize>,
    },
}

impl Cli {
    fn parse(arguments: impl Iterator<Item = std::ffi::OsString>) -> Result<Self, ()> {
        let args = arguments.collect::<Vec<_>>();
        match args.first().and_then(|value| value.to_str()) {
            #[cfg(windows)]
            Some("verify-self") if args.len() == 1 => Ok(Self::VerifySelf),
            Some("source") if args.len() == publish_argument_count() => {
                let (_, project_root, control_input_handle, control_output_handle) = parse_publish_arguments(&args)?;
                Ok(Self::Source { project_root, control_input_handle, control_output_handle })
            }
            Some("record") if args.len() == publish_argument_count() => {
                let (root, project_root, control_input_handle, control_output_handle) = parse_publish_arguments(&args)?;
                if project_root != root && project_root.parent() != Some(root.as_path()) { return Err(()); }
                Ok(Self::Record { lease_root:root, project_root, control_input_handle, control_output_handle })
            }
            Some("workspace") if args.len() == publish_argument_count() => {
                let (lease_root, project_root, control_input_handle, control_output_handle) =
                    parse_publish_arguments(&args)?;
                Ok(Self::Workspace {
                    lease_root,
                    project_root,
                    control_input_handle,
                    control_output_handle,
                })
            }
            Some("publish") if args.len() == publish_argument_count() => {
                let (lease_root, project_root, control_input_handle, control_output_handle) =
                    parse_publish_arguments(&args)?;
                Ok(Self::Publish {
                    lease_root,
                    project_root,
                    control_input_handle,
                    control_output_handle,
                })
            }
            Some("execution") if args.len() == lease_argument_count() && args[1] == "--lease-root" => {
                let (lease_root, control_input_handle, control_output_handle) = parse_lease_arguments(&args)?;
                if lease_root.file_name().and_then(|value|value.to_str()) != Some("creation-execution-leases-v1") { return Err(()); }
                Ok(Self::Execution { lease_root, control_input_handle, control_output_handle })
            }
            Some("lease") if args.len() == lease_argument_count() && args[1] == "--lease-root" => {
                let (lease_root, control_input_handle, control_output_handle) =
                    parse_lease_arguments(&args)?;
                Ok(Self::Lease {
                    lease_root,
                    control_input_handle,
                    control_output_handle,
                })
            }
            _ => Err(()),
        }
    }
}

#[cfg(windows)]
fn run_verify_self() -> i32 {
    use std::io::Write as _;

    let inspection = match onepix_fs_guard::platform::inspect_current_executable() {
        Ok(inspection) => inspection,
        Err(_) => return 1,
    };
    let wire = format!(
        "{{\"acl_safe\":{},\"executable_type\":{},\"reparse_point\":{},\"schema_version\":1}}\n",
        inspection.acl_safe, inspection.executable_type, inspection.reparse_point,
    );
    if std::io::stdout().write_all(wire.as_bytes()).is_err() {
        return 1;
    }
    if inspection.acl_safe && inspection.executable_type && !inspection.reparse_point {
        0
    } else {
        1
    }
}

#[cfg(unix)]
const fn publish_argument_count() -> usize {
    5
}

#[cfg(windows)]
const fn publish_argument_count() -> usize {
    9
}

#[cfg(unix)]
const fn lease_argument_count() -> usize {
    3
}

#[cfg(windows)]
const fn lease_argument_count() -> usize {
    7
}

#[cfg(unix)]
fn parse_publish_arguments(
    args: &[std::ffi::OsString],
) -> Result<(PathBuf, PathBuf, Option<isize>, Option<isize>), ()> {
    let flags = [(args[1].to_str(), &args[2]), (args[3].to_str(), &args[4])];
    let mut lease_root = None;
    let mut project_root = None;
    for (flag, value) in flags {
        match flag {
            Some("--lease-root") if lease_root.is_none() => lease_root = Some(PathBuf::from(value)),
            Some("--project-root") if project_root.is_none() => {
                project_root = Some(PathBuf::from(value))
            }
            _ => return Err(()),
        }
    }
    Ok((
        lease_root.filter(|path| path.is_absolute()).ok_or(())?,
        project_root.filter(|path| path.is_absolute()).ok_or(())?,
        None,
        None,
    ))
}

#[cfg(unix)]
fn parse_lease_arguments(
    args: &[std::ffi::OsString],
) -> Result<(PathBuf, Option<isize>, Option<isize>), ()> {
    let lease_root = PathBuf::from(&args[2]);
    lease_root
        .is_absolute()
        .then_some((lease_root, None, None))
        .ok_or(())
}

#[cfg(windows)]
fn parse_publish_arguments(
    args: &[std::ffi::OsString],
) -> Result<(PathBuf, PathBuf, Option<isize>, Option<isize>), ()> {
    let mut lease_root = None;
    let mut project_root = None;
    let mut input = None;
    let mut output = None;
    for pair in args[1..].chunks_exact(2) {
        match pair[0].to_str() {
            Some("--lease-root") if lease_root.is_none() => {
                lease_root = Some(PathBuf::from(&pair[1]))
            }
            Some("--project-root") if project_root.is_none() => {
                project_root = Some(PathBuf::from(&pair[1]))
            }
            Some("--control-input-handle") if input.is_none() => {
                input = Some(parse_control_handle(&pair[1], "stdio-input", true)?)
            }
            Some("--control-output-handle") if output.is_none() => {
                output = Some(parse_control_handle(&pair[1], "stdio-output", false)?)
            }
            _ => return Err(()),
        }
    }
    Ok((
        lease_root.filter(|path| path.is_absolute()).ok_or(())?,
        project_root.filter(|path| path.is_absolute()).ok_or(())?,
        Some(input.ok_or(())?),
        Some(output.ok_or(())?),
    ))
}

#[cfg(windows)]
fn parse_lease_arguments(
    args: &[std::ffi::OsString],
) -> Result<(PathBuf, Option<isize>, Option<isize>), ()> {
    let mut lease_root = None;
    let mut input = None;
    let mut output = None;
    for pair in args[1..].chunks_exact(2) {
        match pair[0].to_str() {
            Some("--lease-root") if lease_root.is_none() => {
                lease_root = Some(PathBuf::from(&pair[1]))
            }
            Some("--control-input-handle") if input.is_none() => {
                input = Some(parse_control_handle(&pair[1], "stdio-input", true)?)
            }
            Some("--control-output-handle") if output.is_none() => {
                output = Some(parse_control_handle(&pair[1], "stdio-output", false)?)
            }
            _ => return Err(()),
        }
    }
    Ok((
        lease_root.filter(|path| path.is_absolute()).ok_or(())?,
        Some(input.ok_or(())?),
        Some(output.ok_or(())?),
    ))
}

#[cfg(windows)]
fn parse_control_handle(
    value: &std::ffi::OsString,
    expected: &str,
    input: bool,
) -> Result<isize, ()> {
    use windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE;
    use windows_sys::Win32::System::Console::{GetStdHandle, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE};

    if value.to_str() != Some(expected) {
        return Err(());
    }
    let identifier = if input {
        STD_INPUT_HANDLE
    } else {
        STD_OUTPUT_HANDLE
    };
    let handle = unsafe { GetStdHandle(identifier) };
    if handle.is_null() || handle == INVALID_HANDLE_VALUE {
        return Err(());
    }
    Ok(handle as isize)
}

struct PublishExecutor {
    lease_root: PathBuf,
    project_root_path: PathBuf,
    lease: Option<ProjectLease>,
    project: Option<GuardedProjectRoot>,
    request: Option<onepix_fs_guard::protocol::LeaseRequest>,
    session: Option<PublicationSession>,
    reserved_ever: bool,
    completed: bool,
    lifecycle: SharedLifecycle,
    deadline: TotalDeadline,
}

#[derive(Debug, Clone, Copy)]
struct NativeFailure {
    code: NativeCode,
    retained: bool,
}

impl NativeFailure {
    fn retained(code: NativeCode) -> Self { Self { code, retained: true } }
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
            completed: false,
            lifecycle,
            deadline,
        }
    }

    fn has_reserved_slot(&self) -> bool {
        self.reserved_ever
    }

    fn is_completed(&self) -> bool {
        self.completed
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
                            protocol_version: PROTOCOL_VERSION.into(),
                            project_id: request.project_id.clone(),
                            task_id: request.task_id.clone(),
                            output_owner_task_id: request.output_owner_task_id.clone(),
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
                self.completed = true;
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
                    output_owner_task_id: request.publication.output_owner_task_id,
                    attempt_id: request.publication.attempt_id,
                    slot: request.publication.slot,
                    manifest_sha256: request.publication.manifest_sha256,
                };
                let result = if request.reconcile {
                    project.reconcile_original(&publication,&request.artifacts)
                } else {project.probe_committed_exact(&publication,&request.artifacts)}.map_err(map_publication_error)?;
                match result {
                    ProbeOutcome::ExactPublicationProof(_) => {
                        if request.reconcile {
                            if self.deadline.is_expired() || !self.lifecycle.mark_committed(){return Err(NativeFailure::retained(NativeCode::Timeout));}
                            self.completed=true;
                            Ok((token,ActionResult::OriginalReconciled{token}))
                        } else {
                            if !self.lifecycle.mark_released(){return Err(NativeFailure::retained(NativeCode::Timeout));}
                            self.completed=true;
                            Ok((token,ActionResult::ExactPublicationProof{token}))
                        }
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

fn run_publish(
    lease_root: PathBuf,
    project_root: PathBuf,
    provided_input_handle: Option<isize>,
    provided_output_handle: Option<isize>,
    total_deadline: TotalDeadline,
) -> i32 {
    let lifecycle = Arc::new(LifecycleState::default());
    let output_handle = match control_output_handle(provided_output_handle) {
        Ok(handle) => handle,
        Err(()) => return 1,
    };
    if onepix_fs_guard::platform::prepare_output(output_handle).is_err() {
        return 1;
    }
    spawn_watchdog(total_deadline, lifecycle.clone(), output_handle);
    let mut machine = ProtocolMachine::new();
    let mut executor =
        PublishExecutor::new(lease_root, project_root, lifecycle.clone(), total_deadline);
    let handle = match control_input_handle(provided_input_handle) {
        Ok(handle) => handle,
        Err(()) => return 1,
    };
    let mut reader =
        BoundedLineReader::new(DeadlineReader::new(handle, total_deadline), MAX_LINE_BYTES);
    let mut stdout = DeadlineOutput::new(output_handle, total_deadline, lifecycle.clone());
    loop {
        let raw = match reader.next_line() {
            Ok(Some(raw)) => raw,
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
            Ok(action) => {
                reader.reader_mut().mark_frame();
                action
            }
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
        let acquired_publication_lease = matches!(&action, Action::AcquireLease { .. });
        if let Err(error) = emit_action(&mut stdout, Ok(action), &mut machine, &mut executor) {
            if machine.is_terminal() || executor.is_completed() {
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
        if acquired_publication_lease {
            reader.reader_mut().mark_publication_lease_acquired();
        }
        if machine.is_terminal() {
            return if executor.is_completed() { 0 } else { 1 };
        }
    }
}

fn run_lease(
    lease_root: PathBuf,
    provided_input_handle: Option<isize>,
    provided_output_handle: Option<isize>,
    total_deadline: TotalDeadline,
    execution: bool,
) -> i32 {
    let lifecycle = Arc::new(LifecycleState::default());
    let output_handle = match control_output_handle(provided_output_handle) {
        Ok(handle) => handle,
        Err(()) => return 1,
    };
    if onepix_fs_guard::platform::prepare_output(output_handle).is_err() {
        return 1;
    }
    let execution_deadline = execution.then(|| Arc::new(ExecutionLeaseDeadline::new()));
    if let Some(deadline) = &execution_deadline {
        spawn_execution_watchdog(deadline.clone(), lifecycle.clone(), output_handle);
    } else {
        spawn_watchdog(total_deadline, lifecycle.clone(), output_handle);
    }
    let mut machine = ProtocolMachine::new_lease();
    let mut lease: Option<ProjectLease> = None;
    let handle = match control_input_handle(provided_input_handle) {
        Ok(handle) => handle,
        Err(()) => return 1,
    };
    let input = match &execution_deadline {
        Some(deadline) => DeadlineReader::execution(handle, deadline.clone()),
        None => DeadlineReader::new(handle, total_deadline),
    };
    let mut reader = BoundedLineReader::new(input, MAX_LINE_BYTES);
    let mut stdout = if execution {
        DeadlineOutput::execution(output_handle, lifecycle.clone())
    } else { DeadlineOutput::new(output_handle, total_deadline, lifecycle.clone()) };
    loop {
        let raw = match reader.next_line() {
            Ok(Some(raw)) => raw,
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
            Ok(action) => {
                reader.reader_mut().mark_frame();
                action
            }
            Err(()) => {
                lease.take();
                return lease_terminal(&mut stdout, &mut machine, NativeCode::Protocol);
            }
        };
        let result = match action {
            Action::Emit(frame) => write_frame(&mut stdout, frame)
                .map(|()| None)
                .map_err(|_| ()),
            Action::AcquireMutationLease { token, project_id } => {
                if execution && !onepix_fs_guard::lease::valid_execution_key(&project_id) {
                    return lease_terminal(&mut stdout, &mut machine, NativeCode::Protocol);
                }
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
                lifecycle.mark_released();
                machine
                    .ack(ActionResult::LeaseReleased { token })
                    .map(Some)
                    .map_err(|_| ())
            }
            Action::KeepAlive { token } if lease.is_some() => {
                if lease.as_ref().unwrap().verify().is_err() {
                    return lease_terminal(&mut stdout, &mut machine, NativeCode::Protocol);
                }
                machine.ack(ActionResult::LeaseAlive { token }).map(Some).map_err(|_| ())
            },
            Action::Abort { .. } => {
                lease.take();
                return lease_terminal(&mut stdout, &mut machine, NativeCode::Aborted);
            }
            _ => Err(()),
        };
        // Rejected/partial/out-of-order input never renews ownership. The held
        // keepalive branch above has verified the exact original OS lock.
        if result.is_ok() && !machine.is_terminal() {
            if let Some(deadline) = &execution_deadline {
                if !deadline.accepted_frame(lease.is_some()) {
                    lease.take();
                    return lease_terminal(&mut stdout, &mut machine, NativeCode::Timeout);
                }
            }
        }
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
    if executor.is_completed() {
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
fn control_input_handle(_provided: Option<isize>) -> Result<isize, ()> {
    use std::os::fd::AsRawFd;
    Ok(io::stdin().as_raw_fd() as isize)
}

#[cfg(windows)]
fn control_input_handle(provided: Option<isize>) -> Result<isize, ()> {
    let handle = provided.ok_or(())?;
    onepix_fs_guard::platform::validate_control_handle(handle).map_err(|_| ())?;
    Ok(handle)
}

#[cfg(unix)]
fn control_output_handle(_provided: Option<isize>) -> Result<isize, ()> {
    use std::os::fd::AsRawFd;
    Ok(io::stdout().as_raw_fd() as isize)
}

#[cfg(windows)]
fn control_output_handle(provided: Option<isize>) -> Result<isize, ()> {
    let handle = provided.ok_or(())?;
    onepix_fs_guard::platform::validate_control_handle(handle).map_err(|_| ())?;
    Ok(handle)
}

fn write_frame(
    out: &mut DeadlineOutput,
    frame: OutputFrame,
) -> Result<(), onepix_fs_guard::supervisor::OutputClosed> {
    out.frame(frame)
}

fn run_workspace(
    lease_root: PathBuf,
    project_root: PathBuf,
    input: Option<isize>,
    output: Option<isize>,
    deadline: TotalDeadline,
) -> i32 {
    let input = match control_input_handle(input) {
        Ok(h) => h,
        Err(_) => return 1,
    };
    let output = match control_output_handle(output) {
        Ok(h) => h,
        Err(_) => return 1,
    };
    if onepix_fs_guard::platform::prepare_output(output).is_err() {
        return 1;
    }
    let mut reader = BoundedLineReader::new(
        DeadlineReader::new(input, deadline),
        onepix_fs_guard::workspace::MAX_FRAME,
    );
    let mut workspace = onepix_fs_guard::workspace::Workspace::new(&lease_root, &project_root);
    loop {
        let raw = match reader.next_line() {
            Ok(Some(line)) => line,
            _ => return 1,
        };
        let frame = match onepix_fs_guard::workspace::decode_frame(&raw.bytes) {
            Ok(frame) => frame,
            Err(_) => {
                // Only a complete bounded frame gets a structured refusal. Keep
                // the original deadline and never admit the rejected frame.
                if raw.consumed != raw.bytes.len() + 1 { return 1; }
                let Some(remaining) = deadline.remaining().filter(|value| !value.is_zero()) else { return 1; };
                if onepix_fs_guard::platform::write_output(
                    output,
                    b"{\"schema_version\":2,\"type\":\"error\",\"code\":\"denied\"}\n",
                    remaining.min(std::time::Duration::from_secs(5)),
                ).is_err() { return 1; }
                return 1;
            }
        };
        reader.reader_mut().mark_frame();
        if deadline.is_expired() {
            return 1;
        }
        let result = workspace.frame(frame);
        // Only the validated prepared-ready bound keepalive is a noop.
        if result.is_null() { continue; }
        let mut bytes = match serde_json::to_vec(&result) {
            Ok(bytes) => bytes,
            Err(_) => return 1,
        };
        bytes.push(b'\n');
        if onepix_fs_guard::platform::write_output(
            output,
            &bytes,
            std::time::Duration::from_secs(5),
        )
        .is_err()
        {
            return 1;
        }
        if workspace.terminal() {
            return if result["type"] == "error" { 1 } else { 0 };
        }
    }
}

fn run_record(root: PathBuf,path: PathBuf, input: Option<isize>, output: Option<isize>, deadline: TotalDeadline) -> i32 {
    let input = match control_input_handle(input) { Ok(value) => value, Err(_) => return 1 };
    let output = match control_output_handle(output) { Ok(value) => value, Err(_) => return 1 };
    if onepix_fs_guard::platform::prepare_output(output).is_err() { return 1; }
    let mut reader = BoundedLineReader::new(DeadlineReader::new(input, deadline), onepix_fs_guard::record::MAX_FRAME);
    let original = match onepix_fs_guard::platform::duplicate_original_handle() { Ok(file) => file, Err(_) => return 1 };
    let mut session = onepix_fs_guard::record::Session::with_root(&root,&path, original);
    loop {
        // EOF from the parent drops the actual OS lock, including after SIGKILL.
        let raw = match reader.next_line() { Ok(Some(raw)) => raw, _ => return 1 };
        let frame = match serde_json::from_slice::<onepix_fs_guard::record::Frame>(&raw.bytes) { Ok(frame) => frame, Err(_) => return 1 };
        reader.reader_mut().mark_frame();
        if deadline.is_expired() { return 1; }
        let (response, failed) = match session.handle(frame) {
            Ok(None) => continue,
            Ok(Some(value)) => (value, false),
            Err(code) => (serde_json::json!({ "schema_version": 2, "type": "error", "code": code }), true),
        };
        let mut bytes = match serde_json::to_vec(&response) { Ok(value) => value, Err(_) => return 1 };
        bytes.push(b'\n');
        if onepix_fs_guard::platform::write_output(output, &bytes, std::time::Duration::from_secs(5)).is_err() { return 1; }
        if failed || session.released() { return if failed { 1 } else { 0 }; }
    }
}

fn run_source(path: PathBuf, input: Option<isize>, output: Option<isize>, deadline: TotalDeadline) -> i32 {
    let input = match control_input_handle(input) { Ok(value) => value, Err(_) => return 1 };
    let output = match control_output_handle(output) { Ok(value) => value, Err(_) => return 1 };
    if onepix_fs_guard::platform::prepare_output(output).is_err() { return 1; }
    let mut reader = BoundedLineReader::new(DeadlineReader::new(input, deadline), 65536);
    let original = match onepix_fs_guard::platform::duplicate_original_handle() { Ok(file) => file, Err(_) => return 1 };
    let mut session = onepix_fs_guard::source::Session::new(&path, original);
    loop {
        // EOF from the parent drops the actual OS lock, including after SIGKILL.
        let raw = match reader.next_line() { Ok(Some(raw)) => raw, _ => return 1 };
        let frame = match serde_json::from_slice::<onepix_fs_guard::source::Frame>(&raw.bytes) { Ok(frame) => frame, Err(_) => return 1 };
        reader.reader_mut().mark_frame();
        if deadline.is_expired() { return 1; }
        let (response, failed) = match session.handle(frame) {
            Ok(None) => continue,
            Ok(Some(value)) => (value, false),
            Err(code) => (serde_json::json!({ "schema_version": 2, "type": "error", "code": code }), true),
        };
        let mut bytes = match serde_json::to_vec(&response) { Ok(value) => value, Err(_) => return 1 };
        bytes.push(b'\n');
        if onepix_fs_guard::platform::write_output(output, &bytes, std::time::Duration::from_secs(5)).is_err() { return 1; }
        if failed || session.released() { return if failed { 1 } else { 0 }; }
    }
}

#[cfg(all(test, unix))]
mod execution_lease_lifecycle_tests {
    use super::*;
    use std::fs::{File, OpenOptions};
    use std::io::{BufRead, BufReader, Write};
    use std::os::fd::{AsRawFd, FromRawFd};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

    struct LeaseChild {
        pid: i32,
        input: Option<File>,
        output: BufReader<File>,
        evidence: File,
        root: PathBuf,
        joined: bool,
        started: Instant,
    }

    impl LeaseChild {
        fn start(execution: bool, total: Duration) -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let root = std::env::temp_dir().join(format!(
                "onepix-execution-lifecycle-{}-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed),
                SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
            ));
            std::fs::create_dir(&root).unwrap();
            let root = std::fs::canonicalize(root).unwrap();
            let mut input = [-1; 2];
            let mut output = [-1; 2];
            assert_eq!(unsafe { libc::pipe(input.as_mut_ptr()) }, 0);
            assert_eq!(unsafe { libc::pipe(output.as_mut_ptr()) }, 0);
            let pid = unsafe { libc::fork() };
            assert_ne!(pid, -1);
            if pid == 0 {
                unsafe {
                    libc::close(input[1]);
                    libc::close(output[0]);
                    libc::dup2(input[0], libc::STDIN_FILENO);
                    libc::dup2(output[1], libc::STDOUT_FILENO);
                    libc::close(input[0]);
                    libc::close(output[1]);
                }
                let code = run_lease(root, None, None, TotalDeadline::after(total), execution);
                unsafe { libc::_exit(code) };
            }
            unsafe { libc::close(input[0]); libc::close(output[1]); }
            let mut evidence = OpenOptions::new().create_new(true).write(true)
                .open(root.join("native-boundary.jsonl")).unwrap();
            writeln!(evidence, "{}", serde_json::json!({"event":"start","pid":pid,"execution":execution,"controlled_total_ms":total.as_millis()})).unwrap();
            Self {
                pid,
                input: Some(unsafe { File::from_raw_fd(input[1]) }),
                output: BufReader::new(unsafe { File::from_raw_fd(output[0]) }),
                evidence,
                root,
                joined: false,
                started: Instant::now(),
            }
        }

        fn send(&mut self, frame: serde_json::Value) {
            writeln!(self.input.as_mut().unwrap(), "{frame}").unwrap();
        }

        fn frame(&mut self) -> serde_json::Value {
            let mut line = String::new();
            let count = self.output.read_line(&mut line).unwrap();
            if count == 0 {
                writeln!(self.evidence, "{}", serde_json::json!({"event":"stdout_eof","elapsed_ms":self.started.elapsed().as_millis()})).unwrap();
            }
            assert_ne!(count, 0, "live ownership must not terminate before its accepted heartbeat or release");
            let frame: serde_json::Value = serde_json::from_str(&line).unwrap();
            writeln!(self.evidence, "{}", serde_json::json!({"event":"frame","value":frame,"elapsed_ms":self.started.elapsed().as_millis()})).unwrap();
            frame
        }

        fn acquire(&mut self, key: &str) {
            self.send(serde_json::json!({"frame_sequence":0,"type":"hello","protocol_version":PROTOCOL_VERSION}));
            assert_eq!(self.frame()["type"], "ready");
            self.send(serde_json::json!({"frame_sequence":1,"type":"lease","project_id":key}));
            assert_eq!(self.frame()["type"], "lease-acquired");
        }

        fn join(&mut self) -> i32 {
            self.input.take();
            let mut status = 0;
            assert_eq!(unsafe { libc::waitpid(self.pid, &mut status, 0) }, self.pid);
            self.joined = true;
            let code = libc::WEXITSTATUS(status);
            writeln!(self.evidence, "{}", serde_json::json!({"event":"waitpid","code":code,"raw_status":status,"elapsed_ms":self.started.elapsed().as_millis()})).unwrap();
            code
        }

        fn terminal(&mut self, code: &str) {
            let frame = self.frame();
            assert_eq!(frame["type"], "failed");
            assert_eq!(frame["code"], code);
            let mut trailing = String::new();
            assert_eq!(self.output.read_line(&mut trailing).unwrap(), 0);
            assert_eq!(self.join(), 1);
        }
    }

    impl Drop for LeaseChild {
        fn drop(&mut self) {
            if !self.joined {
                unsafe { libc::kill(self.pid, libc::SIGKILL); }
                let mut status = 0;
                unsafe { libc::waitpid(self.pid, &mut status, 0); }
                let _ = writeln!(self.evidence, "{}", serde_json::json!({"event":"failure_cleanup_waitpid","raw_status":status}));
            }
            // Retain this invocation's real lock and trace; never copy historical evidence.
        }
    }

    #[test]
    fn execution_lease_healthy_owner_crosses_operation_total_and_releases_original_lock() {
        let key = format!("task_session_{}", "a".repeat(26));
        let mut child = LeaseChild::start(true, Duration::from_millis(400));
        child.acquire(&key);
        for sequence in 2..=9 {
            std::thread::sleep(Duration::from_millis(100));
            let unsolicited = onepix_fs_guard::platform::wait_readable(
                child.output.get_ref().as_raw_fd() as isize, Duration::ZERO
            ).unwrap();
            if !unsolicited {
                child.send(serde_json::json!({"frame_sequence":sequence,"type":"keepalive"}));
            }
            let frame = child.frame();
            assert_eq!(frame["type"], "lease-alive", "healthy execution ownership must outlive the unrelated operation total deadline");
            assert_eq!(frame["frame_sequence"], sequence);
            assert!(matches!(ProjectLease::acquire(&child.root, &key), Err(LeaseError::Busy)));
        }
        child.send(serde_json::json!({"frame_sequence":10,"type":"release"}));
        assert_eq!(child.frame()["type"], "released");
        assert_eq!(child.join(), 0);
        ProjectLease::acquire(&child.root, &key).unwrap();
    }

    #[test]
    fn execution_lease_survives_a_busy_owner_beyond_the_payload_idle_limit() {
        let key = format!("task_session_{}", "p".repeat(26));
        let mut child = LeaseChild::start(true, Duration::from_millis(400));
        child.acquire(&key);
        std::thread::sleep(onepix_fs_guard::deadline::MAX_IDLE_FRAME_INTERVAL + Duration::from_millis(350));
        assert!(matches!(ProjectLease::acquire(&child.root, &key), Err(LeaseError::Busy)));
        child.send(serde_json::json!({"frame_sequence":2,"type":"keepalive"}));
        assert_eq!(child.frame()["type"], "lease-alive");
        child.send(serde_json::json!({"frame_sequence":3,"type":"release"}));
        assert_eq!(child.frame()["type"], "released");
        assert_eq!(child.join(), 0);
        ProjectLease::acquire(&child.root, &key).unwrap();
    }

    #[test]
    fn execution_lease_idle_owner_expires_and_releases_original_lock() {
        let key = format!("task_{}", "b".repeat(26));
        let mut child = LeaseChild::start(true, Duration::from_millis(400));
        child.acquire(&key);
        child.terminal("TIMEOUT");
        let timeout = onepix_fs_guard::deadline::EXECUTION_HEARTBEAT_TIMEOUT;
        assert!(child.started.elapsed() >= timeout);
        assert!(child.started.elapsed() < timeout + Duration::from_secs(2));
        ProjectLease::acquire(&child.root, &key).unwrap();
    }

    #[test]
    fn execution_lease_eof_and_abort_release_without_refilling_authority() {
        let key = format!("task_{}", "c".repeat(26));
        for abort in [false, true] {
            let mut child = LeaseChild::start(true, Duration::from_millis(400));
            child.acquire(&key);
            if abort {
                child.send(serde_json::json!({"frame_sequence":2,"type":"abort"}));
            } else { child.input.take(); }
            child.terminal(if abort { "ABORTED" } else { "PARENT_CLOSED" });
            assert!(child.started.elapsed() < onepix_fs_guard::deadline::MAX_IDLE_FRAME_INTERVAL);
            ProjectLease::acquire(&child.root, &key).unwrap();
        }
    }

    #[test]
    fn execution_lease_rejects_sequence_malformed_and_foreign_key() {
        let key = format!("task_{}", "d".repeat(26));
        for malformed in [false, true] {
            let mut child = LeaseChild::start(true, Duration::from_millis(400));
            child.acquire(&key);
            if malformed { writeln!(child.input.as_mut().unwrap(), "{{bad}}").unwrap(); }
            else { child.send(serde_json::json!({"frame_sequence":3,"type":"keepalive"})); }
            child.terminal("PROTOCOL");
            ProjectLease::acquire(&child.root, &key).unwrap();
        }
        let mut child = LeaseChild::start(true, Duration::from_millis(400));
        child.send(serde_json::json!({"frame_sequence":0,"type":"hello","protocol_version":PROTOCOL_VERSION}));
        assert_eq!(child.frame()["type"], "ready");
        child.send(serde_json::json!({"frame_sequence":1,"type":"lease","project_id":"project-a"}));
        child.terminal("PROTOCOL");
    }

    #[test]
    fn execution_lease_changed_original_lock_cannot_renew_liveness() {
        use sha2::{Digest, Sha256};
        let key = format!("task_{}", "e".repeat(26));
        let mut child = LeaseChild::start(true, Duration::from_millis(400));
        child.acquire(&key);
        let lock = child.root.join(format!("lease-{:x}.lock", Sha256::digest(key.as_bytes())));
        std::fs::rename(&lock, child.root.join("retained-original.lock")).unwrap();
        File::create(lock).unwrap();
        child.send(serde_json::json!({"frame_sequence":2,"type":"keepalive"}));
        child.terminal("PROTOCOL");
    }

    #[test]
    fn ordinary_mutation_lease_still_expires_with_healthy_keepalives() {
        let mut child = LeaseChild::start(false, Duration::from_millis(250));
        child.acquire("project-a");
        for sequence in 2..=3 {
            child.send(serde_json::json!({"frame_sequence":sequence,"type":"keepalive"}));
            assert_eq!(child.frame()["type"], "lease-alive");
        }
        let mut terminal = String::new();
        child.output.read_line(&mut terminal).unwrap();
        // Reader/watchdog terminal arbitration can finish before an output is
        // written. The ordinary lifetime must still end at its original fence.
        assert_eq!(child.join(), 1);
        assert!(child.started.elapsed() < Duration::from_secs(1));
        ProjectLease::acquire(&child.root, "project-a").unwrap();
    }
}
