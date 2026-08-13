use crate::platform::{self, FileIdentity, NativeError};
use crate::protocol::{ArtifactSpec, PROTOCOL_VERSION};
use crate::supervisor::{SharedLifecycle, TotalDeadline};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::ffi::{CString, OsStr};
use std::fmt;
use std::fs::File;
use std::io::{Read, Write};
use std::path::Path;

pub const OUTPUT_DIRECTORY_NAME: &str = "生成结果";
pub const STAGING_PARENT_NAME: &str = ".onepix-staging-v1";
pub const INTERNAL_MARKER_NAME: &str = ".onepix-publication.json";
pub const FIXED_SLOT_COUNT: u8 = 32;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PublicationErrorKind {
    InvalidRoot,
    InvalidRequest,
    ReservedPath,
    CapacityFull,
    SlotOccupied,
    ArtifactOrder,
    ArtifactMismatch,
    TargetExists,
    UnsupportedFilesystem,
    IdentityChanged,
    Failed,
    Timeout,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProbeOutcome {
    AlreadyCommittedExact(CommittedReceipt),
    Conflict,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PublicationError {
    kind: PublicationErrorKind,
    retained: bool,
}

impl PublicationError {
    pub fn kind(&self) -> PublicationErrorKind {
        self.kind
    }

    pub fn is_retained(&self) -> bool {
        self.retained
    }

    fn before(kind: PublicationErrorKind) -> Self {
        Self {
            kind,
            retained: false,
        }
    }

    fn retained(kind: PublicationErrorKind) -> Self {
        Self {
            kind,
            retained: true,
        }
    }
}

impl fmt::Display for PublicationError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("project output publication failed")
    }
}

impl std::error::Error for PublicationError {}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PublicationRequest {
    pub protocol_version: String,
    pub project_id: String,
    pub task_id: String,
    pub attempt_id: String,
    pub slot: u8,
    pub manifest_sha256: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommittedReceipt {
    pub attempt_id: String,
    pub manifest_sha256: String,
}

#[derive(Debug)]
pub struct GuardedProjectRoot {
    parent: File,
    name: CString,
    root: File,
    root_identity: FileIdentity,
}

impl GuardedProjectRoot {
    pub fn open(path: &Path) -> Result<Self, PublicationError> {
        test_block_if(FailurePoint::Open);
        if !path.is_absolute() {
            return Err(PublicationError::before(PublicationErrorKind::InvalidRoot));
        }
        let parent_path = path
            .parent()
            .ok_or_else(|| PublicationError::before(PublicationErrorKind::InvalidRoot))?;
        let leaf = path
            .file_name()
            .ok_or_else(|| PublicationError::before(PublicationErrorKind::InvalidRoot))?;
        let name = c_string(leaf)
            .map_err(|_| PublicationError::before(PublicationErrorKind::InvalidRoot))?;
        let parent = platform::open_project_root(parent_path).map_err(map_root_native)?;
        let root = platform::open_dir_at(&parent, &name).map_err(map_root_native)?;
        let root_identity = platform::identity(&root).map_err(map_root_native)?;
        Ok(Self {
            parent,
            name,
            root,
            root_identity,
        })
    }

    pub fn opaque_identity(&self) -> String {
        platform::opaque(self.root_identity)
    }

    pub fn probe_committed_exact(
        &self,
        request: &PublicationRequest,
        artifacts: &[ArtifactSpec],
    ) -> Result<ProbeOutcome, PublicationError> {
        self.probe_committed_exact_inner(request, artifacts, || {})
    }

    fn probe_committed_exact_inner(
        &self,
        request: &PublicationRequest,
        artifacts: &[ArtifactSpec],
        before_final_revalidation: impl FnOnce(),
    ) -> Result<ProbeOutcome, PublicationError> {
        test_block_if(FailurePoint::Probe);
        validate_request(request)?;
        crate::protocol::validate_manifest(artifacts)
            .map_err(|_| PublicationError::before(PublicationErrorKind::InvalidRequest))?;
        if crate::protocol::canonical_manifest_sha256(artifacts) != request.manifest_sha256 {
            return Ok(ProbeOutcome::Conflict);
        }
        let output_name = CString::new(OUTPUT_DIRECTORY_NAME).expect("fixed output name");
        let output = match platform::open_dir_at(&self.root, &output_name) {
            Ok(output) => output,
            Err(NativeError::NotFound) => return Ok(ProbeOutcome::Conflict),
            Err(error) => return Err(map_before_native(error)),
        };
        let output_identity = platform::identity(&output).map_err(map_before_native)?;
        require_same_volume(self.root_identity, output_identity).map_err(map_before_native)?;
        let task_name = CString::new(request.task_id.as_bytes())
            .map_err(|_| PublicationError::before(PublicationErrorKind::InvalidRequest))?;
        let final_root = match platform::open_dir_at(&output, &task_name) {
            Ok(root) => root,
            Err(NativeError::NotFound) => return Ok(ProbeOutcome::Conflict),
            Err(NativeError::InvalidEntry | NativeError::IdentityChanged) => {
                return Ok(ProbeOutcome::Conflict)
            }
            Err(error) => return Err(map_before_native(error)),
        };
        let final_identity = platform::identity(&final_root).map_err(map_before_native)?;
        require_same_volume(self.root_identity, final_identity).map_err(map_before_native)?;
        if !marker_matches(&final_root, self.root_identity, request)? {
            return Ok(ProbeOutcome::Conflict);
        }
        for artifact in artifacts {
            if !artifact_matches(&final_root, self.root_identity, artifact)? {
                return Ok(ProbeOutcome::Conflict);
            }
        }
        let expected = artifacts
            .iter()
            .map(|artifact| artifact.relative_path.as_str())
            .collect::<Vec<_>>();
        if !platform::tree_contains_exactly(&final_root, &expected, INTERNAL_MARKER_NAME)
            .map_err(map_before_native)?
        {
            return Ok(ProbeOutcome::Conflict);
        }
        before_final_revalidation();
        if !probe_revalidate(&self.parent, &self.name, self.root_identity, true)?
            || !probe_revalidate(&self.root, &output_name, output_identity, true)?
            || !probe_revalidate(&output, &task_name, final_identity, true)?
        {
            return Ok(ProbeOutcome::Conflict);
        }
        Ok(ProbeOutcome::AlreadyCommittedExact(CommittedReceipt {
            attempt_id: request.attempt_id.clone(),
            manifest_sha256: request.manifest_sha256.clone(),
        }))
    }
}

fn probe_revalidate(
    parent: &File,
    name: &CString,
    identity: FileIdentity,
    directory: bool,
) -> Result<bool, PublicationError> {
    match platform::revalidate_at(parent, name, identity, directory) {
        Ok(()) => Ok(true),
        Err(
            NativeError::InvalidRoot
            | NativeError::InvalidEntry
            | NativeError::NotFound
            | NativeError::IdentityChanged
            | NativeError::CreatedButUnopened
            | NativeError::Exists,
        ) => Ok(false),
        Err(error) => Err(map_before_native(error)),
    }
}

#[derive(Debug)]
pub struct PublicationSession {
    project: GuardedProjectRoot,
    request: PublicationRequest,
    output: File,
    output_identity: FileIdentity,
    staging: File,
    staging_identity: FileIdentity,
    slot: File,
    slot_identity: FileIdentity,
    slot_name: CString,
    marker_identity: FileIdentity,
    marker_sha256: [u8; 32],
    marker_len: u64,
    directories: BTreeMap<String, FileIdentity>,
    artifacts: Vec<CompletedArtifact>,
    active: Option<ActiveArtifact>,
    next_index: u32,
}

#[derive(Debug)]
struct ActiveArtifact {
    spec: ArtifactSpec,
    file: File,
    identity: FileIdentity,
    written: u64,
    hasher: Sha256,
}

#[derive(Debug)]
struct CompletedArtifact {
    spec: ArtifactSpec,
    identity: FileIdentity,
}

#[derive(Serialize)]
struct AttemptMarker<'a> {
    protocol_version: &'a str,
    project_id: &'a str,
    task_id: &'a str,
    attempt_id: &'a str,
    slot: u8,
    manifest_sha256: &'a str,
}

