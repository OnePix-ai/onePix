use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::de::{DeserializeSeed, MapAccess, Visitor};
use serde::{Deserialize, Deserializer, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::BTreeSet, fmt};

pub const PROTOCOL_VERSION: &str = "2.0";
pub const MAX_ARTIFACTS: usize = 16_384;
pub const MAX_CHUNK_BYTES: usize = 256 * 1024;
pub const MAX_PUBLICATION_BYTES: u64 = 512 * 1024 * 1024;
pub const MAX_RELATIVE_PATH_BYTES: usize = 4_096;
pub const MAX_SEGMENT_BYTES: usize = 255;

const fn checked_add(a: u64, b: u64) -> u64 {
    match a.checked_add(b) {
        Some(value) => value,
        None => panic!("protocol limit overflow"),
    }
}
const fn checked_mul(a: u64, b: u64) -> u64 {
    match a.checked_mul(b) {
        Some(value) => value,
        None => panic!("protocol limit overflow"),
    }
}

// A valid artifact has at least one byte when it has chunks.  The chunk count is
// therefore maximised by MAX_ARTIFACTS one-byte artifacts plus full chunks for
// the remaining publication bytes.
pub const MAX_CHUNKS: u64 = checked_add(
    MAX_ARTIFACTS as u64,
    (MAX_PUBLICATION_BYTES - MAX_ARTIFACTS as u64) / MAX_CHUNK_BYTES as u64,
);
pub const MAX_CHUNK_BASE64_BYTES: u64 = checked_mul((MAX_CHUNK_BYTES as u64 + 2) / 3, 4);
// This excludes base64 and covers the JSON keys, quotes, maximum decimal field
// values, and the terminating newline of a chunk NDJSON frame.
pub const MAX_CHUNK_FRAME_OVERHEAD_BYTES: u64 = 256;
// Paths cannot contain JSON-escaped bytes, so 180 bytes/spec plus the outer
// frame is a conservative compact-JSON bound, including its newline.
pub const MAX_MANIFEST_LINE_BYTES: usize = MAX_ARTIFACTS * (MAX_RELATIVE_PATH_BYTES + 180) + 129;
// Hello, publish, and commit are small fixed metadata frames. This allowance
// includes their newlines and remains independent of artifact payload volume.
pub const MAX_FIXED_INPUT_BYTES: u64 = 16 * 1024;
// For chunk lengths l_i, sum(4 * ceil(l_i / 3)) is bounded by
// 4 * floor((sum(l_i) + 2 * number_of_chunks) / 3). This is finite because
// canonical framing bounds both total publication bytes and chunk count.
pub const MAX_AGGREGATE_BASE64_BYTES: u64 = checked_mul(
    (checked_add(MAX_PUBLICATION_BYTES, checked_mul(2, MAX_CHUNKS))) / 3,
    4,
);
pub const MAX_WIRE_BYTES: u64 = checked_add(
    checked_add(
        checked_add(
            MAX_AGGREGATE_BASE64_BYTES,
            checked_mul(MAX_CHUNKS, MAX_CHUNK_FRAME_OVERHEAD_BYTES),
        ),
        MAX_MANIFEST_LINE_BYTES as u64,
    ),
    MAX_FIXED_INPUT_BYTES,
);
// A single valid line is either the complete manifest or one largest chunk.
pub const MAX_LINE_BYTES: usize = if MAX_MANIFEST_LINE_BYTES
    > (MAX_CHUNK_BASE64_BYTES + MAX_CHUNK_FRAME_OVERHEAD_BYTES) as usize
{
    MAX_MANIFEST_LINE_BYTES
} else {
    (MAX_CHUNK_BASE64_BYTES + MAX_CHUNK_FRAME_OVERHEAD_BYTES) as usize
};
pub const MAX_OUTPUT_BYTES: u64 = 4 * 1024 * 1024;

pub struct BoundedLineReader<R> {
    reader: R,
    limit: usize,
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawLine {
    pub bytes: Vec<u8>,
    pub consumed: usize,
}
impl<R: std::io::Read> BoundedLineReader<R> {
    pub fn new(reader: R, limit: usize) -> Self {
        Self { reader, limit }
    }
    pub fn next_line(&mut self) -> Result<Option<RawLine>, GuardError> {
        let mut line = Vec::new();
        let mut one = [0_u8; 1];
        loop {
            let read = self.reader.read(&mut one).map_err(|error| {
                if error.kind() == std::io::ErrorKind::TimedOut {
                    GuardError::Timeout
                } else {
                    GuardError::MalformedFrame
                }
            })?;
            match read {
                0 => {
                    return if line.is_empty() {
                        Ok(None)
                    } else {
                        Ok(Some(RawLine {
                            consumed: line.len(),
                            bytes: line,
                        }))
                    }
                }
                1 if one[0] == b'\n' => {
                    return Ok(Some(RawLine {
                        consumed: line.len() + 1,
                        bytes: line,
                    }))
                }
                1 => {
                    if line.len() >= self.limit {
                        return Err(GuardError::InputBudgetExceeded);
                    }
                    line.push(one[0]);
                }
                _ => unreachable!(),
            }
        }
    }

