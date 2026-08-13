use std::{collections::BTreeSet, fmt};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::de::{DeserializeSeed, MapAccess, Visitor};
use serde::{Deserialize, Deserializer, Serialize};
use sha2::{Digest, Sha256};

pub const PROTOCOL_VERSION: &str = "1.0";
pub const MAX_ARTIFACTS: usize = 16_384;
pub const MAX_CHUNK_BYTES: usize = 256 * 1024;
pub const MAX_PUBLICATION_BYTES: u64 = 512 * 1024 * 1024;
pub const MAX_RELATIVE_PATH_BYTES: usize = 4_096;
pub const MAX_SEGMENT_BYTES: usize = 255;
pub const MAX_LINE_BYTES: usize = 512 * 1024;
pub const MAX_WIRE_BYTES: u64 = 1024 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GuardError {
    MalformedFrame,
    ProtocolVersion,
    UnexpectedFrame,
    TerminalFrame,
    AwaitingActionResult,
    InvalidManifest,
    ManifestDigestMismatch,
    InvalidPath,
    ArtifactOrder,
    InvalidBase64,
    ChunkTooLarge,
    PublicationTooLarge,
    InputBudgetExceeded,
    OutputBudgetExceeded,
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
        attempt_id: String,
        expected_revision: u64,
        slot: u8,
        manifest_sha256: String,
    },
    #[serde(rename = "manifest")]
    Manifest {
        frame_sequence: u64,
        artifacts: Vec<ArtifactSpec>,
    },
    #[serde(rename = "chunk")]
    Chunk {
        frame_sequence: u64,
        index: u32,
        chunk_sequence: u64,
        base64: String,
    },
    #[serde(rename = "commit")]
    Commit { frame_sequence: u64 },
}
impl InputFrame {
    fn seq(&self) -> u64 {
        match self {
            Self::Hello { frame_sequence, .. }
            | Self::Publish { frame_sequence, .. }
            | Self::Manifest { frame_sequence, .. }
            | Self::Chunk { frame_sequence, .. }
            | Self::Commit { frame_sequence } => *frame_sequence,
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
        let s = Self {
            index,
            relative_path,
            byte_count,
            sha256,
        };
        validate_path(&s.relative_path)?;
        if !sha(&s.sha256) {
            return Err(GuardError::InvalidManifest);
        };
        Ok(s)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LeaseRequest {
    pub project_id: String,
    pub task_id: String,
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
pub enum Action {
    Emit(OutputFrame),
    Continue,
    AcquireLease(LeaseRequest),
    StartArtifact(ArtifactSpec),
    WriteChunk {
        index: u32,
        chunk_sequence: u64,
        bytes: Vec<u8>,
    },
    FinishArtifact {
        index: u32,
        sha256: String,
    },
    Commit(CommitRequest),
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ActionResult {
    LeaseAcquired { root_identity: String },
    ArtifactReady,
    ChunkWritten,
    ArtifactVerified,
    Committed,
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
}

#[derive(Debug, Clone)]
enum State {
    Hello,
    Publish,
    Lease(LeaseRequest),
    Manifest(LeaseRequest),
    Start {
        lease: LeaseRequest,
        artifacts: Vec<ArtifactSpec>,
        current: usize,
    },
    Ready {
        lease: LeaseRequest,
        artifacts: Vec<ArtifactSpec>,
        current: usize,
    },
    Writing {
        lease: LeaseRequest,
        artifacts: Vec<ArtifactSpec>,
        current: usize,
        chunk: u64,
        bytes: Vec<u8>,
    },
    Verify {
        lease: LeaseRequest,
        artifacts: Vec<ArtifactSpec>,
        current: usize,
    },
    Commit(CommitRequest),
    Done,
    Closed,
}
pub struct ProtocolMachine {
    state: State,
    input_seq: u64,
    output_seq: u64,
    wire_used: u64,
}
impl Default for ProtocolMachine {
    fn default() -> Self {
        Self::new()
    }
}
impl ProtocolMachine {
    pub fn new() -> Self {
        Self {
            state: State::Hello,
            input_seq: 0,
            output_seq: 0,
            wire_used: 0,
        }
    }
    pub fn is_terminal(&self) -> bool {
        matches!(self.state, State::Done)
    }
    pub fn accept(&mut self, input: InputFrame) -> Result<Action, GuardError> {
        self.try_accept(input).map_err(|e| {
            if e != GuardError::AwaitingActionResult {
                self.state = State::Closed;
            }
            e
        })
    }
    fn try_accept(&mut self, input: InputFrame) -> Result<Action, GuardError> {
        if matches!(self.state, State::Closed | State::Done) {
            return Err(GuardError::TerminalFrame);
        };
        if matches!(
            self.state,
            State::Lease(_) | State::Start { .. } | State::Verify { .. }
        ) {
            return Err(GuardError::AwaitingActionResult);
        }
        if input.seq() != self.input_seq {
            return Err(GuardError::UnexpectedFrame);
        };
        let encoded = serde_json::to_vec(&input).map_err(|_| GuardError::MalformedFrame)?;
        self.wire_used = self
            .wire_used
            .checked_add(encoded.len() as u64 + 1)
            .ok_or(GuardError::InputBudgetExceeded)?;
        if self.wire_used > MAX_WIRE_BYTES {
            return Err(GuardError::InputBudgetExceeded);
        };
        self.input_seq = self
            .input_seq
            .checked_add(1)
            .ok_or(GuardError::UnexpectedFrame)?;
        match (&self.state, input) {
            (
                State::Hello,
                InputFrame::Hello {
                    protocol_version, ..
                },
            ) if protocol_version == PROTOCOL_VERSION => {
                self.state = State::Publish;
                Ok(self.emit_ready())
            }
            (State::Hello, InputFrame::Hello { .. }) => Err(GuardError::ProtocolVersion),
            (
                State::Publish,
                InputFrame::Publish {
                    project_id,
                    task_id,
                    attempt_id,
                    expected_revision,
                    slot,
                    manifest_sha256,
                    ..
                },
            ) => {
                if !id(&project_id)
                    || !id(&task_id)
                    || !id(&attempt_id)
                    || slot >= 32
                    || !sha(&manifest_sha256)
                {
                    return Err(GuardError::MalformedFrame);
                }
                let r = LeaseRequest {
                    project_id,
                    task_id,
                    attempt_id,
                    expected_revision,
                    slot,
                    manifest_sha256,
                };
                self.state = State::Lease(r.clone());
                Ok(Action::AcquireLease(r))
            }
            (State::Manifest(lease), InputFrame::Manifest { artifacts, .. }) => {
                validate_manifest(&artifacts)?;
                let digest = canonical_manifest_sha256(&artifacts);
                if digest != lease.manifest_sha256 {
                    return Err(GuardError::ManifestDigestMismatch);
                };
                let l = lease.clone();
                self.state = State::Start {
                    lease: l,
                    artifacts: artifacts.clone(),
                    current: 0,
                };
                Ok(Action::StartArtifact(artifacts[0].clone()))
            }
            (
                State::Ready {
                    lease,
                    artifacts,
                    current,
                },
                InputFrame::Chunk {
                    index,
                    chunk_sequence,
                    base64,
                    ..
                },
            ) => {
                let a = &artifacts[*current];
                if index != a.index || chunk_sequence != 0 {
                    return Err(GuardError::ArtifactOrder);
                };
                let bytes = STANDARD
                    .decode(base64)
                    .map_err(|_| GuardError::InvalidBase64)?;
                if bytes.len() > MAX_CHUNK_BYTES {
                    return Err(GuardError::ChunkTooLarge);
                };
                if bytes.len() as u64 > a.byte_count {
                    return Err(GuardError::InvalidManifest);
                };
                self.state = State::Writing {
                    lease: lease.clone(),
                    artifacts: artifacts.clone(),
                    current: *current,
                    chunk: 0,
                    bytes: bytes.clone(),
                };
                Ok(Action::WriteChunk {
                    index,
                    chunk_sequence,
                    bytes,
                })
            }
            (
                State::Writing {
                    lease,
                    artifacts,
                    current,
                    chunk,
                    bytes,
                },
                InputFrame::Chunk {
                    index,
                    chunk_sequence,
                    base64,
                    ..
                },
            ) => {
                let a = &artifacts[*current];
                if index != a.index || chunk_sequence != *chunk + 1 {
                    return Err(GuardError::ArtifactOrder);
                };
                let more = STANDARD
                    .decode(base64)
                    .map_err(|_| GuardError::InvalidBase64)?;
                if more.len() > MAX_CHUNK_BYTES {
                    return Err(GuardError::ChunkTooLarge);
                };
                let mut all = bytes.clone();
                all.extend_from_slice(&more);
                if all.len() as u64 > a.byte_count {
                    return Err(GuardError::InvalidManifest);
                };
                self.state = State::Writing {
                    lease: lease.clone(),
                    artifacts: artifacts.clone(),
                    current: *current,
                    chunk: chunk + 1,
                    bytes: all,
                };
                Ok(Action::WriteChunk {
                    index,
                    chunk_sequence,
                    bytes: more,
                })
            }
            (State::Lease(_) | State::Start { .. } | State::Verify { .. }, _) => {
                Err(GuardError::AwaitingActionResult)
            }
            (State::Ready { .. }, InputFrame::Commit { .. }) => Err(GuardError::UnexpectedFrame),
            (State::Writing { .. }, InputFrame::Commit { .. }) => Err(GuardError::UnexpectedFrame),
            (State::Commit(request), InputFrame::Commit { .. }) => {
                Ok(Action::Commit(request.clone()))
            }
            _ => Err(GuardError::UnexpectedFrame),
        }
    }
    pub fn ack(&mut self, result: ActionResult) -> Result<Action, GuardError> {
        let result = self.try_ack(result);
        if result.is_err() {
            self.state = State::Closed;
        }
        result
    }
    fn try_ack(&mut self, result: ActionResult) -> Result<Action, GuardError> {
        match (self.state.clone(), result) {
            (State::Lease(lease), ActionResult::LeaseAcquired { root_identity })
                if !root_identity.is_empty() =>
            {
                self.state = State::Manifest(lease.clone());
                Ok(self.emit(OutputFrame::LeaseAcquired {
                    frame_sequence: 0,
                    root_identity,
                }))
            }
            (
                State::Start {
                    lease,
                    artifacts,
                    current,
                },
                ActionResult::ArtifactReady,
            ) => {
                let a = &artifacts[current];
                let index = a.index;
                if a.byte_count == 0 {
                    self.state = State::Verify {
                        lease: lease.clone(),
                        artifacts: artifacts.clone(),
                        current,
                    };
                } else {
                    self.state = State::Ready {
                        lease: lease.clone(),
                        artifacts: artifacts.clone(),
                        current,
                    };
                }
                Ok(self.emit(OutputFrame::ArtifactReady {
                    frame_sequence: 0,
                    index,
                }))
            }
            (
                State::Writing {
                    lease,
                    artifacts,
                    current,
                    chunk,
                    bytes,
                },
                ActionResult::ChunkWritten,
            ) => {
                let a = &artifacts[current];
                let index = a.index;
                let sha256 = a.sha256.clone();
                if bytes.len() as u64 == a.byte_count {
                    if format!("{:x}", Sha256::digest(bytes)) != a.sha256 {
                        return Err(GuardError::InvalidManifest);
                    }
                    self.state = State::Verify {
                        lease: lease.clone(),
                        artifacts: artifacts.clone(),
                        current,
                    };
                    Ok(Action::FinishArtifact { index, sha256 })
                } else {
                    self.state = State::Writing {
                        lease: lease.clone(),
                        artifacts: artifacts.clone(),
                        current,
                        chunk,
                        bytes: bytes.clone(),
                    };
                    Ok(Action::Continue)
                }
            }
            (
                State::Verify {
                    lease,
                    artifacts,
                    current,
                },
                ActionResult::ArtifactVerified,
            ) => {
                let a = &artifacts[current];
                let index = a.index;
                let out = self.emit(OutputFrame::ArtifactVerified {
                    frame_sequence: 0,
                    index,
                });
                let next = current + 1;
                if next == artifacts.len() {
                    let request = CommitRequest {
                        attempt_id: lease.attempt_id.clone(),
                        manifest_sha256: lease.manifest_sha256.clone(),
                        artifacts: artifacts.clone(),
                    };
                    self.state = State::Commit(request);
                } else {
                    self.state = State::Start {
                        lease: lease.clone(),
                        artifacts: artifacts.clone(),
                        current: next,
                    };
                }
                Ok(out)
            }
            (State::Commit(r), ActionResult::Committed) => {
                let out = self.emit(OutputFrame::Committed {
                    frame_sequence: 0,
                    attempt_id: r.attempt_id,
                    manifest_sha256: r.manifest_sha256,
                });
                self.state = State::Done;
                Ok(out)
            }
            _ => Err(GuardError::UnexpectedFrame),
        }
    }
    fn emit_ready(&mut self) -> Action {
        self.emit(OutputFrame::Ready {
            frame_sequence: 0,
            protocol_version: PROTOCOL_VERSION.into(),
        })
    }
    fn emit(&mut self, mut out: OutputFrame) -> Action {
        let seq = self.output_seq;
        self.output_seq += 1;
        match &mut out {
            OutputFrame::Ready { frame_sequence, .. }
            | OutputFrame::LeaseAcquired { frame_sequence, .. }
            | OutputFrame::ArtifactReady { frame_sequence, .. }
            | OutputFrame::ArtifactVerified { frame_sequence, .. }
            | OutputFrame::Committed { frame_sequence, .. } => *frame_sequence = seq,
        };
        Action::Emit(out)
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
pub fn validate_manifest_digestable(a: &[ArtifactSpec]) -> Result<String, GuardError> {
    validate_manifest(a)?;
    Ok(canonical_manifest_sha256(a))
}
fn validate_manifest(a: &[ArtifactSpec]) -> Result<(), GuardError> {
    if a.is_empty() || a.len() > MAX_ARTIFACTS {
        return Err(GuardError::InvalidManifest);
    }
    let mut total = 0u64;
    let mut paths = BTreeSet::new();
    for (i, x) in a.iter().enumerate() {
        if x.index != i as u32 {
            return Err(GuardError::InvalidManifest);
        }
        validate_path(&x.relative_path)?;
        if !sha(&x.sha256) {
            return Err(GuardError::InvalidManifest);
        }
        total = total
            .checked_add(x.byte_count)
            .ok_or(GuardError::PublicationTooLarge)?;
        if total > MAX_PUBLICATION_BYTES {
            return Err(GuardError::PublicationTooLarge);
        }
        if !paths.insert(x.relative_path.to_lowercase()) {
            return Err(GuardError::InvalidManifest);
        }
    }
    Ok(())
}
fn validate_path(p: &str) -> Result<(), GuardError> {
    if p.is_empty()
        || p.len() > MAX_RELATIVE_PATH_BYTES
        || p.starts_with('/')
        || p.starts_with("//")
        || p.contains('\\')
        || p.contains('\0')
        || p.contains(':')
    {
        return Err(GuardError::InvalidPath);
    }
    for s in p.split('/') {
        let upper = s.split('.').next().unwrap_or(s).to_ascii_uppercase();
        if s.is_empty()
            || s == "."
            || s == ".."
            || s.len() > MAX_SEGMENT_BYTES
            || s.ends_with('.')
            || s.ends_with(' ')
            || s.chars().any(|c| c.is_control())
            || matches!(
                upper.as_str(),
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
fn sha(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}
fn id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 255
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}
pub fn parse_input_line(line: &str) -> Result<InputFrame, GuardError> {
    if line.len() > MAX_LINE_BYTES {
        return Err(GuardError::InputBudgetExceeded);
    }
    reject_duplicates(line)?;
    serde_json::from_str(line).map_err(|_| GuardError::MalformedFrame)
}
fn reject_duplicates(s: &str) -> Result<(), GuardError> {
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
