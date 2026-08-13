use std::fmt;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::de::{DeserializeSeed, MapAccess, Visitor};
use serde::{Deserialize, Deserializer, Serialize};
use sha2::{Digest, Sha256};

pub const PROTOCOL_VERSION: &str = "1.0";
pub const MAX_ARTIFACTS: usize = 16_384;
pub const MAX_CHUNK_BYTES: usize = 256 * 1024;
pub const MAX_RELATIVE_PATH_BYTES: usize = 4_096;
pub const MAX_SEGMENT_BYTES: usize = 255;
pub const MAX_LINE_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_INPUT_BYTES: usize = 64 * 1024 * 1024;
pub const MAX_OUTPUT_BYTES: usize = 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GuardError {
    MalformedFrame,
    ProtocolVersion,
    UnexpectedFrame,
    TerminalFrame,
    InvalidManifest,
    InvalidPath,
    ArtifactOrder,
    InvalidBase64,
    ChunkTooLarge,
    InputBudgetExceeded,
    OutputBudgetExceeded,
}

impl fmt::Display for GuardError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::MalformedFrame => "malformed protocol frame",
            Self::ProtocolVersion => "unsupported protocol version",
            Self::UnexpectedFrame => "unexpected protocol frame",
            Self::TerminalFrame => "terminal protocol frame already received",
            Self::InvalidManifest => "invalid artifact manifest",
            Self::InvalidPath => "invalid artifact path",
            Self::ArtifactOrder => "invalid artifact order",
            Self::InvalidBase64 => "invalid artifact chunk",
            Self::ChunkTooLarge => "artifact chunk exceeds limit",
            Self::InputBudgetExceeded => "protocol input budget exceeded",
            Self::OutputBudgetExceeded => "protocol output budget exceeded",
        })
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
    fn sequence(&self) -> u64 {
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
        let artifact = Self {
            index,
            relative_path,
            byte_count,
            sha256,
        };
        artifact.validate()?;
        Ok(artifact)
    }

    fn validate(&self) -> Result<(), GuardError> {
        validate_relative_path(&self.relative_path)?;
        if !is_sha256(&self.sha256) {
            return Err(GuardError::InvalidManifest);
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum OutputFrame {
    Ready {
        protocol_version: String,
    },
    LeaseAcquired {
        root_identity: String,
    },
    ArtifactReady {
        index: u32,
    },
    ArtifactVerified {
        index: u32,
    },
    Committed {
        attempt_id: String,
        manifest_sha256: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Action {
    Output(OutputFrame),
}

#[derive(Debug, Clone)]
enum State {
    AwaitHello,
    AwaitPublish,
    AwaitManifest {
        attempt_id: String,
        manifest_sha256: String,
    },
    Streaming {
        attempt_id: String,
        manifest_sha256: String,
        artifacts: Vec<ArtifactSpec>,
        current: usize,
        chunk_sequence: u64,
        bytes: Vec<u8>,
    },
    AwaitCommit {
        attempt_id: String,
        manifest_sha256: String,
    },
    Terminal,
}

pub struct ProtocolMachine {
    state: State,
    next_sequence: u64,
    input_used: usize,
    output_used: usize,
    input_budget: usize,
    output_budget: usize,
}

impl Default for ProtocolMachine {
    fn default() -> Self {
        Self::new()
    }
}

impl ProtocolMachine {
    pub fn new() -> Self {
        Self::with_budgets(MAX_INPUT_BYTES, MAX_OUTPUT_BYTES)
    }

    pub fn with_budgets(input_budget: usize, output_budget: usize) -> Self {
        Self {
            state: State::AwaitHello,
            next_sequence: 0,
            input_used: 0,
            output_used: 0,
            input_budget,
            output_budget,
        }
    }

    pub fn accept(&mut self, input: InputFrame) -> Result<Action, GuardError> {
        if matches!(self.state, State::Terminal) {
            return Err(GuardError::TerminalFrame);
        }
        if input.sequence() != self.next_sequence {
            return Err(GuardError::UnexpectedFrame);
        }
        self.next_sequence = self
            .next_sequence
            .checked_add(1)
            .ok_or(GuardError::UnexpectedFrame)?;
        let input_size = serde_json::to_vec(&input)
            .map_err(|_| GuardError::MalformedFrame)?
            .len();
        let next_input_used = self
            .input_used
            .checked_add(input_size)
            .ok_or(GuardError::InputBudgetExceeded)?;
        if next_input_used > self.input_budget {
            return Err(GuardError::InputBudgetExceeded);
        }

        let output = match (&mut self.state, input) {
            (
                State::AwaitHello,
                InputFrame::Hello {
                    protocol_version, ..
                },
            ) if protocol_version == PROTOCOL_VERSION => {
                self.state = State::AwaitPublish;
                OutputFrame::Ready {
                    protocol_version: PROTOCOL_VERSION.into(),
                }
            }
            (State::AwaitHello, InputFrame::Hello { .. }) => {
                return Err(GuardError::ProtocolVersion)
            }
            (
                State::AwaitPublish,
                InputFrame::Publish {
                    project_id,
                    task_id,
                    attempt_id,
                    expected_revision: _,
                    slot,
                    manifest_sha256,
                    ..
                },
            ) => {
                if !valid_identifier(&project_id)
                    || !valid_identifier(&task_id)
                    || !valid_identifier(&attempt_id)
                    || slot >= 32
                    || !is_sha256(&manifest_sha256)
                {
                    return Err(GuardError::MalformedFrame);
                }
                self.state = State::AwaitManifest {
                    attempt_id,
                    manifest_sha256,
                };
                OutputFrame::LeaseAcquired {
                    root_identity: "pending".into(),
                }
            }
            (
                State::AwaitManifest {
                    attempt_id,
                    manifest_sha256,
                },
                InputFrame::Manifest { artifacts, .. },
            ) => {
                validate_manifest(&artifacts)?;
                let attempt_id = attempt_id.clone();
                let manifest_sha256 = manifest_sha256.clone();
                let index = artifacts[0].index;
                self.state = State::Streaming {
                    attempt_id,
                    manifest_sha256,
                    artifacts,
                    current: 0,
                    chunk_sequence: 0,
                    bytes: Vec::new(),
                };
                OutputFrame::ArtifactReady { index }
            }
            (
                State::Streaming {
                    attempt_id,
                    manifest_sha256,
                    artifacts,
                    current,
                    chunk_sequence,
                    bytes,
                },
                InputFrame::Chunk {
                    index,
                    chunk_sequence: received,
                    base64,
                    ..
                },
            ) => {
                let expected = artifacts.get(*current).ok_or(GuardError::ArtifactOrder)?;
                if index != expected.index || received != *chunk_sequence {
                    return Err(GuardError::ArtifactOrder);
                }
                let decoded = STANDARD
                    .decode(base64)
                    .map_err(|_| GuardError::InvalidBase64)?;
                if decoded.len() > MAX_CHUNK_BYTES {
                    return Err(GuardError::ChunkTooLarge);
                }
                let byte_count =
                    u64::try_from(decoded.len()).map_err(|_| GuardError::InvalidManifest)?;
                let accumulated = u64::try_from(bytes.len())
                    .map_err(|_| GuardError::InvalidManifest)?
                    .checked_add(byte_count)
                    .ok_or(GuardError::InvalidManifest)?;
                if accumulated > expected.byte_count {
                    return Err(GuardError::InvalidManifest);
                }
                bytes.extend_from_slice(&decoded);
                *chunk_sequence = chunk_sequence
                    .checked_add(1)
                    .ok_or(GuardError::ArtifactOrder)?;
                if accumulated != expected.byte_count {
                    return Err(GuardError::UnexpectedFrame);
                }
                let digest = format!("{:x}", Sha256::digest(&*bytes));
                if digest != expected.sha256 {
                    return Err(GuardError::InvalidManifest);
                }
                let verified = expected.index;
                *current = current.checked_add(1).ok_or(GuardError::InvalidManifest)?;
                if *current == artifacts.len() {
                    self.state = State::AwaitCommit {
                        attempt_id: attempt_id.clone(),
                        manifest_sha256: manifest_sha256.clone(),
                    };
                } else {
                    *chunk_sequence = 0;
                    bytes.clear();
                }
                OutputFrame::ArtifactVerified { index: verified }
            }
            (
                State::AwaitCommit {
                    attempt_id,
                    manifest_sha256,
                },
                InputFrame::Commit { .. },
            ) => {
                let output = OutputFrame::Committed {
                    attempt_id: attempt_id.clone(),
                    manifest_sha256: manifest_sha256.clone(),
                };
                self.state = State::Terminal;
                output
            }
            _ => return Err(GuardError::UnexpectedFrame),
        };
        let output_size = serde_json::to_vec(&output)
            .map_err(|_| GuardError::MalformedFrame)?
            .len();
        let next_output_used = self
            .output_used
            .checked_add(output_size)
            .ok_or(GuardError::OutputBudgetExceeded)?;
        if next_output_used > self.output_budget {
            return Err(GuardError::OutputBudgetExceeded);
        }
        self.input_used = next_input_used;
        self.output_used = next_output_used;
        Ok(Action::Output(output))
    }
}

pub fn parse_input_line(line: &str) -> Result<InputFrame, GuardError> {
    if line.len() > MAX_LINE_BYTES {
        return Err(GuardError::InputBudgetExceeded);
    }
    reject_duplicate_keys(line)?;
    serde_json::from_str(line).map_err(|_| GuardError::MalformedFrame)
}

fn validate_manifest(artifacts: &[ArtifactSpec]) -> Result<(), GuardError> {
    if artifacts.is_empty() || artifacts.len() > MAX_ARTIFACTS {
        return Err(GuardError::InvalidManifest);
    }
    let mut total = 0_u64;
    for (position, artifact) in artifacts.iter().enumerate() {
        if artifact.index != u32::try_from(position).map_err(|_| GuardError::InvalidManifest)? {
            return Err(GuardError::InvalidManifest);
        }
        artifact
            .validate()
            .map_err(|_| GuardError::InvalidManifest)?;
        total = total
            .checked_add(artifact.byte_count)
            .ok_or(GuardError::InvalidManifest)?;
    }
    Ok(())
}

fn validate_relative_path(path: &str) -> Result<(), GuardError> {
    if path.is_empty()
        || path.len() > MAX_RELATIVE_PATH_BYTES
        || path.starts_with('/')
        || path.contains('\\')
    {
        return Err(GuardError::InvalidPath);
    }
    for segment in path.split('/') {
        if segment.is_empty()
            || segment == "."
            || segment == ".."
            || segment.len() > MAX_SEGMENT_BYTES
            || is_reserved_segment(segment)
        {
            return Err(GuardError::InvalidPath);
        }
    }
    Ok(())
}

fn is_reserved_segment(segment: &str) -> bool {
    let base = segment
        .split('.')
        .next()
        .unwrap_or(segment)
        .to_ascii_uppercase();
    matches!(
        base.as_str(),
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
}

fn is_sha256(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn valid_identifier(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 255
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

fn reject_duplicate_keys(input: &str) -> Result<(), GuardError> {
    let mut deserializer = serde_json::Deserializer::from_str(input);
    DuplicateKeyDetector
        .deserialize(&mut deserializer)
        .map_err(|_| GuardError::MalformedFrame)?;
    deserializer.end().map_err(|_| GuardError::MalformedFrame)
}

struct DuplicateKeyDetector;
impl<'de> DeserializeSeed<'de> for DuplicateKeyDetector {
    type Value = ();
    fn deserialize<D: Deserializer<'de>>(self, deserializer: D) -> Result<Self::Value, D::Error> {
        deserializer.deserialize_any(DuplicateKeyVisitor)
    }
}
struct DuplicateKeyVisitor;
impl<'de> Visitor<'de> for DuplicateKeyVisitor {
    type Value = ();
    fn expecting(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
        formatter.write_str("JSON value without duplicate object keys")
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
    fn visit_borrowed_str<E: serde::de::Error>(self, _: &'de str) -> Result<(), E> {
        Ok(())
    }
    fn visit_string<E: serde::de::Error>(self, _: String) -> Result<(), E> {
        Ok(())
    }
    fn visit_none<E: serde::de::Error>(self) -> Result<(), E> {
        Ok(())
    }
    fn visit_unit<E: serde::de::Error>(self) -> Result<(), E> {
        Ok(())
    }
    fn visit_seq<A: serde::de::SeqAccess<'de>>(self, mut sequence: A) -> Result<(), A::Error> {
        while let Some(()) = sequence.next_element_seed(DuplicateKeyDetector)? {}
        Ok(())
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<(), A::Error> {
        let mut keys = std::collections::BTreeSet::new();
        while let Some(key) = map.next_key::<String>()? {
            if !keys.insert(key) {
                return Err(serde::de::Error::custom("duplicate JSON key"));
            }
            map.next_value_seed(DuplicateKeyDetector)?;
        }
        Ok(())
    }
}