impl PublicationSession {
    pub fn reserve(
        project: GuardedProjectRoot,
        request: PublicationRequest,
    ) -> Result<Self, PublicationError> {
        Self::reserve_inner(project, request, None)
    }

    pub fn reserve_supervised(
        project: GuardedProjectRoot,
        request: PublicationRequest,
        lifecycle: &SharedLifecycle,
    ) -> Result<Self, PublicationError> {
        Self::reserve_inner(project, request, Some(lifecycle))
    }

    fn reserve_inner(
        project: GuardedProjectRoot,
        request: PublicationRequest,
        lifecycle: Option<&SharedLifecycle>,
    ) -> Result<Self, PublicationError> {
        validate_request(&request)?;
        let output_name = CString::new(OUTPUT_DIRECTORY_NAME).expect("fixed output name");
        let output =
            platform::open_or_create_dir(&project.root, &output_name).map_err(map_before_native)?;
        let output_identity = platform::identity(&output).map_err(map_before_native)?;
        require_same_volume(project.root_identity, output_identity).map_err(map_before_native)?;
        let staging_name = CString::new(STAGING_PARENT_NAME).expect("fixed staging name");
        let staging =
            platform::open_or_create_dir(&output, &staging_name).map_err(map_before_native)?;
        let staging_identity = platform::identity(&staging).map_err(map_before_native)?;
        require_same_volume(project.root_identity, staging_identity).map_err(map_before_native)?;
        let slot_name = CString::new(format!("slot-{:02}", request.slot))
            .map_err(|_| PublicationError::before(PublicationErrorKind::InvalidRequest))?;
        if let Some(lifecycle) = lifecycle {
            lifecycle
                .lock()
                .unwrap_or_else(|poison| poison.into_inner())
                .mark_slot_might_exist();
        }
        let slot = match platform::create_dir_exclusive(&staging, &slot_name) {
            Ok(slot) => slot,
            Err(NativeError::Exists) => {
                let all_slots_occupied = (0..FIXED_SLOT_COUNT).all(|slot| {
                    let name =
                        CString::new(format!("slot-{slot:02}")).expect("fixed ASCII slot name");
                    match platform::open_dir_at(&staging, &name) {
                        Ok(directory) => platform::identity(&directory)
                            .map(|identity| {
                                require_same_volume(project.root_identity, identity).is_ok()
                            })
                            .unwrap_or(false),
                        Err(_) => false,
                    }
                });
                return Err(PublicationError::before(if all_slots_occupied {
                    PublicationErrorKind::CapacityFull
                } else {
                    PublicationErrorKind::SlotOccupied
                }));
            }
            Err(NativeError::CreatedButUnopened) => {
                return Err(PublicationError::retained(
                    PublicationErrorKind::IdentityChanged,
                ))
            }
            Err(error) => return Err(map_before_native(error)),
        };
        let slot_identity = platform::identity(&slot).map_err(map_retained_native)?;
        require_same_volume(project.root_identity, slot_identity).map_err(map_retained_native)?;
        test_fail_if(FailurePoint::Marker)?;
        let marker_name = CString::new(INTERNAL_MARKER_NAME).expect("fixed marker name");
        let mut marker =
            platform::create_file_exclusive(&slot, &marker_name).map_err(map_retained_native)?;
        let marker_bytes = serde_json::to_vec(&AttemptMarker {
            protocol_version: &request.protocol_version,
            project_id: &request.project_id,
            task_id: &request.task_id,
            attempt_id: &request.attempt_id,
            slot: request.slot,
            manifest_sha256: &request.manifest_sha256,
        })
        .map_err(|_| PublicationError::retained(PublicationErrorKind::Failed))?;
        marker
            .write_all(&marker_bytes)
            .and_then(|()| marker.sync_all())
            .map_err(|_| PublicationError::retained(PublicationErrorKind::Failed))?;
        platform::verify_regular(&marker).map_err(map_retained_native)?;
        let marker_identity = platform::identity(&marker).map_err(map_retained_native)?;
        let marker_sha256: [u8; 32] = Sha256::digest(&marker_bytes).into();
        Ok(Self {
            project,
            request,
            output,
            output_identity,
            staging,
            staging_identity,
            slot,
            slot_identity,
            slot_name,
            marker_identity,
            marker_sha256,
            marker_len: marker_bytes.len() as u64,
            directories: BTreeMap::new(),
            artifacts: Vec::new(),
            active: None,
            next_index: 0,
        })
    }

