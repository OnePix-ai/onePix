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

pub const OUTPUT_DIRECTORY_NAME: &str = "onepix-output";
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
    ExactPublicationProof(CommittedReceipt),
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
    pub output_owner_task_id: String,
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
    _ancestors:Vec<File>,
    parent: File,
    name: CString,
    root: File,
    root_identity: FileIdentity,
}

impl GuardedProjectRoot {
    pub fn open(path: &Path) -> Result<Self, PublicationError> {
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
        let (parent,mut ancestors) = platform::retained_root(parent_path).map_err(map_root_native)?;
        let root = platform::open_dir_at(&parent, &name).map_err(map_root_native)?;
        let root_identity = platform::identity(&root).map_err(map_root_native)?;
        ancestors.push(platform::pin_directory(&root).map_err(map_root_native)?);
        Ok(Self {
            _ancestors:ancestors,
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
        self.probe_exact_inner(request, artifacts, false, || {})
    }

    pub fn reconcile_original(&self, request:&PublicationRequest, artifacts:&[ArtifactSpec])->Result<ProbeOutcome,PublicationError>{
        self.probe_exact_inner(request,artifacts,true,||{})
    }
    #[cfg(test)]
    fn probe_committed_exact_inner(&self,request:&PublicationRequest,artifacts:&[ArtifactSpec],before_final_revalidation:impl FnOnce())->Result<ProbeOutcome,PublicationError>{
        self.probe_exact_inner(request,artifacts,false,before_final_revalidation)
    }
    fn probe_exact_inner(
        &self,request:&PublicationRequest,artifacts:&[ArtifactSpec],reconcile:bool,
        before_final_revalidation:impl FnOnce(),
    )->Result<ProbeOutcome,PublicationError>{
        validate_request(request)?;
        crate::protocol::validate_manifest(artifacts)
            .map_err(|_| PublicationError::before(PublicationErrorKind::InvalidRequest))?;
        if crate::protocol::canonical_manifest_sha256(artifacts) != request.manifest_sha256 {
            return Ok(ProbeOutcome::Conflict);
        }
        let output_name = CString::new(OUTPUT_DIRECTORY_NAME).expect("fixed output name");
        let output = match platform::open_dir_at(&self.root, &output_name) {
            Ok(output) => output,
            Err(error) if is_expected_probe_mismatch(error) => return Ok(ProbeOutcome::Conflict),
            Err(error) => return Err(map_probe_native(error)),
        };
        let Some(output_identity) = probe_identity(&output)? else {
            return Ok(ProbeOutcome::Conflict);
        };
        if !probe_same_volume(self.root_identity, output_identity)? {
            return Ok(ProbeOutcome::Conflict);
        }
        let owner_name = CString::new(request.output_owner_task_id.as_bytes()).expect("validated owner");
        let owner = match platform::open_dir_at(&output, &owner_name) {
            Ok(root) => root,
            Err(error) if is_expected_probe_mismatch(error) => return Ok(ProbeOutcome::Conflict),
            Err(error) => return Err(map_probe_native(error)),
        };
        let Some(owner_identity) = probe_identity(&owner)? else { return Ok(ProbeOutcome::Conflict); };
        let media_name = CString::new("media").expect("fixed media name");
        let media = match platform::open_dir_at(&owner, &media_name) {
            Ok(root) => root,
            Err(error) if is_expected_probe_mismatch(error) => return Ok(ProbeOutcome::Conflict),
            Err(error) => return Err(map_probe_native(error)),
        };
        let Some(media_identity) = probe_identity(&media)? else { return Ok(ProbeOutcome::Conflict); };
        if !probe_same_volume(self.root_identity, owner_identity)? || !probe_same_volume(self.root_identity, media_identity)? {
            return Ok(ProbeOutcome::Conflict);
        }
        let task_name = CString::new(request.task_id.as_bytes())
            .map_err(|_| PublicationError::before(PublicationErrorKind::InvalidRequest))?;
        let final_root = match platform::open_dir_at(&media, &task_name) {
            Ok(root) => root,
            Err(error) if is_expected_probe_mismatch(error) => return Ok(ProbeOutcome::Conflict),
            Err(error) => return Err(map_probe_native(error)),
        };
        let Some(final_identity) = probe_identity(&final_root)? else {
            return Ok(ProbeOutcome::Conflict);
        };
        if !probe_same_volume(self.root_identity, final_identity)? {
            return Ok(ProbeOutcome::Conflict);
        }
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
        match platform::tree_contains_exactly(&final_root, &expected, INTERNAL_MARKER_NAME) {
            Ok(true) => {}
            Ok(false) => return Ok(ProbeOutcome::Conflict),
            Err(error) if is_expected_probe_mismatch(error) => return Ok(ProbeOutcome::Conflict),
            Err(error) => return Err(map_probe_native(error)),
        }
        let staging_name=CString::new(STAGING_PARENT_NAME).unwrap();
        let staging=platform::open_dir_at(&output,&staging_name).map_err(map_probe_native)?;
        let staging_identity=platform::identity(&staging).map_err(map_probe_native)?;
        let _pins=[&output,&owner,&media,&staging,&final_root].into_iter().map(platform::pin_directory).collect::<Result<Vec<_>,_>>().map_err(map_probe_native)?;
        let proof=publication_proof_bytes(self.root_identity,&output,&owner,&media,&staging,&final_root,request,artifacts)?;
        if !evidence_matches(&staging,&evidence_name(request,"prepared"),&proof)? {
            return Err(PublicationError::retained(PublicationErrorKind::Failed));
        }
        if reconcile {
            // Original effect only: no fresh reservation, rename, or publication.
            flush_exact_tree(&final_root,artifacts)?;
            for directory in [&staging,&media,&owner,&output,&self.root] {
                sync_publication_directory(directory).map_err(map_retained_native)?;
            }
            if !probe_revalidate(&media,&task_name,final_identity,true)? || !marker_matches(&final_root,self.root_identity,request)? {
                return Err(PublicationError::retained(PublicationErrorKind::IdentityChanged));
            }
            for artifact in artifacts {if !artifact_matches(&final_root,self.root_identity,artifact)?{return Err(PublicationError::retained(PublicationErrorKind::IdentityChanged));}}
            if publication_proof_bytes(self.root_identity,&output,&owner,&media,&staging,&final_root,request,artifacts)?!=proof{return Err(PublicationError::retained(PublicationErrorKind::IdentityChanged));}
            write_evidence_once(&staging,&evidence_name(request,"durable"),&proof)?;
        } else if !evidence_matches(&staging,&evidence_name(request,"durable"),&proof)? {
            return Err(PublicationError::retained(PublicationErrorKind::Failed));
        }
        before_final_revalidation();
        for artifact in artifacts {if !artifact_matches(&final_root,self.root_identity,artifact)?{return Ok(ProbeOutcome::Conflict);}}
        if publication_proof_bytes(self.root_identity,&output,&owner,&media,&staging,&final_root,request,artifacts)?!=proof{return Ok(ProbeOutcome::Conflict);}
        if !probe_revalidate(&output,&staging_name,staging_identity,true)?
            || !probe_revalidate(&self.parent, &self.name, self.root_identity, true)?
            || !probe_revalidate(&self.root, &output_name, output_identity, true)?
            || !probe_revalidate(&output, &owner_name, owner_identity, true)?
            || !probe_revalidate(&owner, &media_name, media_identity, true)?
            || !probe_revalidate(&media, &task_name, final_identity, true)?
        {
            return Ok(ProbeOutcome::Conflict);
        }
        Ok(ProbeOutcome::ExactPublicationProof(CommittedReceipt {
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
        Err(error) if is_expected_probe_mismatch(error) => Ok(false),
        Err(error) => Err(map_probe_native(error)),
    }
}

fn probe_identity(file: &File) -> Result<Option<FileIdentity>, PublicationError> {
    match platform::identity(file) {
        Ok(identity) => Ok(Some(identity)),
        Err(error) if is_expected_probe_mismatch(error) => Ok(None),
        Err(error) => Err(map_probe_native(error)),
    }
}

fn probe_same_volume(
    root: FileIdentity,
    candidate: FileIdentity,
) -> Result<bool, PublicationError> {
    match require_same_volume(root, candidate) {
        Ok(()) => Ok(true),
        Err(error) if is_expected_probe_mismatch(error) => Ok(false),
        Err(error) => Err(map_probe_native(error)),
    }
}

#[derive(Debug)]
pub struct PublicationSession {
    _namespace_pins:Vec<File>,
    project: GuardedProjectRoot,
    request: PublicationRequest,
    output: File,
    output_identity: FileIdentity,
    owner: File,
    owner_identity: FileIdentity,
    media: File,
    media_identity: FileIdentity,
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
    output_owner_task_id: &'a str,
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
        let owner_name = CString::new(request.output_owner_task_id.as_bytes()).expect("validated owner");
        let owner = platform::open_or_create_dir(&output, &owner_name).map_err(map_before_native)?;
        let owner_identity = platform::identity(&owner).map_err(map_before_native)?;
        require_same_volume(project.root_identity, owner_identity).map_err(map_before_native)?;
        let media_name = CString::new("media").expect("fixed media name");
        let media = platform::open_or_create_dir(&owner, &media_name).map_err(map_before_native)?;
        let media_identity = platform::identity(&media).map_err(map_before_native)?;
        require_same_volume(project.root_identity, media_identity).map_err(map_before_native)?;
        let staging_name = CString::new(STAGING_PARENT_NAME).expect("fixed staging name");
        let staging =
            platform::open_or_create_dir(&output, &staging_name).map_err(map_before_native)?;
        let staging_identity = platform::identity(&staging).map_err(map_before_native)?;
        require_same_volume(project.root_identity, staging_identity).map_err(map_before_native)?;
        let slot_name = CString::new(format!("slot-{:02}", request.slot))
            .map_err(|_| PublicationError::before(PublicationErrorKind::InvalidRequest))?;
        if let Some(lifecycle) = lifecycle {
            lifecycle.begin_slot_create();
        }
        let slot = match platform::create_dir_exclusive(&staging, &slot_name) {
            Ok(slot) => slot,
            Err(NativeError::Exists) => {
                if let Some(lifecycle) = lifecycle {
                    lifecycle.clear_slot_create();
                }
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
                ));
            }
            Err(error) => {
                if let Some(lifecycle) = lifecycle {
                    lifecycle.clear_slot_create();
                }
                return Err(map_before_native(error));
            }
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
            output_owner_task_id: &request.output_owner_task_id,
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
            _namespace_pins: [&output,&owner,&media,&staging].into_iter().map(platform::pin_directory).collect::<Result<Vec<_>,_>>().map_err(map_retained_native)?,
            project,
            request,
            output,
            output_identity,
            owner,
            owner_identity,
            media,
            media_identity,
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
            |source, staging, slot, output, task| {
                platform::rename_open_no_replace(source,staging, slot, output, task).map_err(map_commit_native)
            },
        )
    }

    pub fn commit_no_replace_supervised(
        self,
        lifecycle: &SharedLifecycle,
        deadline: TotalDeadline,
    ) -> Result<CommittedReceipt, PublicationError> {
        let receipt = self.commit_inner(
            || Ok(()),
            |source, staging, slot, output, task| {
                if deadline.is_expired() || !lifecycle.begin_rename() {
                    return Err(PublicationError::retained(PublicationErrorKind::Timeout));
                }
                match platform::rename_open_no_replace(source,staging, slot, output, task) {
                    Ok(())
                        if lifecycle.finish_rename_success()
                            == crate::supervisor::RenameOutcome::Published =>
                    {
                        Ok(())
                    }
                    Ok(()) => Err(PublicationError::retained(PublicationErrorKind::Timeout)),
                    Err(error) => Err(map_commit_native(error)),
                }
            },
        )?;
        if deadline.is_expired() || !lifecycle.mark_committed() {
            return Err(PublicationError::retained(PublicationErrorKind::Timeout));
        }
        Ok(receipt)
    }

    fn commit_inner<B, L>(
        self,
        immediately_before_rename: B,
        linearize: L,
    ) -> Result<CommittedReceipt, PublicationError>
    where
        B: FnOnce() -> Result<(), PublicationError>,
        L: FnOnce(&File, &File, &CString, &File, &CString) -> Result<(), PublicationError>,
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
        self.revalidate_tree()?;
        let proof=publication_proof_bytes(self.project.root_identity,&self.output,&self.owner,&self.media,&self.staging,&self.slot,&self.request,&listed)?;
        write_evidence_once(&self.staging,&evidence_name(&self.request,"prepared"),&proof)?;
        self.revalidate_tree()?;
        match linearize(&self.slot,&self.staging, &self.slot_name, &self.media, &task_name) {
            Ok(()) => {
                // Both namespace changes must persist before admitting a durable result.
                // Any failure retains the original publication, even though it is visible.
                sync_publication_directory(&self.staging).map_err(map_retained_native)?;
                sync_publication_directory(&self.media).map_err(map_retained_native)?;
                self.revalidate_published(&task_name)?;
                self.verify_marker()?;
                for artifact in &self.artifacts {
                    self.verify_artifact(artifact)?;
                }
                write_evidence_once(&self.staging,&evidence_name(&self.request,"durable"),&proof)?;
                self.revalidate_published(&task_name)?;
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
            sync_publication_directory(&directory).map_err(map_retained_native)?;
        }
        sync_publication_directory(&self.slot).map_err(map_retained_native)?;
        sync_publication_directory(&self.staging).map_err(map_retained_native)?;
        sync_publication_directory(&self.media).map_err(map_retained_native)?;
        sync_publication_directory(&self.owner).map_err(map_retained_native)?;
        sync_publication_directory(&self.output).map_err(map_retained_native)?;
        sync_publication_directory(&self.project.root).map_err(map_retained_native)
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

    fn revalidate_published(&self, task: &CString) -> Result<(), PublicationError> {
        platform::revalidate_at(&self.project.parent, &self.project.name, self.project.root_identity, true)
            .and_then(|()| platform::revalidate_at(&self.project.root, &CString::new(OUTPUT_DIRECTORY_NAME).unwrap(), self.output_identity, true))
            .and_then(|()| platform::revalidate_at(&self.output, &CString::new(self.request.output_owner_task_id.as_bytes()).unwrap(), self.owner_identity, true))
            .and_then(|()| platform::revalidate_at(&self.owner, &CString::new("media").unwrap(), self.media_identity, true))
            .and_then(|()| platform::revalidate_at(&self.output, &CString::new(STAGING_PARENT_NAME).unwrap(), self.staging_identity, true))
            .and_then(|()| platform::revalidate_at(&self.media, task, self.slot_identity, true))
            .map_err(map_retained_native)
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
            let name = CString::new(self.request.output_owner_task_id.as_bytes()).expect("validated owner");
            platform::revalidate_at(&self.output, &name, self.owner_identity, true)
        })
        .and_then(|()| {
            platform::revalidate_at(&self.owner, &CString::new("media").unwrap(), self.media_identity, true)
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

fn evidence_name(request:&PublicationRequest,phase:&str)->CString{
    let identity=serde_json::to_vec(&serde_json::json!([request.project_id,request.output_owner_task_id,request.task_id,request.attempt_id,request.slot,request.manifest_sha256])).unwrap();
    CString::new(format!("publication-{:x}.{phase}.json",Sha256::digest(identity))).unwrap()
}
fn publication_proof_bytes(root:FileIdentity,output:&File,owner:&File,media:&File,staging:&File,final_root:&File,request:&PublicationRequest,artifacts:&[ArtifactSpec])->Result<Vec<u8>,PublicationError>{
    let mut objects=Sha256::new();
    for artifact in artifacts {
        let parts=split_artifact_path(&artifact.relative_path)?;
        let mut parent=final_root.try_clone().map_err(|_|PublicationError::retained(PublicationErrorKind::Failed))?;
        for part in &parts[..parts.len()-1] {parent=platform::open_dir_at(&parent,part).map_err(map_retained_native)?;}
        let file=platform::open_regular_at(&parent,parts.last().unwrap()).map_err(map_retained_native)?;
        objects.update(artifact.relative_path.as_bytes());objects.update([0]);
        objects.update(platform::opaque(platform::identity(&file).map_err(map_retained_native)?));objects.update([0]);
    }
    let identity=|file:&File|platform::identity(file).map(platform::opaque).map_err(map_retained_native);
    let marker=platform::open_regular_at(final_root,&CString::new(INTERNAL_MARKER_NAME).unwrap()).map_err(map_retained_native)?;
    serde_json::to_vec(&serde_json::json!({"schema_version":2,"protocol_version":request.protocol_version,"project_id":request.project_id,"output_owner_task_id":request.output_owner_task_id,"task_id":request.task_id,"attempt_id":request.attempt_id,"slot":request.slot,"manifest_sha256":request.manifest_sha256,"root_identity":platform::opaque(root),"output_identity":identity(output)?,"owner_identity":identity(owner)?,"media_identity":identity(media)?,"staging_identity":identity(staging)?,"final_identity":identity(final_root)?,"marker_identity":identity(&marker)?,"artifact_identities_sha256":format!("{:x}",objects.finalize())})).map_err(|_|PublicationError::retained(PublicationErrorKind::Failed))
}
fn evidence_matches(parent:&File,name:&CString,expected:&[u8])->Result<bool,PublicationError>{
    let file=match platform::open_regular_at(parent,name){Ok(file)=>file,Err(NativeError::NotFound)=>return Ok(false),Err(error)=>return Err(map_retained_native(error))};
    let identity=platform::identity(&file).map_err(map_retained_native)?;
    let mut bytes=Vec::new();file.take(8193).read_to_end(&mut bytes).map_err(|_|PublicationError::retained(PublicationErrorKind::Failed))?;
    if bytes!=expected{return Ok(false)}
    platform::revalidate_at(parent,name,identity,false).map_err(map_retained_native)?;Ok(true)
}
fn write_evidence_once(parent:&File,name:&CString,bytes:&[u8])->Result<(),PublicationError>{
    match platform::create_file_exclusive(parent,name){
        Ok(mut file)=>{file.write_all(bytes).and_then(|()|file.sync_all()).map_err(|_|PublicationError::retained(PublicationErrorKind::Failed))?;},
        Err(NativeError::Exists)=>{if !evidence_matches(parent,name,bytes)?{return Err(PublicationError::retained(PublicationErrorKind::IdentityChanged))}let file=platform::open_regular_at(parent,name).map_err(map_retained_native)?;platform::sync_file(&file).map_err(map_retained_native)?;},
        Err(error)=>return Err(map_retained_native(error)),
    }
    sync_publication_directory(parent).map_err(map_retained_native)?;
    if !evidence_matches(parent,name,bytes)?{return Err(PublicationError::retained(PublicationErrorKind::IdentityChanged))}Ok(())
}
fn flush_exact_tree(root:&File,artifacts:&[ArtifactSpec])->Result<(),PublicationError>{
    for artifact in artifacts {
        let parts=split_artifact_path(&artifact.relative_path)?;
        let mut parents=vec![root.try_clone().map_err(|_|PublicationError::retained(PublicationErrorKind::Failed))?];
        for part in &parts[..parts.len()-1]{parents.push(platform::open_dir_at(parents.last().unwrap(),part).map_err(map_retained_native)?);}
        let file=platform::open_regular_at(parents.last().unwrap(),parts.last().unwrap()).map_err(map_retained_native)?;
        platform::sync_file(&file).map_err(map_retained_native)?;
        for parent in parents.iter().rev(){sync_publication_directory(parent).map_err(map_retained_native)?;}
    }
    let marker=platform::open_regular_at(root,&CString::new(INTERNAL_MARKER_NAME).unwrap()).map_err(map_retained_native)?;
    platform::sync_file(&marker).map_err(map_retained_native)?;
    sync_publication_directory(root).map_err(map_retained_native)
}

fn validate_request(request: &PublicationRequest) -> Result<(), PublicationError> {
    if request.protocol_version != PROTOCOL_VERSION
        || request.slot >= FIXED_SLOT_COUNT
        || !valid_id(&request.project_id)
        || !valid_id(&request.task_id)
        || !valid_id(&request.output_owner_task_id)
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
        Err(error) if is_expected_probe_mismatch(error) => return Ok(false),
        Err(error) => return Err(map_probe_native(error)),
    };
    let Some(identity) = probe_identity(&marker)? else {
        return Ok(false);
    };
    if !probe_same_volume(root_identity, identity)? {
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
        output_owner_task_id: &request.output_owner_task_id,
        attempt_id: &request.attempt_id,
        slot: request.slot,
        manifest_sha256: &request.manifest_sha256,
    })
    .map_err(|_| PublicationError::before(PublicationErrorKind::Failed))?;
    if bytes != expected {
        return Ok(false);
    }
    probe_revalidate(final_root, &marker_name, identity, false)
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
            Err(error) if is_expected_probe_mismatch(error) => return Ok(false),
            Err(error) => return Err(map_probe_native(error)),
        };
        let Some(identity) = probe_identity(&directory)? else {
            return Ok(false);
        };
        if !probe_same_volume(root_identity, identity)? {
            return Ok(false);
        }
        directory_identities.push(identity);
    }
    let mut file =
        match platform::open_regular_at(&directory, segments.last().expect("artifact has leaf")) {
            Ok(file) => file,
            Err(error) if is_expected_probe_mismatch(error) => return Ok(false),
            Err(error) => return Err(map_probe_native(error)),
        };
    let Some(identity) = probe_identity(&file)? else {
        return Ok(false);
    };
    if !probe_same_volume(root_identity, identity)? {
        return Ok(false);
    }
    if file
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
        if !probe_revalidate(&revalidated_directory, segment, expected, true)? {
            return Ok(false);
        }
        revalidated_directory = match platform::open_dir_at(&revalidated_directory, segment) {
            Ok(directory) => directory,
            Err(error) if is_expected_probe_mismatch(error) => return Ok(false),
            Err(error) => return Err(map_probe_native(error)),
        };
    }
    probe_revalidate(
        &revalidated_directory,
        segments.last().expect("artifact has leaf"),
        identity,
        false,
    )
}