    pub fn reader_mut(&mut self) -> &mut R {
        &mut self.reader
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GuardError {
    MalformedFrame,
    ProtocolVersion,
    UnexpectedFrame,
    TerminalFrame,
    PendingAction,
    InvalidManifest,
    ManifestDigestMismatch,
    InvalidPath,
    ArtifactOrder,
    InvalidBase64,
    ChunkTooLarge,
    PublicationTooLarge,
    InputBudgetExceeded,
    OutputBudgetExceeded,
    AckMismatch,
    Timeout,
}
impl fmt::Display for GuardError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("native protocol rejected input")
    }
}
impl std::error::Error for GuardError {}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "type", deny_unknown_fields)]
pub enum InputFrame {
    #[serde(rename = "hello")]
    Hello {
        frame_sequence: u64,
        protocol_version: String,
    },
    #[serde(rename = "publish")]
    Publish {
        frame_sequence: u64,
        project_id: String,
        task_id: String,
        output_owner_task_id: String,
        attempt_id: String,
        expected_revision: u64,
        slot: u8,
        manifest_sha256: String,
    },
    #[serde(rename = "lease")]
    Lease {
        frame_sequence: u64,
        project_id: String,
    },
    #[serde(rename = "manifest")]
    Manifest {
        frame_sequence: u64,
        artifacts: Vec<ArtifactSpec>,
    },
    #[serde(rename = "probe")]
    Probe {
        frame_sequence: u64,
        artifacts: Vec<ArtifactSpec>,
    },
    #[serde(rename = "reconcile")]
    Reconcile { frame_sequence:u64, artifacts:Vec<ArtifactSpec> },
    #[serde(rename = "chunk")]
    Chunk {
        frame_sequence: u64,
        index: u32,
        chunk_sequence: u64,
        base64: String,
    },
    #[serde(rename = "commit")]
    Commit { frame_sequence: u64 },
    #[serde(rename = "release")]
    Release { frame_sequence: u64 },
    #[serde(rename = "keepalive")]
    KeepAlive { frame_sequence: u64 },
    #[serde(rename = "abort")]
    Abort { frame_sequence: u64 },
}
impl InputFrame {
    fn seq(&self) -> u64 {
        match self {
            Self::Hello { frame_sequence, .. }
            | Self::Publish { frame_sequence, .. }
            | Self::Lease { frame_sequence, .. }
            | Self::Manifest { frame_sequence, .. }
            | Self::Probe { frame_sequence, .. }
            | Self::Reconcile { frame_sequence, .. }
            | Self::Chunk { frame_sequence, .. }
            | Self::Commit { frame_sequence }
            | Self::Release { frame_sequence }
            | Self::KeepAlive { frame_sequence }
            | Self::Abort { frame_sequence } => *frame_sequence,
        }
    }
}
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct ArtifactSpec {
    pub index: u32,
    pub relative_path: String,
    pub byte_count: u64,
    pub sha256: String,
}
impl ArtifactSpec {
    pub fn new(
        index: u32,
        relative_path: String,
        byte_count: u64,
        sha256: String,
    ) -> Result<Self, GuardError> {
        validate_path(&relative_path)?;
        if !is_sha(&sha256) {
            return Err(GuardError::InvalidManifest);
        }
        Ok(Self {
            index,
            relative_path,
            byte_count,
            sha256,
        })
    }
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LeaseRequest {
    pub project_id: String,
    pub task_id: String,
    pub output_owner_task_id: String,
    pub attempt_id: String,
    pub expected_revision: u64,
    pub slot: u8,
    pub manifest_sha256: String,
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommitRequest {
    pub attempt_id: String,
    pub manifest_sha256: String,
    pub artifacts: Vec<ArtifactSpec>,
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProbeRequest {
    pub reconcile:bool,
    pub publication: LeaseRequest,
    pub artifacts: Vec<ArtifactSpec>,
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Action {
    Emit(OutputFrame),
    EmitAndAct {
        frame: OutputFrame,
        action: Box<Action>,
    },
    AcquireLease {
        token: u64,
        request: LeaseRequest,
    },
    AcquireMutationLease {
        token: u64,
        project_id: String,
    },
    StartArtifact {
        token: u64,
        artifact: ArtifactSpec,
    },
    WriteChunk {
        token: u64,
        index: u32,
        chunk_sequence: u64,
        bytes: Vec<u8>,
    },
    FinishArtifact {
        token: u64,
        index: u32,
        sha256: String,
    },
    Commit {
        token: u64,
        request: CommitRequest,
    },
    ProbeCommitted {
        token: u64,
        request: ProbeRequest,
    },
    ReleaseLease {
        token: u64,
    },
    KeepAlive {
        token: u64,
    },
    Abort {
        token: u64,
    },
    AwaitInput,
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ActionResult {
    LeaseAcquired { token: u64, root_identity: String },
    ArtifactReady { token: u64 },
    ChunkWritten { token: u64 },
    ArtifactVerified { token: u64 },
    Committed { token: u64 },
    ExactPublicationProof { token: u64 },
    OriginalReconciled { token:u64 },
    CommittedConflict { token: u64 },
    MutationLeaseAcquired { token: u64, lease_identity: String },
    LeaseReleased { token: u64 },
    LeaseAlive { token: u64 },
    Aborted { token: u64 },
}
impl ActionResult {
    fn token(&self) -> u64 {
        match self {
            Self::LeaseAcquired { token, .. }
            | Self::ArtifactReady { token }
            | Self::ChunkWritten { token }
            | Self::ArtifactVerified { token }
            | Self::Committed { token }
            | Self::ExactPublicationProof { token }
            | Self::OriginalReconciled { token }
            | Self::CommittedConflict { token }
            | Self::MutationLeaseAcquired { token, .. }
            | Self::LeaseReleased { token }
            | Self::LeaseAlive { token }
            | Self::Aborted { token } => *token,
        }
    }
    fn kind(&self) -> Kind {
        match self {
            Self::LeaseAcquired { .. } => Kind::Lease,
            Self::ArtifactReady { .. } => Kind::Start,
            Self::ChunkWritten { .. } => Kind::Write,
            Self::ArtifactVerified { .. } => Kind::Finish,
            Self::Committed { .. } => Kind::Commit,
            Self::ExactPublicationProof { .. } | Self::OriginalReconciled { .. } | Self::CommittedConflict { .. } => Kind::Probe,
            Self::MutationLeaseAcquired { .. } => Kind::MutationLease,
            Self::LeaseReleased { .. } => Kind::Release,
            Self::LeaseAlive { .. } => Kind::KeepAlive,
            Self::Aborted { .. } => Kind::Abort,
        }
    }
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Lease,
    Start,
    Write,
    Finish,
    Commit,
    Probe,
    MutationLease,
    Release,
    KeepAlive,
    Abort,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum OutputFrame {
    Ready {
        frame_sequence: u64,
        protocol_version: String,
    },
    LeaseAcquired {
        frame_sequence: u64,
        root_identity: String,
    },
    ArtifactReady {
        frame_sequence: u64,
        index: u32,
    },
    ArtifactVerified {
        frame_sequence: u64,
        index: u32,
    },
    Committed {
        frame_sequence: u64,
        attempt_id: String,
        manifest_sha256: String,
    },
    ExactPublicationProof {
        frame_sequence: u64,
        attempt_id: String,
        manifest_sha256: String,
    },
    Released {
        frame_sequence: u64,
    },
    LeaseAlive {
        frame_sequence: u64,
    },
    Retained {
        frame_sequence: u64,
        code: NativeCode,
    },
    Failed {
        frame_sequence: u64,
        code: NativeCode,
    },
}
#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum NativeCode {
    TargetExists,
    CapacityFull,
    SlotOccupied,
    IdentityChanged,
    UnsupportedFilesystem,
    LeaseBusy,
    InvalidRequest,
    Protocol,
    Io,
    Failed,
    Retained,
    Aborted,
    Timeout,
    ParentClosed,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProtocolMode {
    Publish,
    Lease,
}
#[derive(Clone)]
struct Ctx {
    lease: LeaseRequest,
    artifacts: Vec<ArtifactSpec>,
    current: usize,
    chunk: u64,
    received_bytes: u64,
    hasher: Sha256,
}
#[derive(Clone)]
enum State {
    Hello(ProtocolMode),
    Publish,
    Lease,
    LeaseHeld,
    Releasing,
    Aborting,
    Manifest(LeaseRequest),
    Start(Ctx),
    Ready(Ctx),
    Writing(Ctx),
    Verify(Ctx),
    AwaitCommit(Ctx),
    Probing(ProbeRequest),
    Done,
    Closed,
}
pub struct ProtocolMachine {
    state: State,
    pending: Option<(u64, Kind)>,
    next_token: u64,
    input_seq: u64,
    output_seq: u64,
    wire: u64,
    output: u64,
    wire_limit: u64,
    output_limit: u64,
}
impl Default for ProtocolMachine {
    fn default() -> Self {
        Self::new()
    }
}
impl ProtocolMachine {
    pub fn new() -> Self {
        Self::for_mode(ProtocolMode::Publish)
    }
    pub fn new_lease() -> Self {
        Self::for_mode(ProtocolMode::Lease)
    }
    fn for_mode(mode: ProtocolMode) -> Self {
        Self {
            state: State::Hello(mode),
            pending: None,
            next_token: 1,
            input_seq: 0,
            output_seq: 0,
            wire: 0,
            output: 0,
            wire_limit: MAX_WIRE_BYTES,
            output_limit: MAX_OUTPUT_BYTES,
        }
    }
    pub fn with_limits(wire_limit: u64, output_limit: u64) -> Self {
        let mut machine = Self::new();
        machine.wire_limit = wire_limit;
        machine.output_limit = output_limit;
        machine
    }
    pub fn is_terminal(&self) -> bool {
        matches!(self.state, State::Done)
    }
    pub fn accept_raw_len(&mut self, raw_len: usize) -> Result<(), GuardError> {
        if matches!(self.state, State::Closed | State::Done) {
            return Err(GuardError::TerminalFrame);
        }
        let r = self.wire.checked_add(raw_len as u64).ok_or_else(|| {
            self.pending = None;
            self.state = State::Closed;
            GuardError::InputBudgetExceeded
        })?;
        if r > self.wire_limit {
            return self.close(GuardError::InputBudgetExceeded);
        }
        self.wire = r;
        Ok(())
    }
    pub fn accept(&mut self, input: InputFrame) -> Result<Action, GuardError> {
        if self.pending.is_some() {
            return self.close(GuardError::PendingAction);
        }
        if matches!(self.state, State::Closed | State::Done) {
            return Err(GuardError::TerminalFrame);
        }
        if input.seq() != self.input_seq {
            return self.close(GuardError::UnexpectedFrame);
        }
        self.input_seq = match self.input_seq.checked_add(1) {
            Some(value) => value,
            None => return self.close(GuardError::TerminalFrame),
        };
        let result = match (&self.state, input) {
            (
                State::Hello(mode),
                InputFrame::Hello {
                    protocol_version, ..
                },
            ) if protocol_version == PROTOCOL_VERSION => {
                self.state = match mode {
                    ProtocolMode::Publish => State::Publish,
                    ProtocolMode::Lease => State::Lease,
                };
                self.emit(OutputFrame::Ready {
                    frame_sequence: 0,
                    protocol_version: PROTOCOL_VERSION.into(),
                })
            }
            (State::Hello(_), InputFrame::Hello { .. }) => Err(GuardError::ProtocolVersion),
            (
                State::Publish,
                InputFrame::Publish {
                    project_id,
                    task_id,
                    output_owner_task_id,
                    attempt_id,
                    expected_revision,
                    slot,
                    manifest_sha256,
                    ..
                },
            ) => {
                if !ident(&project_id)
                    || !ident(&task_id)
                    || !ident(&output_owner_task_id)
                    || !ident(&attempt_id)
                    || slot >= 32
                    || !is_sha(&manifest_sha256)
                {
                    Err(GuardError::MalformedFrame)
                } else {
                    let r = LeaseRequest {
                        project_id,
                        task_id,
                        output_owner_task_id,
                        attempt_id,
                        expected_revision,
                        slot,
                        manifest_sha256,
                    };
                    self.state = State::Manifest(r.clone());
                    self.pending_lease(r)
                }
            }
            (State::Lease, InputFrame::Lease { project_id, .. }) => {
                if !ident(&project_id) {
                    Err(GuardError::MalformedFrame)
                } else {
                    self.state = State::LeaseHeld;
                    let token = self.token(Kind::MutationLease)?;
                    Ok(Action::AcquireMutationLease { token, project_id })
                }
            }
            (State::Manifest(lease), InputFrame::Manifest { artifacts, .. }) => {
                if let Err(error) = validate_manifest(&artifacts) {
                    return self.close(error);
                }
                if canonical_manifest_sha256(&artifacts) != lease.manifest_sha256 {
                    Err(GuardError::ManifestDigestMismatch)
                } else {
                    let c = Ctx {
                        lease: lease.clone(),
                        artifacts,
                        current: 0,
                        chunk: 0,
                        received_bytes: 0,
                        hasher: Sha256::new(),
                    };
                    self.state = State::Start(c.clone());
                    self.pending_start(c)
                }
            }
            (State::Manifest(lease), InputFrame::Probe { artifacts, .. }) => {
                if let Err(error) = validate_manifest(&artifacts) {
                    return self.close(error);
                }
                if canonical_manifest_sha256(&artifacts) != lease.manifest_sha256 {
                    Err(GuardError::ManifestDigestMismatch)
                } else {
                    let request = ProbeRequest {
                        reconcile:false,
                        publication: lease.clone(),
                        artifacts,
                    };
                    self.state = State::Probing(request.clone());
                    let token = self.token(Kind::Probe)?;
                    Ok(Action::ProbeCommitted { token, request })
                }
            }
            (State::Manifest(lease), InputFrame::Reconcile { artifacts, .. }) => {
                if let Err(error) = validate_manifest(&artifacts) {
                    return self.close(error);
                }
                if canonical_manifest_sha256(&artifacts) != lease.manifest_sha256 {
                    Err(GuardError::ManifestDigestMismatch)
                } else {
                    let request = ProbeRequest {
                        reconcile:true,
                        publication: lease.clone(),
                        artifacts,
                    };
                    self.state = State::Probing(request.clone());
                    let token = self.token(Kind::Probe)?;
                    Ok(Action::ProbeCommitted { token, request })
                }
            }
            (
                State::Ready(c),
                InputFrame::Chunk {
                    index,
                    chunk_sequence,
                    base64,
                    ..
                },
            ) => self.chunk(c.clone(), index, chunk_sequence, base64),
            (
                State::Writing(c),
                InputFrame::Chunk {
                    index,
                    chunk_sequence,
                    base64,
                    ..
                },
            ) => self.chunk(c.clone(), index, chunk_sequence, base64),
            (State::AwaitCommit(c), InputFrame::Commit { .. }) => {
                let r = CommitRequest {
                    attempt_id: c.lease.attempt_id.clone(),
                    manifest_sha256: c.lease.manifest_sha256.clone(),
                    artifacts: c.artifacts.clone(),
                };
                self.pending_commit(r)
            }
            (State::LeaseHeld, InputFrame::Release { .. }) => {
                self.state = State::Releasing;
                let token = self.token(Kind::Release)?;
                Ok(Action::ReleaseLease { token })
            }
            (State::LeaseHeld, InputFrame::KeepAlive { .. }) => {
                let token = self.token(Kind::KeepAlive)?;
                Ok(Action::KeepAlive { token })
            }
            (state, InputFrame::Abort { .. })
                if !matches!(state, State::Hello(_) | State::Done | State::Closed) =>
            {
                self.state = State::Aborting;
                let token = self.token(Kind::Abort)?;
                Ok(Action::Abort { token })
            }
            _ => Err(GuardError::UnexpectedFrame),
        };
        result.or_else(|e| self.close(e))
    }
    fn chunk(
        &mut self,
        mut c: Ctx,
        index: u32,
        seq: u64,
        b64: String,
    ) -> Result<Action, GuardError> {
        let a = &c.artifacts[c.current];
        if index != a.index || seq != c.chunk {
            return Err(GuardError::ArtifactOrder);
        }
        let bytes = STANDARD
            .decode(b64)
            .map_err(|_| GuardError::InvalidBase64)?;
        if bytes.is_empty() || bytes.len() > MAX_CHUNK_BYTES {
            return Err(GuardError::ChunkTooLarge);
        }
        let remaining = a
            .byte_count
            .checked_sub(c.received_bytes)
            .ok_or(GuardError::InvalidManifest)?;
        let expected = remaining.min(MAX_CHUNK_BYTES as u64) as usize;
        if bytes.len() != expected {
            return Err(GuardError::ArtifactOrder);
        }
        c.received_bytes = c
            .received_bytes
            .checked_add(bytes.len() as u64)
            .ok_or(GuardError::InvalidManifest)?;
        c.hasher.update(&bytes);
        if c.received_bytes > a.byte_count {
            return Err(GuardError::InvalidManifest);
        }
        c.chunk = c.chunk.checked_add(1).ok_or(GuardError::ArtifactOrder)?;
        self.state = State::Writing(c.clone());
        self.pending_write(index, seq, bytes)
    }
    pub fn ack(&mut self, result: ActionResult) -> Result<Action, GuardError> {
        let Some((token, kind)) = self.pending else {
            return self.close(GuardError::AckMismatch);
        };
        if result.token() != token || result.kind() != kind {
            return self.close(GuardError::AckMismatch);
        }
        self.pending = None;
        let out = match (self.state.clone(), result) {
            (State::Manifest(_), ActionResult::LeaseAcquired { root_identity, .. })
                if !root_identity.is_empty() =>
            {
                self.emit(OutputFrame::LeaseAcquired {
                    frame_sequence: 0,
                    root_identity,
                })
            }
            (State::Start(c), ActionResult::ArtifactReady { .. }) => {
                let f = self.emit(OutputFrame::ArtifactReady {
                    frame_sequence: 0,
                    index: c.artifacts[c.current].index,
                })?;
                if c.artifacts[c.current].byte_count == 0 {
                    self.state = State::Verify(c.clone());
                    Ok(Action::EmitAndAct {
                        frame: match f {
                            Action::Emit(x) => x,
                            _ => unreachable!(),
                        },
                        action: Box::new(self.pending_finish(c)?),
                    })
                } else {
                    self.state = State::Ready(c);
                    Ok(f)
                }
            }
            (State::Writing(c), ActionResult::ChunkWritten { .. }) => {
                let a = &c.artifacts[c.current];
                if c.received_bytes == a.byte_count {
                    if format!("{:x}", c.hasher.clone().finalize()) != a.sha256 {
                        return self.close(GuardError::InvalidManifest);
                    }
                    self.state = State::Verify(c.clone());
                    self.pending_finish(c)
                } else {
                    self.state = State::Ready(c);
                    Ok(Action::AwaitInput)
                }
            }
            (State::Verify(c), ActionResult::ArtifactVerified { .. }) => {
                let f = self.emit(OutputFrame::ArtifactVerified {
                    frame_sequence: 0,
                    index: c.artifacts[c.current].index,
                })?;
                if c.current + 1 == c.artifacts.len() {
                    self.state = State::AwaitCommit(c);
                    Ok(f)
                } else {
                    let mut n = c;
                    n.current += 1;
                    n.chunk = 0;
                    n.received_bytes = 0;
                    n.hasher = Sha256::new();
                    self.state = State::Start(n.clone());
                    Ok(Action::EmitAndAct {
                        frame: match f {
                            Action::Emit(x) => x,
                            _ => unreachable!(),
                        },
                        action: Box::new(self.pending_start(n)?),
                    })
                }
            }
            (State::AwaitCommit(c), ActionResult::Committed { .. }) => {
                self.state = State::Done;
                self.emit(OutputFrame::Committed {
                    frame_sequence: 0,
                    attempt_id: c.lease.attempt_id,
                    manifest_sha256: c.lease.manifest_sha256,
                })
            }
            (State::Probing(request), ActionResult::ExactPublicationProof { .. }) => {
                self.state = State::Done;
                self.emit(OutputFrame::ExactPublicationProof {
                    frame_sequence: 0,
                    attempt_id: request.publication.attempt_id,
                    manifest_sha256: request.publication.manifest_sha256,
                })
            }
            (State::Probing(request), ActionResult::OriginalReconciled { .. }) if request.reconcile => {
                self.state=State::Done;
                self.emit(OutputFrame::Committed {frame_sequence:0,attempt_id:request.publication.attempt_id,manifest_sha256:request.publication.manifest_sha256})
            }
            (State::Probing(_), ActionResult::CommittedConflict { .. }) => {
                self.state = State::Done;
                self.emit(OutputFrame::Failed {
                    frame_sequence: 0,
                    code: NativeCode::TargetExists,
                })
            }
            (State::LeaseHeld, ActionResult::MutationLeaseAcquired { lease_identity, .. })
                if !lease_identity.is_empty() =>
            {
                self.emit(OutputFrame::LeaseAcquired {
                    frame_sequence: 0,
                    root_identity: lease_identity,
                })
            }
            (State::Releasing, ActionResult::LeaseReleased { .. }) => {
                self.state = State::Done;
                self.emit(OutputFrame::Released { frame_sequence: 0 })
            }
            (State::LeaseHeld, ActionResult::LeaseAlive { .. }) => {
                self.emit(OutputFrame::LeaseAlive { frame_sequence: 0 })
            }
            (State::Aborting, ActionResult::Aborted { .. }) => {
                self.state = State::Done;
                self.emit(OutputFrame::Failed {
                    frame_sequence: 0,
                    code: NativeCode::Aborted,
                })
            }
            _ => Err(GuardError::AckMismatch),
        };
        out.or_else(|e| self.close(e))
    }
    fn token(&mut self, k: Kind) -> Result<u64, GuardError> {
        let t = self.next_token;
        self.next_token = match self.next_token.checked_add(1) {
            Some(value) => value,
            None => return self.close(GuardError::TerminalFrame),
        };
        self.pending = Some((t, k));
        Ok(t)
    }
    fn pending_lease(&mut self, r: LeaseRequest) -> Result<Action, GuardError> {
        let t = self.token(Kind::Lease)?;
        Ok(Action::AcquireLease {
            token: t,
            request: r,
        })
    }
    fn pending_start(&mut self, c: Ctx) -> Result<Action, GuardError> {
        let t = self.token(Kind::Start)?;
        Ok(Action::StartArtifact {
            token: t,
            artifact: c.artifacts[c.current].clone(),
        })
    }
    fn pending_write(
        &mut self,
        index: u32,
        seq: u64,
        bytes: Vec<u8>,
    ) -> Result<Action, GuardError> {
        let t = self.token(Kind::Write)?;
        Ok(Action::WriteChunk {
            token: t,
            index,
            chunk_sequence: seq,
            bytes,
        })
    }
    fn pending_finish(&mut self, c: Ctx) -> Result<Action, GuardError> {
        let t = self.token(Kind::Finish)?;
        let a = &c.artifacts[c.current];
        Ok(Action::FinishArtifact {
            token: t,
            index: a.index,
            sha256: a.sha256.clone(),
        })
    }
    fn pending_commit(&mut self, r: CommitRequest) -> Result<Action, GuardError> {
        let t = self.token(Kind::Commit)?;
        Ok(Action::Commit {
            token: t,
            request: r,
        })
    }
    fn emit(&mut self, mut f: OutputFrame) -> Result<Action, GuardError> {
        let n = self.output_seq;
        match &mut f {
            OutputFrame::Ready { frame_sequence, .. }
            | OutputFrame::LeaseAcquired { frame_sequence, .. }
            | OutputFrame::ArtifactReady { frame_sequence, .. }
            | OutputFrame::ArtifactVerified { frame_sequence, .. }
            | OutputFrame::Committed { frame_sequence, .. }
            | OutputFrame::ExactPublicationProof { frame_sequence, .. }
            | OutputFrame::Released { frame_sequence }
            | OutputFrame::LeaseAlive { frame_sequence }
            | OutputFrame::Retained { frame_sequence, .. }
            | OutputFrame::Failed { frame_sequence, .. } => *frame_sequence = n,
        };
        let size = serde_json::to_vec(&f)
            .map(|v| v.len() as u64 + 1)
            .unwrap_or(MAX_OUTPUT_BYTES + 1);
        let total = match self.output.checked_add(size) {
            Some(value) => value,
            None => return self.close(GuardError::OutputBudgetExceeded),
        };
        if total > self.output_limit {
            return self.close(GuardError::OutputBudgetExceeded);
        }
        self.output_seq = match self.output_seq.checked_add(1) {
            Some(value) => value,
            None => return self.close(GuardError::OutputBudgetExceeded),
        };
        self.output = total;
        Ok(Action::Emit(f))
    }
    pub fn terminal_retained(&mut self, code: NativeCode) -> Result<Action, GuardError> {
        if matches!(self.state, State::Done) {
            return Err(GuardError::TerminalFrame);
        }
        self.pending = None;
        self.state = State::Done;
        self.emit(OutputFrame::Retained {
            frame_sequence: 0,
            code,
        })
    }
    pub fn terminal_failed(&mut self, code: NativeCode) -> Result<Action, GuardError> {
        if matches!(self.state, State::Done) {
            return Err(GuardError::TerminalFrame);
        }
        self.pending = None;
        self.state = State::Done;
        self.emit(OutputFrame::Failed {
            frame_sequence: 0,
            code,
        })
    }
    fn close<T>(&mut self, e: GuardError) -> Result<T, GuardError> {
        self.pending = None;
        self.state = State::Closed;
        Err(e)
    }
}
pub fn canonical_manifest_sha256(a: &[ArtifactSpec]) -> String {
    let mut h = Sha256::new();
    for x in a {
        h.update(x.index.to_be_bytes());
        h.update((x.relative_path.len() as u64).to_be_bytes());
        h.update(x.relative_path.as_bytes());
        h.update(x.byte_count.to_be_bytes());
        h.update(x.sha256.as_bytes());
    }
    format!("{:x}", h.finalize())
}
pub fn validate_manifest(a: &[ArtifactSpec]) -> Result<(), GuardError> {
    if a.is_empty() || a.len() > MAX_ARTIFACTS {
        return Err(GuardError::InvalidManifest);
    }
    let mut total = 0_u64;
    let mut names = BTreeSet::new();
    for (i, x) in a.iter().enumerate() {
        if x.index != i as u32 {
            return Err(GuardError::InvalidManifest);
        }
        validate_path(&x.relative_path)?;
        if !is_sha(&x.sha256) {
            return Err(GuardError::InvalidManifest);
        }
        total = total
            .checked_add(x.byte_count)
            .ok_or(GuardError::PublicationTooLarge)?;
        if total > MAX_PUBLICATION_BYTES {
            return Err(GuardError::PublicationTooLarge);
        }
        if !names.insert(x.relative_path.to_ascii_lowercase()) {
            return Err(GuardError::InvalidManifest);
        }
    }
    Ok(())
}
// Without a normalization dependency, accept only ASCII plus CJK Unified
// Ideographs. This rejects normalization/case-fold aliases (combining marks,
// Latin accents, Hangul Jamo and compatibility forms) while preserving Chinese.
fn validate_path(p: &str) -> Result<(), GuardError> {
    if p.is_empty()
        || p.len() > MAX_RELATIVE_PATH_BYTES
        || p.starts_with('/')
        || p.contains('\\')
        || p.contains(':') || p.chars().any(|x| matches!(x, '"' | '*' | '?' | '<' | '>' | '|'))
        || p.contains('\0')
        || p.chars().any(|x| !matches!(x, '\u{20}'..='\u{7e}' | '\u{3400}'..='\u{4dbf}' | '\u{4e00}'..='\u{9fff}'))
    {
        return Err(GuardError::InvalidPath);
    }
    for s in p.split('/') {
        let b = s.split('.').next().unwrap_or(s).to_ascii_uppercase();
        if s.is_empty()
            || s == "."
            || s == ".."
            || s.len() > MAX_SEGMENT_BYTES
            || s.ends_with('.')
            || s.ends_with(' ')
            || matches!(
                b.as_str(),
                "CON"
                    | "PRN"
                    | "AUX"
                    | "NUL"
                    | "COM1"
                    | "COM2"
                    | "COM3"
                    | "COM4"
                    | "COM5"
                    | "COM6"
                    | "COM7"
                    | "COM8"
                    | "COM9"
                    | "LPT1"
                    | "LPT2"
                    | "LPT3"
                    | "LPT4"
                    | "LPT5"
                    | "LPT6"
                    | "LPT7"
                    | "LPT8"
                    | "LPT9"
            )
        {
            return Err(GuardError::InvalidPath);
        }
    }
    Ok(())
}
fn is_sha(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn ident(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 255
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}
pub fn parse_input_line(s: &str) -> Result<InputFrame, GuardError> {
    if s.len() > MAX_LINE_BYTES {
        return Err(GuardError::InputBudgetExceeded);
    }
    duplicates(s)?;
    serde_json::from_str(s).map_err(|_| GuardError::MalformedFrame)
}
fn duplicates(s: &str) -> Result<(), GuardError> {
    let mut d = serde_json::Deserializer::from_str(s);
    D.deserialize(&mut d)
        .map_err(|_| GuardError::MalformedFrame)?;
    d.end().map_err(|_| GuardError::MalformedFrame)
}

struct D;
impl<'de> DeserializeSeed<'de> for D {
    type Value = ();
    fn deserialize<X: Deserializer<'de>>(self, d: X) -> Result<(), X::Error> {
        d.deserialize_any(V)
    }
}
struct V;
impl<'de> Visitor<'de> for V {
    type Value = ();
    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str("json")
    }
    fn visit_bool<E: serde::de::Error>(self, _: bool) -> Result<(), E> {
        Ok(())
    }
    fn visit_i64<E: serde::de::Error>(self, _: i64) -> Result<(), E> {
        Ok(())
    }
    fn visit_u64<E: serde::de::Error>(self, _: u64) -> Result<(), E> {
        Ok(())
    }
    fn visit_f64<E: serde::de::Error>(self, _: f64) -> Result<(), E> {
        Ok(())
    }
    fn visit_str<E: serde::de::Error>(self, _: &str) -> Result<(), E> {
        Ok(())
    }
    fn visit_none<E: serde::de::Error>(self) -> Result<(), E> {
        Ok(())
    }
    fn visit_unit<E: serde::de::Error>(self) -> Result<(), E> {
        Ok(())
    }
    fn visit_seq<A: serde::de::SeqAccess<'de>>(self, mut a: A) -> Result<(), A::Error> {
        while let Some(()) = a.next_element_seed(D)? {}
        Ok(())
    }
    fn visit_map<A: MapAccess<'de>>(self, mut a: A) -> Result<(), A::Error> {
        let mut k = BTreeSet::new();
        while let Some(x) = a.next_key::<String>()? {
            if !k.insert(x) {
                return Err(serde::de::Error::custom("duplicate"));
            }
            a.next_value_seed(D)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod counter_tests {
    use super::*;
    #[test]
    fn private_counter_overflows_close_machine() {
        let mut input = ProtocolMachine::new();
        input.input_seq = u64::MAX;
        assert!(input
            .accept(InputFrame::Hello {
                frame_sequence: u64::MAX,
                protocol_version: PROTOCOL_VERSION.into()
            })
            .is_err());
        assert!(input.accept_raw_len(0).is_err());
        let mut wire = ProtocolMachine::new();
        wire.wire = u64::MAX;
        assert!(wire.accept_raw_len(1).is_err());
        assert!(wire.accept_raw_len(0).is_err());
        let mut token = ProtocolMachine::new();
        token.next_token = u64::MAX;
        token.state = State::Publish;
        assert!(token
            .accept(InputFrame::Publish {
                frame_sequence: 0,
                project_id: "p".into(),
                task_id: "t".into(),
                output_owner_task_id: "t".into(),
                attempt_id: "a".into(),
                expected_revision: 0,
                slot: 0,
                manifest_sha256: "a".repeat(64)
            })
            .is_err());
        assert!(token.accept_raw_len(0).is_err());
        let mut output = ProtocolMachine::new();
        output.output = u64::MAX;
        assert!(output
            .emit(OutputFrame::Ready {
                frame_sequence: 0,
                protocol_version: PROTOCOL_VERSION.into()
            })
            .is_err());
        assert!(output.accept_raw_len(0).is_err());
        let mut sequence = ProtocolMachine::new();
        sequence.output_seq = u64::MAX;
        assert!(sequence
            .emit(OutputFrame::Ready {
                frame_sequence: 0,
                protocol_version: PROTOCOL_VERSION.into()
            })
            .is_err());
        assert!(sequence.accept_raw_len(0).is_err());
    }
}