    pub fn start_artifact(&mut self, spec: &ArtifactSpec) -> Result<(), PublicationError> {
        if self.active.is_some() || spec.index != self.next_index {
            return Err(PublicationError::retained(
                PublicationErrorKind::ArtifactOrder,
            ));
        }
        test_fail_if(FailurePoint::Directory)?;
        let segments = split_artifact_path(&spec.relative_path)?;
        if segments.iter().any(|segment| {
            matches!(
                segment.to_str(),
                Ok(INTERNAL_MARKER_NAME | STAGING_PARENT_NAME)
            )
        }) {
            return Err(PublicationError::retained(
                PublicationErrorKind::ReservedPath,
            ));
        }
        let mut directory = self
            .slot
            .try_clone()
            .map_err(|_| PublicationError::retained(PublicationErrorKind::IdentityChanged))?;
        let mut key = String::new();
        for segment in &segments[..segments.len() - 1] {
            if !key.is_empty() {
                key.push('/');
            }
            key.push_str(segment.to_str().expect("validated UTF-8"));
            let opened =
                platform::open_or_create_dir(&directory, segment).map_err(map_retained_native)?;
            let identity = platform::identity(&opened).map_err(map_retained_native)?;
            require_same_volume(self.project.root_identity, identity)
                .map_err(map_retained_native)?;
            if let Some(expected) = self.directories.get(&key) {
                if *expected != identity {
                    return Err(PublicationError::retained(
                        PublicationErrorKind::IdentityChanged,
                    ));
                }
            } else {
                self.directories.insert(key.clone(), identity);
            }
            directory = opened;
        }
        let file = platform::create_file_exclusive(
            &directory,
            segments.last().expect("artifact has a leaf"),
        )
        .map_err(map_retained_native)?;
        let identity = platform::identity(&file).map_err(map_retained_native)?;
        require_same_volume(self.project.root_identity, identity).map_err(map_retained_native)?;
        self.active = Some(ActiveArtifact {
            spec: spec.clone(),
            file,
            identity,
            written: 0,
            hasher: Sha256::new(),
        });
        Ok(())
    }

    pub fn write_artifact(&mut self, index: u32, bytes: &[u8]) -> Result<(), PublicationError> {
        let active = self
            .active
            .as_mut()
            .ok_or_else(|| PublicationError::retained(PublicationErrorKind::ArtifactOrder))?;
        if active.spec.index != index || bytes.is_empty() {
            return Err(PublicationError::retained(
                PublicationErrorKind::ArtifactOrder,
            ));
        }
        let next = active
            .written
            .checked_add(bytes.len() as u64)
            .ok_or_else(|| PublicationError::retained(PublicationErrorKind::ArtifactMismatch))?;
        if next > active.spec.byte_count {
            return Err(PublicationError::retained(
                PublicationErrorKind::ArtifactMismatch,
            ));
        }
        test_fail_if(FailurePoint::ArtifactWrite)?;
        active
            .file
            .write_all(bytes)
            .map_err(|_| PublicationError::retained(PublicationErrorKind::Failed))?;
        active.hasher.update(bytes);
        active.written = next;
        Ok(())
    }

    pub fn finish_artifact(&mut self, index: u32) -> Result<(), PublicationError> {
        let active = self
            .active
            .take()
            .ok_or_else(|| PublicationError::retained(PublicationErrorKind::ArtifactOrder))?;
        if active.spec.index != index
            || active.written != active.spec.byte_count
            || format!("{:x}", active.hasher.finalize()) != active.spec.sha256
        {
            return Err(PublicationError::retained(
                PublicationErrorKind::ArtifactMismatch,
            ));
        }
        test_fail_if(FailurePoint::ArtifactFlush)?;
        active
            .file
            .sync_all()
            .map_err(|_| PublicationError::retained(PublicationErrorKind::Failed))?;
        test_fail_if(FailurePoint::ArtifactVerify)?;
        platform::verify_regular(&active.file).map_err(map_retained_native)?;
        if platform::identity(&active.file).map_err(map_retained_native)? != active.identity {
            return Err(PublicationError::retained(
                PublicationErrorKind::IdentityChanged,
            ));
        }
        self.artifacts.push(CompletedArtifact {
            spec: active.spec,
            identity: active.identity,
        });
        self.next_index = self
            .next_index
            .checked_add(1)
            .ok_or_else(|| PublicationError::retained(PublicationErrorKind::ArtifactOrder))?;
        Ok(())
    }

    pub fn commit_no_replace(self) -> Result<CommittedReceipt, PublicationError> {
        self.commit_inner(
            || Ok(()),
            |staging, slot, output, task| {
                platform::rename_no_replace(staging, slot, output, task).map_err(map_commit_native)
            },
        )
    }

    pub fn commit_no_replace_supervised(
        self,
        lifecycle: &SharedLifecycle,
        deadline: TotalDeadline,
    ) -> Result<CommittedReceipt, PublicationError> {
        self.commit_inner(
            || Ok(()),
            |staging, slot, output, task| {
                let mut state = lifecycle
                    .lock()
                    .unwrap_or_else(|poison| poison.into_inner());
                if deadline.is_expired() || state.is_terminal_claimed() {
                    return Err(PublicationError::retained(PublicationErrorKind::Timeout));
                }
                match platform::rename_no_replace(staging, slot, output, task) {
                    Ok(()) => {
                        state.mark_committed();
                        Ok(())
                    }
                    Err(error) => Err(map_commit_native(error)),
                }
            },
        )
    }