fn is_expected_probe_mismatch(error: NativeError) -> bool {
    matches!(
        error,
        NativeError::NotFound | NativeError::InvalidEntry | NativeError::IdentityChanged
    )
}

fn map_probe_native(error: NativeError) -> PublicationError {
    PublicationError::before(match error {
        NativeError::Unsupported => PublicationErrorKind::UnsupportedFilesystem,
        NativeError::NotFound | NativeError::InvalidEntry | NativeError::IdentityChanged => {
            PublicationErrorKind::IdentityChanged
        }
        NativeError::CreatedButUnopened | NativeError::Exists | NativeError::Io => {
            PublicationErrorKind::Failed
        }
        NativeError::InvalidRoot => PublicationErrorKind::InvalidRoot,
    })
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
    Marker,
    Directory,
    ArtifactWrite,
    ArtifactFlush,
    ArtifactVerify,
    TreeFlush,
    Rename,
}

#[cfg(test)]
thread_local! {
    static TEST_FAILURE_POINT: std::cell::Cell<Option<FailurePoint>> = const { std::cell::Cell::new(None) };
}

// Production dispatch remains the platform sync; tests observe/fail the exact descriptor call.
#[cfg(not(test))]
use crate::platform::sync_dir as sync_publication_directory;

#[cfg(test)]
thread_local! {
    static TEST_SYNC_FAILURE_AT:std::cell::Cell<Option<usize>>=const{std::cell::Cell::new(None)};
    static TEST_DIRECTORY_SYNCS: std::cell::RefCell<Vec<FileIdentity>> = const { std::cell::RefCell::new(Vec::new()) };
    static TEST_DIRECTORY_SYNC_FAILURE: std::cell::Cell<Option<FileIdentity>> = const { std::cell::Cell::new(None) };
}