    fn commit_inner<B, L>(
        self,
        immediately_before_rename: B,
        linearize: L,
    ) -> Result<CommittedReceipt, PublicationError>
    where
        B: FnOnce() -> Result<(), PublicationError>,
        L: FnOnce(&File, &CString, &File, &CString) -> Result<(), PublicationError>,
    {
        if self.active.is_some() || self.artifacts.is_empty() {
            return Err(PublicationError::retained(
                PublicationErrorKind::ArtifactOrder,
            ));
        }
        let listed = self
            .artifacts
            .iter()
            .map(|artifact| artifact.spec.clone())
            .collect::<Vec<_>>();
        if crate::protocol::canonical_manifest_sha256(&listed) != self.request.manifest_sha256 {
            return Err(PublicationError::retained(
                PublicationErrorKind::ArtifactMismatch,
            ));
        }
        self.verify_marker()?;
        for artifact in &self.artifacts {
            self.verify_artifact(artifact)?;
        }
        test_fail_if(FailurePoint::TreeFlush)?;
        self.flush_directories()?;
        self.revalidate_tree()?;

        let task_name = CString::new(self.request.task_id.as_bytes())
            .map_err(|_| PublicationError::retained(PublicationErrorKind::InvalidRequest))?;
        test_fail_if(FailurePoint::Rename)?;
        immediately_before_rename()?;
        match linearize(&self.staging, &self.slot_name, &self.output, &task_name) {
            Ok(()) => {
                // The rename is the linearization point. A post-commit sync error
                // can make recovery ambiguous but must never fabricate rollback.
                let _ = platform::sync_dir(&self.output);
                Ok(CommittedReceipt {
                    attempt_id: self.request.attempt_id,
                    manifest_sha256: self.request.manifest_sha256,
                })
            }
            Err(error) => Err(error),
        }
    }

    fn verify_marker(&self) -> Result<(), PublicationError> {
        let marker_name = CString::new(INTERNAL_MARKER_NAME).expect("fixed marker name");
        platform::revalidate_at(&self.slot, &marker_name, self.marker_identity, false)
            .map_err(map_retained_native)?;
        let mut marker =
            platform::open_regular_at(&self.slot, &marker_name).map_err(map_retained_native)?;
        if marker
            .metadata()
            .map_err(|_| PublicationError::retained(PublicationErrorKind::IdentityChanged))?
            .len()
            != self.marker_len
        {
            return Err(PublicationError::retained(
                PublicationErrorKind::IdentityChanged,
            ));
        }
        let mut hasher = Sha256::new();
        let mut buffer = [0_u8; 1024];
        loop {
            let read = marker
                .read(&mut buffer)
                .map_err(|_| PublicationError::retained(PublicationErrorKind::IdentityChanged))?;
            if read == 0 {
                break;
            }
            hasher.update(&buffer[..read]);
        }
        let digest: [u8; 32] = hasher.finalize().into();
        if digest == self.marker_sha256 {
            Ok(())
        } else {
            Err(PublicationError::retained(
                PublicationErrorKind::IdentityChanged,
            ))
        }
    }

    fn verify_artifact(&self, artifact: &CompletedArtifact) -> Result<(), PublicationError> {
        let segments = split_artifact_path(&artifact.spec.relative_path)?;
        let mut directory = self
            .slot
            .try_clone()
            .map_err(|_| PublicationError::retained(PublicationErrorKind::IdentityChanged))?;
        let mut key = String::new();
        for segment in &segments[..segments.len() - 1] {
            if !key.is_empty() {
                key.push('/');
            }
            key.push_str(segment.to_str().expect("validated UTF-8"));
            let opened = platform::open_dir_at(&directory, segment).map_err(map_retained_native)?;
            require_same_volume(
                self.project.root_identity,
                platform::identity(&opened).map_err(map_retained_native)?,
            )
            .map_err(map_retained_native)?;
            if self.directories.get(&key).copied()
                != Some(platform::identity(&opened).map_err(map_retained_native)?)
            {
                return Err(PublicationError::retained(
                    PublicationErrorKind::IdentityChanged,
                ));
            }
            directory = opened;
        }
        let mut file =
            platform::open_regular_at(&directory, segments.last().expect("artifact has a leaf"))
                .map_err(map_retained_native)?;
        require_same_volume(
            self.project.root_identity,
            platform::identity(&file).map_err(map_retained_native)?,
        )
        .map_err(map_retained_native)?;
        if platform::identity(&file).map_err(map_retained_native)? != artifact.identity {
            return Err(PublicationError::retained(
                PublicationErrorKind::IdentityChanged,
            ));
        }
        let metadata = file
            .metadata()
            .map_err(|_| PublicationError::retained(PublicationErrorKind::ArtifactMismatch))?;
        if metadata.len() != artifact.spec.byte_count {
            return Err(PublicationError::retained(
                PublicationErrorKind::ArtifactMismatch,
            ));
        }
        let mut hasher = Sha256::new();
        let mut buffer = [0_u8; 64 * 1024];
        loop {
            let read = file
                .read(&mut buffer)
                .map_err(|_| PublicationError::retained(PublicationErrorKind::ArtifactMismatch))?;
            if read == 0 {
                break;
            }
            hasher.update(&buffer[..read]);
        }
        if format!("{:x}", hasher.finalize()) != artifact.spec.sha256 {
            return Err(PublicationError::retained(
                PublicationErrorKind::ArtifactMismatch,
            ));
        }
        Ok(())
    }

    fn flush_directories(&self) -> Result<(), PublicationError> {
        let mut paths = self.directories.keys().cloned().collect::<Vec<_>>();
        paths.sort_by_key(|path| std::cmp::Reverse(path.matches('/').count()));
        for path in paths {
            let directory = self.open_directory(&path)?;
            platform::sync_dir(&directory).map_err(map_retained_native)?;
        }
        platform::sync_dir(&self.slot).map_err(map_retained_native)?;
        platform::sync_dir(&self.staging).map_err(map_retained_native)?;
        platform::sync_dir(&self.output).map_err(map_retained_native)?;
        platform::sync_dir(&self.project.root).map_err(map_retained_native)
    }

    fn open_directory(&self, path: &str) -> Result<File, PublicationError> {
        let mut directory = self
            .slot
            .try_clone()
            .map_err(|_| PublicationError::retained(PublicationErrorKind::IdentityChanged))?;
        let mut key = String::new();
        for raw in path.split('/') {
            if !key.is_empty() {
                key.push('/');
            }
            key.push_str(raw);
            let name = CString::new(raw).expect("validated path segment");
            let opened = platform::open_dir_at(&directory, &name).map_err(map_retained_native)?;
            if self.directories.get(&key).copied()
                != Some(platform::identity(&opened).map_err(map_retained_native)?)
            {
                return Err(PublicationError::retained(
                    PublicationErrorKind::IdentityChanged,
                ));
            }
            directory = opened;
        }
        Ok(directory)
    }

    fn revalidate_tree(&self) -> Result<(), PublicationError> {
        let output_name = CString::new(OUTPUT_DIRECTORY_NAME).expect("fixed output name");
        let staging_name = CString::new(STAGING_PARENT_NAME).expect("fixed staging name");
        platform::revalidate_at(
            &self.project.parent,
            &self.project.name,
            self.project.root_identity,
            true,
        )
        .and_then(|()| {
            platform::revalidate_at(&self.project.root, &output_name, self.output_identity, true)
        })
        .and_then(|()| {
            platform::revalidate_at(&self.output, &staging_name, self.staging_identity, true)
        })
        .and_then(|()| {
            platform::revalidate_at(&self.staging, &self.slot_name, self.slot_identity, true)
        })
        .map_err(map_retained_native)
    }
}

fn validate_request(request: &PublicationRequest) -> Result<(), PublicationError> {
    if request.protocol_version != PROTOCOL_VERSION
        || request.slot >= FIXED_SLOT_COUNT
        || !valid_id(&request.project_id)
        || !valid_id(&request.task_id)
        || !valid_id(&request.attempt_id)
        || !valid_sha(&request.manifest_sha256)
    {
        Err(PublicationError::before(
            PublicationErrorKind::InvalidRequest,
        ))
    } else {
        Ok(())
    }
}

fn valid_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 255
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

fn valid_sha(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn split_artifact_path(path: &str) -> Result<Vec<CString>, PublicationError> {
    if path.is_empty() || path.starts_with('/') || path.contains('\0') {
        return Err(PublicationError::retained(
            PublicationErrorKind::InvalidRequest,
        ));
    }
    path.split('/')
        .map(|segment| {
            if segment.is_empty() || matches!(segment, "." | "..") {
                Err(PublicationError::retained(
                    PublicationErrorKind::InvalidRequest,
                ))
            } else {
                CString::new(segment)
                    .map_err(|_| PublicationError::retained(PublicationErrorKind::InvalidRequest))
            }
        })
        .collect()
}

fn marker_matches(
    final_root: &File,
    root_identity: FileIdentity,
    request: &PublicationRequest,
) -> Result<bool, PublicationError> {
    let marker_name = CString::new(INTERNAL_MARKER_NAME).expect("fixed marker name");
    let marker = match platform::open_regular_at(final_root, &marker_name) {
        Ok(marker) => marker,
        Err(_) => return Ok(false),
    };
    let identity = platform::identity(&marker).map_err(map_before_native)?;
    if require_same_volume(root_identity, identity).is_err() {
        return Ok(false);
    }
    let mut bytes = Vec::new();
    marker
        .take(4097)
        .read_to_end(&mut bytes)
        .map_err(|_| PublicationError::before(PublicationErrorKind::Failed))?;
    if bytes.len() > 4096 {
        return Ok(false);
    }
    let expected = serde_json::to_vec(&AttemptMarker {
        protocol_version: &request.protocol_version,
        project_id: &request.project_id,
        task_id: &request.task_id,
        attempt_id: &request.attempt_id,
        slot: request.slot,
        manifest_sha256: &request.manifest_sha256,
    })
    .map_err(|_| PublicationError::before(PublicationErrorKind::Failed))?;
    if bytes != expected {
        return Ok(false);
    }
    Ok(platform::revalidate_at(final_root, &marker_name, identity, false).is_ok())
}

fn artifact_matches(
    final_root: &File,
    root_identity: FileIdentity,
    artifact: &ArtifactSpec,
) -> Result<bool, PublicationError> {
    let segments = split_artifact_path(&artifact.relative_path)?;
    let mut directory = final_root
        .try_clone()
        .map_err(|_| PublicationError::before(PublicationErrorKind::Failed))?;
    let mut directory_identities = Vec::new();
    for segment in &segments[..segments.len() - 1] {
        directory = match platform::open_dir_at(&directory, segment) {
            Ok(directory) => directory,
            Err(_) => return Ok(false),
        };
        let identity = platform::identity(&directory).map_err(map_before_native)?;
        if require_same_volume(root_identity, identity).is_err() {
            return Ok(false);
        }
        directory_identities.push(identity);
    }
    let mut file =
        match platform::open_regular_at(&directory, segments.last().expect("artifact has leaf")) {
            Ok(file) => file,
            Err(_) => return Ok(false),
        };
    let identity = platform::identity(&file).map_err(map_before_native)?;
    if require_same_volume(root_identity, identity).is_err()
        || file
            .metadata()
            .map_err(|_| PublicationError::before(PublicationErrorKind::Failed))?
            .len()
            != artifact.byte_count
    {
        return Ok(false);
    }
    let mut hasher = Sha256::new();
    let mut buffer = [0_u8; 64 * 1024];
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|_| PublicationError::before(PublicationErrorKind::Failed))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    if format!("{:x}", hasher.finalize()) != artifact.sha256 {
        return Ok(false);
    }
    let mut revalidated_directory = final_root
        .try_clone()
        .map_err(|_| PublicationError::before(PublicationErrorKind::Failed))?;
    for (segment, expected) in segments[..segments.len() - 1]
        .iter()
        .zip(directory_identities)
    {
        if platform::revalidate_at(&revalidated_directory, segment, expected, true).is_err() {
            return Ok(false);
        }
        revalidated_directory = match platform::open_dir_at(&revalidated_directory, segment) {
            Ok(directory) => directory,
            Err(_) => return Ok(false),
        };
    }
    Ok(platform::revalidate_at(
        &revalidated_directory,
        segments.last().expect("artifact has leaf"),
        identity,
        false,
    )
    .is_ok())
}

fn c_string(value: &OsStr) -> Result<CString, ()> {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        CString::new(value.as_bytes()).map_err(|_| ())
    }
    #[cfg(windows)]
    {
        value
            .to_str()
            .ok_or(())
            .and_then(|text| CString::new(text).map_err(|_| ()))
    }
}