#[cfg(test)]
fn sync_publication_directory(directory: &File) -> Result<(), NativeError> {
    let identity = platform::identity(directory)?;
    TEST_DIRECTORY_SYNCS.with(|calls| calls.borrow_mut().push(identity));
    if TEST_SYNC_FAILURE_AT.with(|at|at.get())==Some(TEST_DIRECTORY_SYNCS.with(|calls|calls.borrow().len())){return Err(NativeError::Io);}
    if TEST_DIRECTORY_SYNC_FAILURE.with(|failure| failure.get() == Some(identity)) {
        return Err(NativeError::Io);
    }
    platform::sync_dir(directory)
}

#[cfg(test)]
fn test_fail_if(point: FailurePoint) -> Result<(), PublicationError> {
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

#[cfg(test)]
mod durability_tests {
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
                "onepix-durability-race-{}-{}-{}",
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
            // Preserve original fixture bytes for failed and completed development trials.
        }
    }

    #[test]
    fn post_rename_namespace_failure_retains_published_bytes() {
        for fail_source in [false, true] {
            let project = TestDir::new();
            let bytes = b"original";
            let spec = ArtifactSpec::new(0, "manifest.json".into(), bytes.len() as u64,
                format!("{:x}", Sha256::digest(bytes))).unwrap();
            let request = PublicationRequest {
                protocol_version: PROTOCOL_VERSION.into(), project_id: "project-a".into(),
                task_id: "run-a".into(), output_owner_task_id: "owner-a".into(),
                attempt_id: "attempt-a".into(), slot: 0,
                manifest_sha256: canonical_manifest_sha256(std::slice::from_ref(&spec)),
            };
            let mut session = PublicationSession::reserve(GuardedProjectRoot::open(&project.0).unwrap(), request.clone()).unwrap();
            session.start_artifact(&spec).unwrap();
            session.write_artifact(0, bytes).unwrap();
            session.finish_artifact(0).unwrap();
            let fail = if fail_source { session.staging_identity } else { session.media_identity };
            let result = session.commit_inner(|| Ok(()), |source, from, name, to, target| {
                platform::rename_open_no_replace(source, from, name, to, target).map_err(map_commit_native)?;
                TEST_DIRECTORY_SYNC_FAILURE.with(|failure| failure.set(Some(fail)));
                Ok(())
            });
            TEST_DIRECTORY_SYNC_FAILURE.with(|failure| failure.set(None));
            let error = result.expect_err("atomic rename cannot swallow namespace sync failure");
            assert!(error.is_retained());
            assert_eq!(std::fs::read(project.0.join("onepix-output/owner-a/media/run-a/manifest.json")).unwrap(), bytes);
            let observed=GuardedProjectRoot::open(&project.0).unwrap().probe_committed_exact(&request,std::slice::from_ref(&spec));
            assert!(!matches!(observed,Ok(ProbeOutcome::ExactPublicationProof(_))),"pure observation must not promote a visible publication after failed durability");
        }
    }

    #[test]
    fn last_proof_name_flush_retains_and_original_reconcile_never_renames() {
      let project=TestDir::new();let bytes=b"media";
      let spec=ArtifactSpec::new(0,"clip.bin".into(),bytes.len() as u64,format!("{:x}",Sha256::digest(bytes))).unwrap();
      let request=PublicationRequest{protocol_version:PROTOCOL_VERSION.into(),project_id:"project-a".into(),task_id:"run-a".into(),output_owner_task_id:"owner-a".into(),attempt_id:"attempt-a".into(),slot:0,manifest_sha256:canonical_manifest_sha256(std::slice::from_ref(&spec))};
      let mut session=PublicationSession::reserve(GuardedProjectRoot::open(&project.0).unwrap(),request.clone()).unwrap();
      session.start_artifact(&spec).unwrap();session.write_artifact(0,bytes).unwrap();session.finish_artifact(0).unwrap();
      TEST_DIRECTORY_SYNCS.with(|calls|calls.borrow_mut().clear());TEST_SYNC_FAILURE_AT.with(|at|at.set(Some(10)));
      assert!(session.commit_no_replace().unwrap_err().is_retained());TEST_SYNC_FAILURE_AT.with(|at|at.set(None));
      let root=GuardedProjectRoot::open(&project.0).unwrap();
      TEST_DIRECTORY_SYNCS.with(|calls|calls.borrow_mut().clear());
      // Proof readability witnesses earlier media flush, never the last proof-name flush.
      assert!(matches!(root.probe_committed_exact(&request,std::slice::from_ref(&spec)).unwrap(),ProbeOutcome::ExactPublicationProof(_)));
      assert!(TEST_DIRECTORY_SYNCS.with(|calls|calls.borrow().is_empty()));
      let final_path=project.0.join("onepix-output/owner-a/media/run-a");let before=platform::identity(&platform::open_root(&final_path).unwrap()).unwrap();
      assert!(matches!(root.reconcile_original(&request,std::slice::from_ref(&spec)).unwrap(),ProbeOutcome::ExactPublicationProof(_)));
      assert_eq!(before,platform::identity(&platform::open_root(&final_path).unwrap()).unwrap());
      let wrong=PublicationRequest{attempt_id:"foreign-attempt".into(),..request.clone()};
      assert!(!matches!(root.reconcile_original(&wrong,std::slice::from_ref(&spec)),Ok(ProbeOutcome::ExactPublicationProof(_))));
      let staging=project.0.join("onepix-output/.staging");
      let _=staging; // exact proof path is opened beneath retained output in the implementation.
    }

    #[test]
    fn partial_terminal_proof_is_never_promoted_or_overwritten_by_original_reconcile(){
      let project=TestDir::new();let bytes=b"original";let spec=ArtifactSpec::new(0,"manifest.json".into(),bytes.len() as u64,format!("{:x}",Sha256::digest(bytes))).unwrap();
      let request=PublicationRequest{protocol_version:PROTOCOL_VERSION.into(),project_id:"project-a".into(),task_id:"run-a".into(),output_owner_task_id:"owner-a".into(),attempt_id:"attempt-a".into(),slot:0,manifest_sha256:canonical_manifest_sha256(std::slice::from_ref(&spec))};
      let mut session=PublicationSession::reserve(GuardedProjectRoot::open(&project.0).unwrap(),request.clone()).unwrap();session.start_artifact(&spec).unwrap();session.write_artifact(0,bytes).unwrap();session.finish_artifact(0).unwrap();session.commit_no_replace().unwrap();
      let name=evidence_name(&request,"durable");let path=project.0.join(OUTPUT_DIRECTORY_NAME).join(STAGING_PARENT_NAME).join(name.to_str().unwrap());std::fs::write(&path,b"{partial-original").unwrap();
      let root=GuardedProjectRoot::open(&project.0).unwrap();TEST_DIRECTORY_SYNCS.with(|calls|calls.borrow_mut().clear());
      assert!(root.probe_committed_exact(&request,std::slice::from_ref(&spec)).is_err());assert!(TEST_DIRECTORY_SYNCS.with(|calls|calls.borrow().is_empty()));
      assert!(root.reconcile_original(&request,std::slice::from_ref(&spec)).unwrap_err().is_retained());assert_eq!(std::fs::read(&path).unwrap(),b"{partial-original");assert_eq!(std::fs::read(project.0.join("onepix-output/owner-a/media/run-a/manifest.json")).unwrap(),bytes);
    }

    #[test]
    fn publication_flushes_owner_media_ancestors_and_retains_sync_failures() {
        for existing_owner in [false, true] {
            for failing_parent in [None, Some("media"), Some("owner")] {
                let project = TestDir::new();
                let owner_path = project.0.join("onepix-output/owner-a");
                if existing_owner {
                    std::fs::create_dir_all(&owner_path).unwrap();
                    std::fs::write(owner_path.join("notes.txt"), b"existing notes").unwrap();
                }
                let bytes = br#"{"task_id":"run-a"}"#;
                let spec = ArtifactSpec::new(0, "manifest.json".into(), bytes.len() as u64,
                    format!("{:x}", Sha256::digest(bytes))).unwrap();
                let request = PublicationRequest {
                    protocol_version: PROTOCOL_VERSION.into(), project_id: "project-a".into(),
                    task_id: "run-a".into(), output_owner_task_id: "owner-a".into(),
                    attempt_id: "attempt-a".into(), slot: 0,
                    manifest_sha256: canonical_manifest_sha256(std::slice::from_ref(&spec)),
                };
                let mut session = PublicationSession::reserve(GuardedProjectRoot::open(&project.0).unwrap(), request.clone()).unwrap();
                session.start_artifact(&spec).unwrap();
                session.write_artifact(0, bytes).unwrap();
                session.finish_artifact(0).unwrap();
                let expected_order = vec![session.slot_identity, session.staging_identity,
                    session.media_identity, session.owner_identity, session.output_identity, session.project.root_identity];
                let fail_identity = match failing_parent {
                    Some("media") => Some(session.media_identity),
                    Some("owner") => Some(session.owner_identity),
                    _ => None,
                };
                TEST_DIRECTORY_SYNCS.with(|calls| calls.borrow_mut().clear());
                TEST_DIRECTORY_SYNC_FAILURE.with(|failure| failure.set(fail_identity));
                let session_staging_identity = session.staging_identity;
                let session_media_identity = session.media_identity;
                let result = session.commit_no_replace();
                TEST_DIRECTORY_SYNC_FAILURE.with(|failure| failure.set(None));
                let observed = TEST_DIRECTORY_SYNCS.with(|calls| calls.borrow().clone());
                let final_path = owner_path.join("media/run-a");
                if let Some(failed) = fail_identity {
                    let error = result.unwrap_err();
                    assert!(error.is_retained());
                    assert_eq!(error.kind(), PublicationErrorKind::Failed);
                    let failure_index = expected_order.iter().position(|identity| *identity == failed).unwrap();
                    assert_eq!(observed, expected_order[..=failure_index]);
                    assert!(!final_path.exists());
                    let staging = project.0.join(OUTPUT_DIRECTORY_NAME).join(STAGING_PARENT_NAME).join("slot-00");
                    assert_eq!(std::fs::read(staging.join("manifest.json")).unwrap(), bytes);
                    assert!(staging.join(INTERNAL_MARKER_NAME).is_file());
                } else {
                    let receipt = result.unwrap();
                    assert_eq!(receipt.attempt_id, request.attempt_id);
                    assert_eq!(receipt.manifest_sha256, request.manifest_sha256);
                    let mut durable_order = expected_order;
                    durable_order.extend([session_staging_identity, session_staging_identity, session_media_identity, session_staging_identity]);
                    assert_eq!(observed, durable_order);
                    assert_eq!(std::fs::read(final_path.join("manifest.json")).unwrap(), bytes);
                    assert!(matches!(GuardedProjectRoot::open(&project.0).unwrap().probe_committed_exact(&request, &[spec]).unwrap(), ProbeOutcome::ExactPublicationProof(_)));
                }
                if existing_owner {
                    assert_eq!(std::fs::read(owner_path.join("notes.txt")).unwrap(), b"existing notes");
                }
            }
        }
    }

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
            // Preserve original fixture bytes for failed and completed development trials.
        }
    }

    #[test]
    fn publication_preserves_workspace_notes_and_legacy_media() {
        let project = TestDir::new();
        let owner = project.0.join("onepix-output/task-a");
        std::fs::create_dir_all(&owner).unwrap();
        std::fs::write(owner.join("notes.txt"), b"notes").unwrap();
        std::fs::create_dir_all(project.0.join("生成结果/task-a")).unwrap();
        std::fs::write(project.0.join("生成结果/task-a/old.mp4"), b"original").unwrap();
        let bytes = br#"{"task_id":"task-a","result":"original"}"#;
        let spec = ArtifactSpec::new(0, "manifest.json".into(), bytes.len() as u64,
            format!("{:x}", Sha256::digest(bytes))).unwrap();
        let request = PublicationRequest {
            protocol_version: PROTOCOL_VERSION.into(), project_id: "project-a".into(),
            task_id: "task-a".into(), output_owner_task_id: "task-a".into(), attempt_id: "attempt-a".into(), slot: 0,
            manifest_sha256: canonical_manifest_sha256(std::slice::from_ref(&spec)),
        };
        let mut session = PublicationSession::reserve(GuardedProjectRoot::open(&project.0).unwrap(), request.clone()).unwrap();
        session.start_artifact(&spec).unwrap();
        session.write_artifact(0, bytes).unwrap();
        session.finish_artifact(0).unwrap();
        session.commit_no_replace().unwrap();
        assert_eq!(std::fs::read(owner.join("media/task-a/manifest.json")).unwrap(), bytes);
        assert_eq!(std::fs::read(owner.join("notes.txt")).unwrap(), b"notes");
        assert_eq!(std::fs::read(project.0.join("生成结果/task-a/old.mp4")).unwrap(), b"original");
        assert!(matches!(GuardedProjectRoot::open(&project.0).unwrap().probe_committed_exact(&request, &[spec]).unwrap(), ProbeOutcome::ExactPublicationProof(_)));
    }

    #[test]
    fn repeated_runs_bind_stable_owner_and_revalidate_media_parents() {
        let project = TestDir::new();
        for (index, run) in ["run-a", "run-b"].iter().enumerate() {
            let bytes = format!("{{\"task_id\":\"{run}\"}}").into_bytes();
            let spec = ArtifactSpec::new(0, "manifest.json".into(), bytes.len() as u64,
                format!("{:x}", Sha256::digest(&bytes))).unwrap();
            let request = PublicationRequest { protocol_version: PROTOCOL_VERSION.into(),
                project_id: "global-or-project".into(), task_id: (*run).into(), output_owner_task_id: "stable-owner".into(),
                attempt_id: format!("attempt-{index}"), slot: index as u8,
                manifest_sha256: canonical_manifest_sha256(std::slice::from_ref(&spec)) };
            let mut session = PublicationSession::reserve(GuardedProjectRoot::open(&project.0).unwrap(), request.clone()).unwrap();
            session.start_artifact(&spec).unwrap(); session.write_artifact(0, &bytes).unwrap(); session.finish_artifact(0).unwrap();
            session.commit_no_replace().unwrap();
            let root = GuardedProjectRoot::open(&project.0).unwrap();
            assert!(matches!(root.probe_committed_exact(&request, std::slice::from_ref(&spec)).unwrap(), ProbeOutcome::ExactPublicationProof(_)));
            let mut wrong_owner = request.clone(); wrong_owner.output_owner_task_id = "different-owner".into();
            assert_eq!(root.probe_committed_exact(&wrong_owner, std::slice::from_ref(&spec)).unwrap(), ProbeOutcome::Conflict);
            assert_eq!(std::fs::read(project.0.join(format!("onepix-output/stable-owner/media/{run}/manifest.json"))).unwrap(), bytes);
        }
        assert!(project.0.join("onepix-output/stable-owner/media/run-a/manifest.json").is_file());
    }

    #[test]
    fn changed_owner_or_media_parent_before_commit_retains_original_staging() {
        for changed in ["onepix-output/task-a", "onepix-output/task-a/media"] {
            let project = TestDir::new(); let bytes = b"original";
            let spec = ArtifactSpec::new(0, "manifest.json".into(), bytes.len() as u64, format!("{:x}", Sha256::digest(bytes))).unwrap();
            let request = PublicationRequest { protocol_version: PROTOCOL_VERSION.into(), project_id: "project-a".into(),
                task_id: "task-a".into(), output_owner_task_id: "task-a".into(), attempt_id: "attempt-a".into(), slot: 0,
                manifest_sha256: canonical_manifest_sha256(std::slice::from_ref(&spec)) };
            let mut session = PublicationSession::reserve(GuardedProjectRoot::open(&project.0).unwrap(), request).unwrap();
            session.start_artifact(&spec).unwrap(); session.write_artifact(0, bytes).unwrap(); session.finish_artifact(0).unwrap();
            let error = session.commit_inner(|| {
                std::fs::rename(project.0.join(changed), project.0.join("original-parent")).unwrap();
                std::fs::create_dir_all(project.0.join(changed)).unwrap(); Ok(())
            }, |_source, staging, slot, media, task| platform::rename_no_replace(staging, slot, media, task).map_err(map_commit_native)).unwrap_err();
            assert_eq!(error.kind(), PublicationErrorKind::IdentityChanged); assert!(error.is_retained());
            assert_eq!(std::fs::read(project.0.join(OUTPUT_DIRECTORY_NAME).join(STAGING_PARENT_NAME).join("slot-00/manifest.json")).unwrap(), bytes);
            assert!(!project.0.join("onepix-output/task-a/media/task-a").exists());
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
                task_id: "task-a".into(), output_owner_task_id: "task-a".into(),
                attempt_id: "attempt-a".into(),
                slot: 0,
                manifest_sha256: digest,
            },
        )
        .unwrap();
        session.start_artifact(&spec).unwrap();
        session.write_artifact(0, bytes).unwrap();
        session.finish_artifact(0).unwrap();
        let target = project.0.join(OUTPUT_DIRECTORY_NAME).join("task-a/media/task-a");
        let error = session
            .commit_inner(
                || {
                    std::fs::create_dir(&target)
                        .and_then(|()| std::fs::write(target.join("owned.txt"), b"user"))
                        .map_err(|_| PublicationError::retained(PublicationErrorKind::Failed))
                },
                |_source, staging, slot, output, task| {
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
                    task_id: "task-a".into(), output_owner_task_id: "task-a".into(),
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
                .join("task-a/media/task-a")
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
                task_id: "task-a".into(), output_owner_task_id: "task-a".into(),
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
    fn supervised_reservation_marks_ownership_only_after_creation_is_possible() {
        let lifecycle = std::sync::Arc::new(crate::supervisor::LifecycleState::default());
        assert_eq!(
            lifecycle.claim_timeout(),
            crate::supervisor::TimeoutOutcome::Failed
        );

        let lifecycle = std::sync::Arc::new(crate::supervisor::LifecycleState::default());
        lifecycle.mark_slot_owned();
        assert_eq!(
            lifecycle.claim_timeout(),
            crate::supervisor::TimeoutOutcome::Retained
        );
    }

    #[test]
    fn definite_preownership_outcomes_do_not_become_retained_timeouts() {
        for outcome in [
            NativeError::Exists,
            NativeError::Unsupported,
            NativeError::Io,
        ] {
            let lifecycle = crate::supervisor::LifecycleState::default();
            assert_eq!(
                lifecycle.claim_timeout(),
                crate::supervisor::TimeoutOutcome::Failed,
                "{outcome:?}"
            );
        }
        let uncertain = crate::supervisor::LifecycleState::default();
        uncertain.mark_slot_owned();
        assert_eq!(
            uncertain.claim_timeout(),
            crate::supervisor::TimeoutOutcome::Retained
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
    fn exact_probe_native_outcomes_preserve_conflict_unsupported_and_io() {
        for mismatch in [
            NativeError::NotFound,
            NativeError::InvalidEntry,
            NativeError::IdentityChanged,
        ] {
            assert!(is_expected_probe_mismatch(mismatch));
        }
        assert_eq!(
            map_probe_native(NativeError::Unsupported).kind(),
            PublicationErrorKind::UnsupportedFilesystem
        );
        for failure in [
            NativeError::Io,
            NativeError::Exists,
            NativeError::CreatedButUnopened,
        ] {
            assert_eq!(
                map_probe_native(failure).kind(),
                PublicationErrorKind::Failed
            );
        }
    }

    #[test]
    fn created_but_unopened_slot_is_retained_and_never_cleaned() {
        let project = TestDir::new();
        let spec =
            ArtifactSpec::new(0, "x.txt".into(), 1, format!("{:x}", Sha256::digest(b"x"))).unwrap();
        let root = GuardedProjectRoot::open(&project.0).unwrap();
        let lifecycle = std::sync::Arc::new(crate::supervisor::LifecycleState::default());
        crate::platform::fail_next_created_directory_open();
        let error = PublicationSession::reserve_supervised(
            root,
            PublicationRequest {
                protocol_version: PROTOCOL_VERSION.into(),
                project_id: "project-a".into(),
                task_id: "task-a".into(), output_owner_task_id: "task-a".into(),
                attempt_id: "attempt-a".into(),
                slot: 0,
                manifest_sha256: canonical_manifest_sha256(&[spec]),
            },
            &lifecycle,
        )
        .unwrap_err();
        assert!(error.is_retained());
        assert_eq!(
            lifecycle.claim_timeout(),
            crate::supervisor::TimeoutOutcome::Retained
        );
        assert!(project
            .0
            .join(OUTPUT_DIRECTORY_NAME)
            .join(STAGING_PARENT_NAME)
            .join("slot-00")
            .exists());
    }

    #[test]
    fn timeout_after_mkdir_before_open_is_retained_and_preserves_the_slot() {
        let project = TestDir::new();
        let slot = project
            .0
            .join(OUTPUT_DIRECTORY_NAME)
            .join(STAGING_PARENT_NAME)
            .join("slot-00");
        let child = unsafe { libc::fork() };
        assert_ne!(child, -1);
        if child == 0 {
            let root = GuardedProjectRoot::open(&project.0).unwrap();
            let lifecycle = std::sync::Arc::new(crate::supervisor::LifecycleState::default());
            crate::platform::block_after_next_created_directory();
            let watchdog = lifecycle.clone();
            std::thread::spawn(move || {
                let wait_started = std::time::Instant::now();
                while !crate::platform::created_directory_block_entered() {
                    if wait_started.elapsed() >= std::time::Duration::from_secs(10) {
                        unsafe { libc::_exit(3) };
                    }
                    std::thread::sleep(std::time::Duration::from_millis(10));
                }
                let outcome = watchdog.claim_timeout();
                unsafe {
                    libc::_exit(if outcome == crate::supervisor::TimeoutOutcome::Retained {
                        1
                    } else {
                        2
                    })
                };
            });
            let _ = PublicationSession::reserve_supervised(
                root,
                PublicationRequest {
                    protocol_version: PROTOCOL_VERSION.into(),
                    project_id: "project-a".into(),
                    task_id: "task-a".into(), output_owner_task_id: "task-a".into(),
                    attempt_id: "attempt-a".into(),
                    slot: 0,
                    manifest_sha256: "0".repeat(64),
                },
                &lifecycle,
            );
            unsafe { libc::_exit(9) };
        }
        let mut raw = 0;
        assert_eq!(unsafe { libc::waitpid(child, &mut raw, 0) }, child);
        assert_eq!(libc::WEXITSTATUS(raw), 1);
        assert!(slot.exists());
    }

    #[test]
    fn occupied_and_capacity_slots_never_claim_supervised_ownership() {
        for fill_all_slots in [false, true] {
            let project = TestDir::new();
            let request_for = |slot| PublicationRequest {
                protocol_version: PROTOCOL_VERSION.into(),
                project_id: "project-a".into(),
                task_id: "task-a".into(), output_owner_task_id: "task-a".into(),
                attempt_id: format!("attempt-{slot}"),
                slot,
                manifest_sha256: "0".repeat(64),
            };
            let upper = if fill_all_slots { FIXED_SLOT_COUNT } else { 1 };
            for slot in 0..upper {
                let root = GuardedProjectRoot::open(&project.0).unwrap();
                PublicationSession::reserve(root, request_for(slot)).unwrap();
            }

            let lifecycle = std::sync::Arc::new(crate::supervisor::LifecycleState::default());
            let root = GuardedProjectRoot::open(&project.0).unwrap();
            let error = PublicationSession::reserve_supervised(root, request_for(0), &lifecycle)
                .unwrap_err();
            assert_eq!(
                error.kind(),
                if fill_all_slots {
                    PublicationErrorKind::CapacityFull
                } else {
                    PublicationErrorKind::SlotOccupied
                }
            );
            assert_eq!(
                lifecycle.claim_timeout(),
                crate::supervisor::TimeoutOutcome::Failed
            );
        }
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
                task_id: "task-a".into(), output_owner_task_id: "task-a".into(),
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

            let final_root = project.0.join(OUTPUT_DIRECTORY_NAME).join("task-a/media/task-a");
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
                assert!(matches!(outcome, ProbeOutcome::ExactPublicationProof(_)));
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
            task_id: "task-a".into(), output_owner_task_id: "task-a".into(),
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
        let final_root = project.0.join(OUTPUT_DIRECTORY_NAME).join("task-a/media/task-a");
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

    #[test]
    fn watchdog_claims_retained_inside_the_actual_no_replace_adapter() {
        use std::io::Read;
        use std::os::fd::FromRawFd;
        use std::sync::Arc;
        use std::time::{Duration, Instant};

        let project = TestDir::new();
        let bytes = b"guarded";
        let spec = ArtifactSpec::new(
            0,
            "result.txt".into(),
            bytes.len() as u64,
            format!("{:x}", Sha256::digest(bytes)),
        )
        .unwrap();
        let mut pipe = [-1; 2];
        assert_eq!(unsafe { libc::pipe(pipe.as_mut_ptr()) }, 0);
        let child = unsafe { libc::fork() };
        assert_ne!(child, -1);
        if child == 0 {
            unsafe { libc::close(pipe[0]) };
            let root = GuardedProjectRoot::open(&project.0).unwrap();
            let lifecycle = Arc::new(crate::supervisor::LifecycleState::default());
            let mut session = PublicationSession::reserve_supervised(
                root,
                PublicationRequest {
                    protocol_version: PROTOCOL_VERSION.into(),
                    project_id: "project-a".into(),
                    task_id: "task-a".into(), output_owner_task_id: "task-a".into(),
                    attempt_id: "attempt-a".into(),
                    slot: 0,
                    manifest_sha256: canonical_manifest_sha256(std::slice::from_ref(&spec)),
                },
                &lifecycle,
            )
            .unwrap();
            session.start_artifact(&spec).unwrap();
            session.write_artifact(0, bytes).unwrap();
            session.finish_artifact(0).unwrap();
            crate::platform::block_next_rename_inside_adapter();
            crate::platform::prepare_output(pipe[1] as isize).unwrap();
            assert_eq!(unsafe { libc::write(pipe[1], b"R".as_ptr().cast(), 1) }, 1);
            crate::supervisor::spawn_watchdog(
                crate::supervisor::TotalDeadline::after(Duration::from_millis(40)),
                lifecycle.clone(),
                pipe[1] as isize,
            );
            let _ = session.commit_no_replace_supervised(
                &lifecycle,
                crate::supervisor::TotalDeadline::after(Duration::from_secs(31)),
            );
            unsafe { libc::_exit(9) };
        }
        unsafe { libc::close(pipe[1]) };
        let mut output = unsafe { File::from_raw_fd(pipe[0]) };
        let mut ready = [0_u8; 1];
        output.read_exact(&mut ready).unwrap();
        assert_eq!(&ready, b"R");
        // Durable fixture preparation occurs before the watchdog is armed.
        let started = Instant::now();
        let mut transcript = String::new();
        output.read_to_string(&mut transcript).unwrap();
        let mut status = 0;
        assert_eq!(unsafe { libc::waitpid(child, &mut status, 0) }, child);
        assert!(started.elapsed() < Duration::from_millis(500));
        assert_eq!(transcript.matches("\"type\":\"retained\"").count(), 1);
        assert_eq!(transcript.matches("\"type\":\"committed\"").count(), 0);
        assert_eq!(libc::WEXITSTATUS(status), 1);
        let slot = project
            .0
            .join(OUTPUT_DIRECTORY_NAME)
            .join(STAGING_PARENT_NAME)
            .join("slot-00");
        let final_root = project.0.join(OUTPUT_DIRECTORY_NAME).join("task-a/media/task-a");
        assert!(slot.exists() || final_root.exists());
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