fn map_before_native(error: NativeError) -> PublicationError {
    PublicationError::before(match error {
        NativeError::InvalidRoot => PublicationErrorKind::InvalidRoot,
        NativeError::InvalidEntry
        | NativeError::NotFound
        | NativeError::IdentityChanged
        | NativeError::CreatedButUnopened => PublicationErrorKind::IdentityChanged,
        NativeError::Exists => PublicationErrorKind::SlotOccupied,
        NativeError::Unsupported => PublicationErrorKind::UnsupportedFilesystem,
        NativeError::Io => PublicationErrorKind::Failed,
    })
}

fn map_retained_native(error: NativeError) -> PublicationError {
    PublicationError::retained(match error {
        NativeError::InvalidRoot
        | NativeError::InvalidEntry
        | NativeError::NotFound
        | NativeError::IdentityChanged
        | NativeError::CreatedButUnopened => PublicationErrorKind::IdentityChanged,
        NativeError::Exists => PublicationErrorKind::SlotOccupied,
        NativeError::Unsupported => PublicationErrorKind::UnsupportedFilesystem,
        NativeError::Io => PublicationErrorKind::Failed,
    })
}

fn map_commit_native(error: NativeError) -> PublicationError {
    if error == NativeError::Exists {
        PublicationError::retained(PublicationErrorKind::TargetExists)
    } else {
        map_retained_native(error)
    }
}

fn map_root_native(error: NativeError) -> PublicationError {
    PublicationError::before(match error {
        NativeError::InvalidRoot | NativeError::InvalidEntry | NativeError::NotFound => {
            PublicationErrorKind::InvalidRoot
        }
        NativeError::IdentityChanged | NativeError::CreatedButUnopened => {
            PublicationErrorKind::IdentityChanged
        }
        NativeError::Unsupported => PublicationErrorKind::UnsupportedFilesystem,
        NativeError::Exists | NativeError::Io => PublicationErrorKind::Failed,
    })
}

fn require_same_volume(root: FileIdentity, candidate: FileIdentity) -> Result<(), NativeError> {
    if root.volume == candidate.volume && root.mount == candidate.mount {
        Ok(())
    } else {
        Err(NativeError::Unsupported)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum FailurePoint {
    Open,
    Probe,
    Marker,
    Directory,
    ArtifactWrite,
    ArtifactFlush,
    ArtifactVerify,
    TreeFlush,
    Rename,
}

#[cfg(test)]
static TEST_BLOCK_POINT: std::sync::Mutex<Option<FailurePoint>> = std::sync::Mutex::new(None);

#[cfg(test)]
pub(crate) fn block_next_phase(name: &str) {
    let point = match name {
        "open" => FailurePoint::Open,
        "write" => FailurePoint::ArtifactWrite,
        "fsync" => FailurePoint::TreeFlush,
        "probe" => FailurePoint::Probe,
        "rename" => FailurePoint::Rename,
        _ => panic!("unknown test phase"),
    };
    *TEST_BLOCK_POINT.lock().unwrap() = Some(point);
}

#[cfg(test)]
pub(crate) fn exercise_blocked_phase(name: &str) {
    block_next_phase(name);
    let point = match name {
        "open" => FailurePoint::Open,
        "write" => FailurePoint::ArtifactWrite,
        "fsync" => FailurePoint::TreeFlush,
        "probe" => FailurePoint::Probe,
        "rename" => FailurePoint::Rename,
        _ => panic!("unknown test phase"),
    };
    test_block_if(point);
}

#[cfg(test)]
fn test_block_if(point: FailurePoint) {
    let should_block = {
        let mut selected = TEST_BLOCK_POINT.lock().unwrap();
        if *selected == Some(point) {
            *selected = None;
            true
        } else {
            false
        }
    };
    if should_block {
        std::thread::sleep(std::time::Duration::from_secs(30));
    }
}

#[cfg(not(test))]
fn test_block_if(_point: FailurePoint) {}

#[cfg(test)]
thread_local! {
    static TEST_FAILURE_POINT: std::cell::Cell<Option<FailurePoint>> = const { std::cell::Cell::new(None) };
}

#[cfg(test)]
fn test_fail_if(point: FailurePoint) -> Result<(), PublicationError> {
    test_block_if(point);
    TEST_FAILURE_POINT.with(|failure| {
        if failure.get() == Some(point) {
            failure.set(None);
            Err(PublicationError::retained(PublicationErrorKind::Failed))
        } else {
            Ok(())
        }
    })
}

#[cfg(not(test))]
fn test_fail_if(_point: FailurePoint) -> Result<(), PublicationError> {
    Ok(())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::protocol::canonical_manifest_sha256;
    use std::path::PathBuf;
    use std::process;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    static TEST_DIRECTORY_SEQUENCE: AtomicU64 = AtomicU64::new(0);

    struct TestDir(PathBuf);
    impl TestDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "onepix-rename-race-{}-{}-{}",
                process::id(),
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap()
                    .as_nanos(),
                TEST_DIRECTORY_SEQUENCE.fetch_add(1, Ordering::Relaxed)
            ));
            std::fs::create_dir(&path).unwrap();
            Self(std::fs::canonicalize(path).unwrap())
        }
    }
    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn immediately_before_rename_insertion_is_not_replaced() {
        let project = TestDir::new();
        let bytes = b"guarded";
        let spec = ArtifactSpec::new(
            0,
            "result.txt".into(),
            bytes.len() as u64,
            format!("{:x}", Sha256::digest(bytes)),
        )
        .unwrap();
        let digest = canonical_manifest_sha256(std::slice::from_ref(&spec));
        let root = GuardedProjectRoot::open(&project.0).unwrap();
        let mut session = PublicationSession::reserve(
            root,
            PublicationRequest {
                protocol_version: PROTOCOL_VERSION.into(),
                project_id: "project-a".into(),
                task_id: "task-a".into(),
                attempt_id: "attempt-a".into(),
                slot: 0,
                manifest_sha256: digest,
            },
        )
        .unwrap();
        session.start_artifact(&spec).unwrap();
        session.write_artifact(0, bytes).unwrap();
        session.finish_artifact(0).unwrap();
        let target = project.0.join(OUTPUT_DIRECTORY_NAME).join("task-a");
        let error = session
            .commit_inner(
                || {
                    std::fs::create_dir(&target)
                        .and_then(|()| std::fs::write(target.join("owned.txt"), b"user"))
                        .map_err(|_| PublicationError::retained(PublicationErrorKind::Failed))
                },
                |staging, slot, output, task| {
                    platform::rename_no_replace(staging, slot, output, task)
                        .map_err(map_commit_native)
                },
            )
            .unwrap_err();
        assert_eq!(error.kind(), PublicationErrorKind::TargetExists);
        assert_eq!(std::fs::read(target.join("owned.txt")).unwrap(), b"user");
        assert!(project
            .0
            .join(OUTPUT_DIRECTORY_NAME)
            .join(STAGING_PARENT_NAME)
            .join("slot-00")
            .exists());
    }

    #[test]
    fn every_injected_build_phase_retains_without_recursive_cleanup() {
        for point in [
            FailurePoint::Marker,
            FailurePoint::Directory,
            FailurePoint::ArtifactWrite,
            FailurePoint::ArtifactFlush,
            FailurePoint::ArtifactVerify,
            FailurePoint::TreeFlush,
            FailurePoint::Rename,
        ] {
            let project = TestDir::new();
            let bytes = b"x";
            let relative_path = if point == FailurePoint::Directory {
                "dir/x.txt"
            } else {
                "x.txt"
            };
            let spec = ArtifactSpec::new(
                0,
                relative_path.into(),
                bytes.len() as u64,
                format!("{:x}", Sha256::digest(bytes)),
            )
            .unwrap();
            let digest = canonical_manifest_sha256(std::slice::from_ref(&spec));
            let root = GuardedProjectRoot::open(&project.0).unwrap();
            TEST_FAILURE_POINT.with(|failure| failure.set(Some(point)));
            let reserved = PublicationSession::reserve(
                root,
                PublicationRequest {
                    protocol_version: PROTOCOL_VERSION.into(),
                    project_id: "project-a".into(),
                    task_id: "task-a".into(),
                    attempt_id: "attempt-a".into(),
                    slot: 0,
                    manifest_sha256: digest,
                },
            );
            if point == FailurePoint::Marker {
                let error = reserved.unwrap_err();
                assert!(error.is_retained());
            } else {
                let mut session = reserved.unwrap();
                let result = session.start_artifact(&spec);
                if point == FailurePoint::Directory {
                    assert!(result.unwrap_err().is_retained());
                } else {
                    result.unwrap();
                    let result = session.write_artifact(0, bytes);
                    if point == FailurePoint::ArtifactWrite {
                        assert!(result.unwrap_err().is_retained());
                    } else {
                        result.unwrap();
                        let result = session.finish_artifact(0);
                        if matches!(
                            point,
                            FailurePoint::ArtifactFlush | FailurePoint::ArtifactVerify
                        ) {
                            assert!(result.unwrap_err().is_retained());
                        } else {
                            result.unwrap();
                            assert!(session.commit_no_replace().unwrap_err().is_retained());
                        }
                    }
                }
            }
            let slot = project
                .0
                .join(OUTPUT_DIRECTORY_NAME)
                .join(STAGING_PARENT_NAME)
                .join("slot-00");
            assert!(slot.exists(), "{point:?}");
            let marker = slot.join(INTERNAL_MARKER_NAME);
            match point {
                FailurePoint::Marker => assert!(!marker.exists()),
                _ => assert!(marker.exists()),
            }
            let artifact = slot.join(relative_path);
            match point {
                FailurePoint::ArtifactFlush
                | FailurePoint::ArtifactVerify
                | FailurePoint::TreeFlush
                | FailurePoint::Rename => {
                    assert_eq!(std::fs::read(&artifact).unwrap(), bytes, "{point:?}")
                }
                _ => {}
            }
            assert!(!project
                .0
                .join(OUTPUT_DIRECTORY_NAME)
                .join("task-a")
                .exists());
            TEST_FAILURE_POINT.with(|failure| failure.set(None));
        }
    }

    #[test]
    fn unsupported_no_replace_adapter_result_is_retained() {
        let project = TestDir::new();
        let bytes = b"x";
        let spec = ArtifactSpec::new(0, "x.txt".into(), 1, format!("{:x}", Sha256::digest(bytes)))
            .unwrap();
        let root = GuardedProjectRoot::open(&project.0).unwrap();
        let mut session = PublicationSession::reserve(
            root,
            PublicationRequest {
                protocol_version: PROTOCOL_VERSION.into(),
                project_id: "project-a".into(),
                task_id: "task-a".into(),
                attempt_id: "attempt-a".into(),
                slot: 0,
                manifest_sha256: canonical_manifest_sha256(std::slice::from_ref(&spec)),
            },
        )
        .unwrap();
        session.start_artifact(&spec).unwrap();
        session.write_artifact(0, bytes).unwrap();
        session.finish_artifact(0).unwrap();
        crate::platform::fail_next_rename_unsupported();
        let error = session.commit_no_replace().unwrap_err();
        assert_eq!(error.kind(), PublicationErrorKind::UnsupportedFilesystem);
        assert!(error.is_retained());
        assert_eq!(
            std::fs::read(
                project
                    .0
                    .join(OUTPUT_DIRECTORY_NAME)
                    .join(STAGING_PARENT_NAME)
                    .join("slot-00/x.txt")
            )
            .unwrap(),
            bytes
        );
    }

    #[test]
    fn mount_identity_mismatch_is_rejected_even_when_volume_matches() {
        let root = FileIdentity {
            volume: 7,
            mount: 11,
            file: [1; 16],
        };
        let bind_mount = FileIdentity {
            volume: 7,
            mount: 12,
            file: [2; 16],
        };
        assert_eq!(
            require_same_volume(root, bind_mount),
            Err(NativeError::Unsupported)
        );
    }

    #[test]
    fn root_native_errors_preserve_unsupported_identity_and_io_categories() {
        assert_eq!(
            map_root_native(NativeError::Unsupported).kind(),
            PublicationErrorKind::UnsupportedFilesystem
        );
        assert_eq!(
            map_root_native(NativeError::IdentityChanged).kind(),
            PublicationErrorKind::IdentityChanged
        );
        assert_eq!(
            map_root_native(NativeError::Io).kind(),
            PublicationErrorKind::Failed
        );
        assert_eq!(
            map_root_native(NativeError::NotFound).kind(),
            PublicationErrorKind::InvalidRoot
        );
    }

    #[test]
    fn created_but_unopened_slot_is_retained_and_never_cleaned() {
        let project = TestDir::new();
        let spec =
            ArtifactSpec::new(0, "x.txt".into(), 1, format!("{:x}", Sha256::digest(b"x"))).unwrap();
        let root = GuardedProjectRoot::open(&project.0).unwrap();
        crate::platform::fail_next_created_directory_open();
        let error = PublicationSession::reserve(
            root,
            PublicationRequest {
                protocol_version: PROTOCOL_VERSION.into(),
                project_id: "project-a".into(),
                task_id: "task-a".into(),
                attempt_id: "attempt-a".into(),
                slot: 0,
                manifest_sha256: canonical_manifest_sha256(&[spec]),
            },
        )
        .unwrap_err();
        assert!(error.is_retained());
        assert!(project
            .0
            .join(OUTPUT_DIRECTORY_NAME)
            .join(STAGING_PARENT_NAME)
            .join("slot-00")
            .exists());
    }

    #[test]
    fn exact_committed_probe_accepts_only_the_exact_tree() {
        for mutation in ["none", "extra", "marker", "artifact", "link", "replacement"] {
            let project = TestDir::new();
            let bytes = b"exact";
            let spec = ArtifactSpec::new(
                0,
                "dir/x.txt".into(),
                bytes.len() as u64,
                format!("{:x}", Sha256::digest(bytes)),
            )
            .unwrap();
            let request = PublicationRequest {
                protocol_version: PROTOCOL_VERSION.into(),
                project_id: "project-a".into(),
                task_id: "task-a".into(),
                attempt_id: "attempt-a".into(),
                slot: 0,
                manifest_sha256: canonical_manifest_sha256(std::slice::from_ref(&spec)),
            };
            let root = GuardedProjectRoot::open(&project.0).unwrap();
            let mut session = PublicationSession::reserve(root, request.clone()).unwrap();
            session.start_artifact(&spec).unwrap();
            session.write_artifact(0, bytes).unwrap();
            session.finish_artifact(0).unwrap();
            session.commit_no_replace().unwrap();

            let final_root = project.0.join(OUTPUT_DIRECTORY_NAME).join("task-a");
            match mutation {
                "none" => {}
                "extra" => std::fs::write(final_root.join("extra.txt"), b"extra").unwrap(),
                "marker" => {
                    std::fs::write(final_root.join(INTERNAL_MARKER_NAME), b"different marker")
                        .unwrap()
                }
                "artifact" => std::fs::write(final_root.join("dir/x.txt"), b"other").unwrap(),
                "link" => {
                    std::fs::hard_link(final_root.join("dir/x.txt"), final_root.join("linked.txt"))
                        .unwrap();
                }
                "replacement" => {
                    std::fs::rename(&final_root, final_root.with_extension("old")).unwrap();
                    std::fs::create_dir(&final_root).unwrap();
                }
                _ => unreachable!(),
            }
            let before = directory_snapshot(&final_root);
            let root = GuardedProjectRoot::open(&project.0).unwrap();
            let outcome = root
                .probe_committed_exact(&request, std::slice::from_ref(&spec))
                .unwrap();
            if mutation == "none" {
                assert!(matches!(outcome, ProbeOutcome::AlreadyCommittedExact(_)));
            } else {
                assert_eq!(outcome, ProbeOutcome::Conflict, "{mutation}");
            }
            assert_eq!(directory_snapshot(&final_root), before, "{mutation}");
        }
    }

    #[test]
    fn exact_probe_revalidates_the_public_name_after_streaming() {
        let project = TestDir::new();
        let bytes = b"exact";
        let spec = ArtifactSpec::new(
            0,
            "x.txt".into(),
            bytes.len() as u64,
            format!("{:x}", Sha256::digest(bytes)),
        )
        .unwrap();
        let request = PublicationRequest {
            protocol_version: PROTOCOL_VERSION.into(),
            project_id: "project-a".into(),
            task_id: "task-a".into(),
            attempt_id: "attempt-a".into(),
            slot: 0,
            manifest_sha256: canonical_manifest_sha256(std::slice::from_ref(&spec)),
        };
        let root = GuardedProjectRoot::open(&project.0).unwrap();
        let mut session = PublicationSession::reserve(root, request.clone()).unwrap();
        session.start_artifact(&spec).unwrap();
        session.write_artifact(0, bytes).unwrap();
        session.finish_artifact(0).unwrap();
        session.commit_no_replace().unwrap();
        let final_root = project.0.join(OUTPUT_DIRECTORY_NAME).join("task-a");
        let root = GuardedProjectRoot::open(&project.0).unwrap();
        let outcome = root
            .probe_committed_exact_inner(&request, std::slice::from_ref(&spec), || {
                std::fs::rename(&final_root, final_root.with_extension("old")).unwrap();
                std::fs::create_dir(&final_root).unwrap();
            })
            .unwrap();
        assert_eq!(outcome, ProbeOutcome::Conflict);
        assert!(final_root.with_extension("old").join("x.txt").exists());
    }

    fn directory_snapshot(root: &Path) -> Vec<(PathBuf, Vec<u8>)> {
        fn visit(base: &Path, path: &Path, entries: &mut Vec<(PathBuf, Vec<u8>)>) {
            if let Ok(listed) = std::fs::read_dir(path) {
                for entry in listed {
                    let entry = entry.unwrap();
                    let entry_path = entry.path();
                    let relative = entry_path.strip_prefix(base).unwrap().to_path_buf();
                    if entry.file_type().unwrap().is_dir() {
                        entries.push((relative.clone(), Vec::new()));
                        visit(base, &entry_path, entries);
                    } else {
                        entries.push((relative, std::fs::read(&entry_path).unwrap()));
                    }
                }
            }
        }
        let mut entries = Vec::new();
        visit(root, root, &mut entries);
        entries.sort();
        entries
    }
}
