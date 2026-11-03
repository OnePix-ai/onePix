//! Bounded JSON-record mutations performed by the process holding the OS lock.
//! Filenames are fixed store records; no renderer path or JSON document format is introduced.
use crate::lease::{lock_record_file, LeaseError};
use crate::platform::{self, FileIdentity, NativeError};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::ffi::CString;
use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

pub const MAX_FRAME: usize = 2 * 1024 * 1024;
const MAX_BYTES: usize = 1024 * 1024;
static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

#[derive(Deserialize)]
#[serde(tag = "type", deny_unknown_fields)]
pub enum Frame {
    #[serde(rename = "acquire")]
    Acquire {
        schema_version: u32,
        namespace: String,
        #[serde(default)]
        task_id: Option<String>,
    },
    #[serde(rename = "read")]
    Read {schema_version:u32,name:String},
    #[serde(rename = "prepare")]
    Prepare {
        schema_version: u32,
        name: String,
        data_base64: String,
        sha256: String,
        create_only: bool,
    },
    #[serde(rename = "commit")]
    Commit { schema_version: u32 },
    #[serde(rename = "delete")]
    Delete {
        schema_version: u32,
        nonce: String,
        name: String,
        expected_identity: Option<String>,
        expected_sha256: Option<String>,
    },
    #[serde(rename = "quarantine")]
    Quarantine { schema_version: u32, name: String },
    #[serde(rename = "keepalive")]
    Keepalive { schema_version: u32 },
    #[serde(rename = "release")]
    Release { schema_version: u32 },
}
impl Frame {
    fn version(&self) -> u32 {
        match self {
            Self::Acquire { schema_version, .. }
            | Self::Read {schema_version,..}
            | Self::Prepare { schema_version, .. }
            | Self::Commit { schema_version }
            | Self::Delete { schema_version, .. }
            | Self::Quarantine { schema_version, .. }
            | Self::Keepalive { schema_version }
            | Self::Release { schema_version } => *schema_version,
        }
    }
}

#[derive(Clone)]
enum Mode { Namespace, Publication(String), ProjectIndex, InitialGlobal, GlobalRegistration }

struct Prepared {
    file: File,
    temporary: CString,
    name: CString,
    identity: FileIdentity,
    before: Option<FileIdentity>,
}

pub struct Session {
    path: PathBuf,
    root:PathBuf,
    mode: Mode,
    original_directory: File,
    ancestors:Vec<File>,
    directory: Option<File>,
    directory_identity: Option<FileIdentity>,
    lock: Option<File>,
    lock_identity: Option<FileIdentity>,
    prepared: Option<Prepared>,
    released: bool,
}
impl Session {
    pub fn new(path: &Path, original_directory: File) -> Self { Self::with_root(path.parent().unwrap_or(path),path,original_directory) }
    pub fn with_root(root:&Path,path: &Path, original_directory: File) -> Self {
        Self {
            root:root.to_owned(),
            path: path.to_owned(),
            mode:Mode::Namespace,
            original_directory,
            ancestors:Vec::new(),
            directory: None,
            directory_identity: None,
            lock: None,
            lock_identity: None,
            prepared: None,
            released: false,
        }
    }
    pub fn released(&self) -> bool {
        self.released
    }
    pub fn handle(&mut self, frame: Frame) -> Result<Option<Value>, &'static str> {
        if frame.version() != 2 || self.released {
            return Err("record_protocol_invalid");
        }
        if let Frame::Acquire {
            namespace, task_id,
            ..
        } = frame
        {
            if self.directory.is_some() { return Err("record_authority_invalid"); }
            if namespace=="workspace-root-registrations-v2-initial" {
                if task_id.is_some() || self.path!=self.root {return Err("record_authority_invalid")}
                let (parent,ancestors)=platform::retained_root(&self.root).map_err(storage)?;
                let parent_id=platform::identity(&parent).map_err(storage)?;
                if platform::identity(&self.original_directory).map_err(storage)?!=parent_id{return Err("record_identity_changed")}
                let name=c("workspace-root-registrations-v2")?;
                let directory=platform::create_dir_exclusive_unmoved(&parent,&name).map_err(storage)?;
                let identity=platform::identity(&directory).map_err(storage)?;
                let lock=platform::open_or_create_regular(&directory,&c("record-namespace.lock")?).map_err(storage)?;
                let lock_identity=platform::identity(&lock).map_err(storage)?;
                lock_record_file(&lock).map_err(|_|"record_lock_failed")?;
                platform::sync_file(&lock).map_err(storage)?;
                sync_record_directory(&directory).map_err(storage)?;
                sync_record_directory(&parent).map_err(storage)?;
                platform::revalidate_at(&parent,&name,identity,true).map_err(storage)?;
                if platform::identity(&platform::open_root(&self.root).map_err(storage)?).map_err(storage)?!=parent_id{return Err("record_identity_changed")}
                self.path=self.root.join("workspace-root-registrations-v2");self.mode=Mode::InitialGlobal;
                self.ancestors=ancestors;self.ancestors.push(parent);
                self.directory=Some(directory);self.directory_identity=Some(identity);self.lock=Some(lock);self.lock_identity=Some(lock_identity);
                self.stable()?;
                return Ok(Some(json!({"schema_version":2,"type":"acquired","identity":platform::opaque(identity)})));
            }
            self.mode = match namespace.as_str() {
                "project-output-intents-v2" => {
                    let task=task_id.filter(|id| valid_task_id(id)).ok_or("record_authority_invalid")?;
                    if self.path.parent()!=Some(self.root.as_path()) || self.path.file_name().and_then(|name|name.to_str()) != Some(task.as_str()) {
                        return Err("record_authority_invalid");
                    }
                    Mode::Publication(task)
                },
                "project-index-v2" if task_id.is_none() && self.path==self.root => Mode::ProjectIndex,
                "workspace-root-registrations-v2" if task_id.is_none() && self.path==self.root.join("workspace-root-registrations-v2") => Mode::GlobalRegistration,
                _ if self.path.parent()==Some(self.root.as_path()) && task_id.is_none() && valid_namespace(&namespace) && self.path.file_name().and_then(|name|name.to_str())==Some(namespace.as_str()) => Mode::Namespace,
                _ => return Err("record_authority_invalid"),
            };
            let (directory,ancestors) = platform::retained_root(&self.path).map_err(storage)?;
            let identity = platform::identity(&directory).map_err(storage)?;
            if platform::identity(&self.original_directory).map_err(storage)? != identity {
                return Err("record_identity_changed");
            }
            let lock = platform::open_or_create_regular(&directory, &c("record-namespace.lock")?)
                .map_err(storage)?;
            let lock_identity = platform::identity(&lock).map_err(storage)?;
            lock_record_file(&lock).map_err(|error| {
                if error == LeaseError::Busy {
                    "record_busy"
                } else {
                    "record_lock_failed"
                }
            })?;
            platform::revalidate_at(
                &directory,
                &c("record-namespace.lock")?,
                lock_identity,
                false,
            )
            .map_err(storage)?;
            self.ancestors=ancestors;
            self.directory = Some(directory);
            self.directory_identity = Some(identity);
            self.lock = Some(lock);
            self.lock_identity = Some(lock_identity);
            self.stable()?;
            return Ok(Some(
                json!({ "schema_version": 2, "type": "acquired", "identity": platform::opaque(identity) }),
            ));
        }
        self.stable()?;
        match frame {
            Frame::Read{name,..}=>{
                if self.prepared.is_some()||(!self.valid_name(&name)&&!(matches!(self.mode,Mode::Namespace)&&name.len()<=255&&name.starts_with('r')&&name.get(..64).is_some_and(valid_record_name)&&name.ends_with(".bad")&&!name.contains(['/', '\\','\0']))){return Err("record_authority_invalid")}
                let directory=self.directory.as_ref().ok_or("record_protocol_invalid")?;let name=c(&name)?;
                let mut file=platform::open_regular_at(directory,&name).map_err(storage)?;let identity=platform::identity(&file).map_err(storage)?;
                let mut bytes=Vec::new();Read::by_ref(&mut file).take(MAX_BYTES as u64+1).read_to_end(&mut bytes).map_err(|_|"record_storage_failed")?;
                if bytes.len()>MAX_BYTES{return Err("record_bytes_invalid")}
                platform::verify_regular(&file).map_err(storage)?;platform::revalidate_at(directory,&name,identity,false).map_err(storage)?;self.stable()?;
                Ok(Some(json!({"schema_version":2,"type":"observation","identity":platform::opaque(identity),"sha256":hex(&bytes),"data_base64":STANDARD.encode(bytes)})))
            },
            Frame::Prepare {
                name,
                data_base64,
                sha256,
                create_only,
                ..
            } => {
                if self.prepared.is_some() || !self.valid_name(&name) || (matches!(self.mode,Mode::Publication(_)|Mode::InitialGlobal) && !create_only) {
                    return Err("record_protocol_invalid");
                }
                let bytes = STANDARD
                    .decode(data_base64)
                    .map_err(|_| "record_protocol_invalid")?;
                if bytes.len() > MAX_BYTES || hex(&bytes) != sha256 {
                    return Err("record_bytes_invalid");
                }
                // The caller and existing reader retain the canonical envelope/hash contract.
                // Reject non-envelope input here as defense in depth without reserializing JSON.
                let envelope: Value =
                    serde_json::from_slice(&bytes).map_err(|_| "record_bytes_invalid")?;
                let object = envelope.as_object().ok_or("record_bytes_invalid")?;
                if matches!(self.mode,Mode::Namespace|Mode::InitialGlobal|Mode::GlobalRegistration) && (object.len() != 3
                    || object.get("schema_version") != Some(&json!(1))
                    || !object.contains_key("record")
                    || object
                        .get("digest")
                        .and_then(Value::as_str)
                        .is_none_or(|value| !valid_digest(value)))
                {
                    return Err("record_bytes_invalid");
                }
                match &self.mode {
                    Mode::Publication(task) => {
                        if object.get("schema_version") != Some(&json!(1)) || object.get("task_id") != Some(&json!(task)) {
                            return Err("record_bytes_invalid");
                        }
                        if let Some(sequence)=publication_observation_sequence(&name){self.validate_publication_observation(object,sequence)?;}
                        let state=if publication_observation_sequence(&name).is_some(){if object["observation"]["kind"]=="completed"{"committed"}else{"retained"}}else if name.ends_with("prepared.json"){"prepared"}else if name.ends_with("retained.json"){"retained"}else{"committed"};
                        if object.get("state") != Some(&json!(state)) {return Err("record_bytes_invalid");}
                    },
                    Mode::ProjectIndex => if object.len()!=2 || object.get("version")!=Some(&json!("1.0")) || !object.get("projects").is_some_and(Value::is_array){return Err("record_bytes_invalid");},
                    Mode::InitialGlobal|Mode::GlobalRegistration=>{
                        let record=object["record"].as_object().ok_or("record_bytes_invalid")?;
                        if record.len()!=4+usize::from(record.contains_key("root_fingerprint")) || record.get("root_fingerprint").is_some_and(|value|!value.as_str().is_some_and(valid_digest)) || record.get("schema_version")!=Some(&json!(2)) || record.get("id")!=Some(&json!("global")) || !record.get("root_path").and_then(Value::as_str).is_some_and(|path|Path::new(path).is_absolute()) || !record.get("root_identity").and_then(Value::as_str).is_some_and(|identity|identity.starts_with("nfi1:")){return Err("record_bytes_invalid")}
                        if matches!(self.mode,Mode::GlobalRegistration){self.validate_global_continuity(record)?;}
                    },
                    Mode::Namespace=>{},
                }
                let directory = self.directory.as_ref().ok_or("record_protocol_invalid")?;
                let name = c(&name)?;
                let before = self.target(&name)?;
                if create_only && before.is_some() {
                    return Err("record_exists");
                }
                let temporary = c(&format!(
                    ".{}.{}.{}.tmp",
                    name.to_str().map_err(|_| "record_protocol_invalid")?,
                    std::process::id(),
                    NEXT_TEMP.fetch_add(1, Ordering::Relaxed)
                ))?;
                let mut file =
                    platform::create_file_exclusive(directory, &temporary).map_err(storage)?;
                file.write_all(&bytes)
                    .map_err(|_| "record_storage_failed")?;
                file.sync_all().map_err(|_| "record_storage_failed")?;
                let identity = platform::identity(&file).map_err(storage)?;
                platform::revalidate_at(directory, &temporary, identity, false).map_err(storage)?;
                self.stable()?;
                sync_record_directory(directory).map_err(storage)?;
                platform::revalidate_at(directory, &temporary, identity, false).map_err(storage)?;
                self.stable()?;
                self.prepared = Some(Prepared {
                    file,
                    temporary,
                    name,
                    identity,
                    before,
                });
                Ok(Some(
                    json!({ "schema_version": 2, "type": "prepared", "identity": platform::opaque(identity) }),
                ))
            }
            Frame::Commit { .. } => {
                let prepared = self.prepared.take().ok_or("record_protocol_invalid")?;
                let directory = self.directory.as_ref().ok_or("record_protocol_invalid")?;
                if self.target(&prepared.name)? != prepared.before {
                    return Err("record_identity_changed");
                }
                platform::revalidate_at(directory, &prepared.temporary, prepared.identity, false)
                    .map_err(storage)?;
                self.stable()?;
                // The lock remains held in THIS process through publication and its verification.
                if prepared.before.is_none() {
                    platform::rename_open_no_replace(&prepared.file,directory,&prepared.temporary,directory,&prepared.name)
                    .map_err(storage)?;
                } else {
                    platform::rename_open_replace(&prepared.file,directory, &prepared.temporary, &prepared.name)
                        .map_err(storage)?;
                }
                platform::revalidate_at(directory, &prepared.name, prepared.identity, false)
                    .map_err(storage)?;
                sync_record_directory(directory).map_err(storage)?;
                self.stable()?;
                Ok(Some(
                    json!({ "schema_version": 2, "type": "committed", "identity": platform::opaque(prepared.identity) }),
                ))
            }
            Frame::Delete {
                name,
                nonce,
                expected_identity,
                expected_sha256,
                ..
            } => {
                if !matches!(self.mode,Mode::Namespace) || !self.valid_name(&name) || !valid_nonce(&nonce) || self.prepared.is_some() {
                    return Err("record_protocol_invalid");
                }
                let name = c(&name)?;
                let directory = self.directory.as_ref().ok_or("record_protocol_invalid")?;
                let Some(identity) = self.target(&name)? else {
                    return Ok(Some(result(false)));
                };
                if expected_identity
                    .as_ref()
                    .is_some_and(|expected| expected != &platform::opaque(identity))
                {
                    return Ok(Some(result(false)));
                }
                let source=platform::open_mutation_at(directory,&name,false).map_err(storage)?;
                if platform::identity(&source).map_err(storage)?!=identity{return Ok(Some(result(false)))}
                let private_name = c(&format!(".record-delete-{}.tmp", nonce))?;
                let private =
                    platform::create_dir_exclusive(directory, &private_name).map_err(storage)?;
                let private_identity = platform::identity(&private).map_err(storage)?;
                let isolated_name = c("record.json")?;
                self.stable()?;
                platform::revalidate_at(directory, &private_name, private_identity, true)
                    .map_err(storage)?;
                // Isolate first. A replaced source must be restored/preserved, never
                // deleted merely because an earlier pathname check matched.
                platform::rename_open_no_replace(&source,directory, &name, &private, &isolated_name)
                    .map_err(storage)?;
                let mut isolated =
                    platform::open_regular_at(&private, &isolated_name).map_err(storage)?;
                let actual = platform::identity(&isolated).map_err(storage)?;
                let mut matches = actual == identity;
                if let Some(expected) = expected_sha256 {
                    let mut bytes = Vec::new();
                    Read::by_ref(&mut isolated)
                        .take((MAX_BYTES + 1) as u64)
                        .read_to_end(&mut bytes)
                        .map_err(|_| "record_storage_failed")?;
                    matches &= bytes.len() <= MAX_BYTES && hex(&bytes) == expected;
                }
                self.stable()?;
                platform::revalidate_at(directory, &private_name, private_identity, true)
                    .map_err(storage)?;
                platform::revalidate_at(&private, &isolated_name, actual, false)
                    .map_err(storage)?;
                if !matches {
                    platform::rename_open_no_replace(&source,&private, &isolated_name, directory, &name)
                        .map_err(storage)?;
                } else {
                    platform::unlink_open_record(&source,&private, &isolated_name,false).map_err(storage)?;
                }
                drop(isolated);drop(source);
                platform::sync_dir(&private).map_err(storage)?;
                platform::revalidate_at(directory, &private_name, private_identity, true)
                    .map_err(storage)?;
                platform::unlink_open_record(&private,directory, &private_name,true).map_err(storage)?;
                drop(private);
                sync_record_directory(directory).map_err(storage)?;
                self.stable()?;
                Ok(Some(result(matches)))
            }
            Frame::Quarantine { name, .. } => {
                if !matches!(self.mode,Mode::Namespace) || !valid_quarantine_name(&name) || self.prepared.is_some() {
                    return Err("record_protocol_invalid");
                }
                let name = c(&name)?;
                let directory = self.directory.as_ref().ok_or("record_protocol_invalid")?;
                if !platform::record_entry_exists(directory, &name).map_err(storage)? {
                    return Ok(Some(result(false)));
                }
                let destination = c(&format!(
                    "{}.{}.{}.bad",
                    name.to_str().map_err(|_| "record_protocol_invalid")?,
                    std::process::id(),
                    NEXT_TEMP.fetch_add(1, Ordering::Relaxed)
                ))?;
                // No existing .bad entry is ever replaced.
                if platform::record_entry_exists(directory, &destination).map_err(storage)? {
                    return Err("record_identity_changed");
                }
                platform::rename_record_no_replace(directory, &name, &destination)
                    .map_err(storage)?;
                sync_record_directory(directory).map_err(storage)?;
                self.stable()?;
                Ok(Some(result(true)))
            }
            Frame::Keepalive { .. } => Ok(None),
            Frame::Release { .. } => {
                self.released = true;
                self.lock.take();
                Ok(Some(json!({ "schema_version": 2, "type": "released" })))
            }
            Frame::Acquire { .. } => Err("record_protocol_invalid"),
        }
    }
    fn validate_global_continuity(&self,record:&serde_json::Map<String,Value>)->Result<(), &'static str>{
        let directory=self.directory.as_ref().ok_or("record_protocol_invalid")?;
        let name=c(&format!("r{}.json",&hex(b"global")[..58]))?;
        let mut original=platform::open_regular_at(directory,&name).map_err(|_|"record_authority_invalid")?;
        let identity=platform::identity(&original).map_err(storage)?;
        let mut bytes=Vec::new();Read::by_ref(&mut original).take(MAX_BYTES as u64+1).read_to_end(&mut bytes).map_err(|_|"record_storage_failed")?;
        if bytes.len()>MAX_BYTES{return Err("record_bytes_invalid")}
        let saved:Value=serde_json::from_slice(&bytes).map_err(|_|"record_bytes_invalid")?;
        let previous=saved["record"].as_object().ok_or("record_bytes_invalid")?;
        if saved.as_object().is_none_or(|object|object.len()!=3) || saved["schema_version"]!=json!(1) ||
            saved["digest"]!=json!(hex(&serde_json::to_vec(previous).map_err(|_|"record_bytes_invalid")?)){return Err("record_bytes_invalid")}
        if previous.get("root_path")!=record.get("root_path") || previous.get("id")!=record.get("id"){return Err("record_authority_invalid")}
        let path=record["root_path"].as_str().ok_or("record_bytes_invalid")?;
        let root=platform::open_root(Path::new(path)).map_err(|_|"record_authority_invalid")?;
        let current=platform::opaque(platform::identity(&root).map_err(storage)?);
        let fingerprint=platform::directory_continuity(&root).map_err(|_|"record_authority_invalid")?;
        if record.get("root_identity")!=Some(&json!(current)) || record.get("root_fingerprint")!=Some(&json!(fingerprint)) ||
            previous.get("root_fingerprint").map_or(previous.get("root_identity")!=Some(&json!(current)),|value|value!=&json!(fingerprint)){return Err("record_authority_invalid")}
        platform::revalidate_at(directory,&name,identity,false).map_err(storage)?;self.stable()
    }
    fn validate_publication_observation(&self,object:&serde_json::Map<String,Value>,sequence:u64)->Result<(), &'static str>{
        if object.len()!=16{return Err("record_bytes_invalid")}
        let proof=object.get("observation").and_then(Value::as_object).ok_or("record_bytes_invalid")?;
        if proof.len()!=5||proof.get("schema_version")!=Some(&json!(1))||proof.get("sequence")!=Some(&json!(sequence))||!matches!(proof.get("kind").and_then(Value::as_str),Some("started"|"retained"|"completed")){return Err("record_bytes_invalid")}
        let directory=self.directory.as_ref().ok_or("record_protocol_invalid")?;
        let read=|name:&str|->Result<Option<Vec<u8>>,&'static str>{
            let component=c(name)?;let mut file=match platform::open_regular_at(directory,&component){Ok(file)=>file,Err(NativeError::NotFound)=>return Ok(None),Err(error)=>return Err(storage(error))};
            let identity=platform::identity(&file).map_err(storage)?;let mut bytes=Vec::new();Read::by_ref(&mut file).take(MAX_BYTES as u64+1).read_to_end(&mut bytes).map_err(|_|"record_storage_failed")?;
            if bytes.len()>MAX_BYTES{return Err("record_bytes_invalid")}platform::verify_regular(&file).map_err(storage)?;platform::revalidate_at(directory,&component,identity,false).map_err(storage)?;Ok(Some(bytes))
        };
        let prepared=read("project-output-intent.prepared.json")?.ok_or("record_bytes_invalid")?;
        let original:Value=serde_json::from_slice(&prepared).map_err(|_|"record_bytes_invalid")?;
        for key in ["artifact_count","attempt_id","expected_project_revision","expected_root_identity","output_owner_task_id","manifest_sha256","project_id","protocol_version","schema_version","slot","task_id","total_bytes","prepared_at"]{if object.get(key)!=original.get(key){return Err("record_bytes_invalid")}}
        let mut base=serde_json::Map::new();
        for state in ["prepared","committed","retained","reconciled"]{base.insert(state.into(),read(&format!("project-output-intent.{state}.json"))?.map(|bytes|json!(hex(&bytes))).unwrap_or(Value::Null));}
        let base_sha=hex(&serde_json::to_vec(&base).map_err(|_|"record_bytes_invalid")?);
        let previous=if sequence==1{base_sha.clone()}else{hex(&read(&format!("project-output-intent.observation-{:04}.json",sequence-1))?.ok_or("record_bytes_invalid")?)};
        if proof.get("base_sha256")!=Some(&json!(base_sha))||proof.get("previous_sha256")!=Some(&json!(previous)){return Err("record_bytes_invalid")}
        Ok(())
    }
    fn valid_name(&self,name:&str)->bool {
        match self.mode {
            Mode::Namespace=>valid_record_name(name),
            Mode::ProjectIndex=>name=="projects.json",
            Mode::InitialGlobal|Mode::GlobalRegistration=>name==format!("r{}.json",&hex(b"global")[..58]),
            Mode::Publication(_)=>matches!(name,"project-output-intent.prepared.json"|"project-output-intent.committed.json"|"project-output-intent.retained.json"|"project-output-intent.reconciled.json")||publication_observation_sequence(name).is_some(),
        }
    }
    fn stable(&self) -> Result<(), &'static str> {
        let directory = self.directory.as_ref().ok_or("record_protocol_invalid")?;
        let expected = self.directory_identity.ok_or("record_protocol_invalid")?;
        if matches!(self.mode,Mode::InitialGlobal){
            let parent=self.ancestors.last().ok_or("record_protocol_invalid")?;
            let parent_id=platform::identity(&self.original_directory).map_err(storage)?;
            if platform::identity(parent).map_err(storage)?!=parent_id || platform::identity(&platform::open_root(&self.root).map_err(storage)?).map_err(storage)?!=parent_id{return Err("record_identity_changed")}
            platform::revalidate_at(parent,&c("workspace-root-registrations-v2")?,expected,true).map_err(storage)?;
        }
        if platform::identity(&platform::open_root(&self.path).map_err(storage)?)
            .map_err(storage)?
            != expected
        {
            return Err("record_identity_changed");
        }
        platform::revalidate_at(
            directory,
            &c("record-namespace.lock")?,
            self.lock_identity.ok_or("record_protocol_invalid")?,
            false,
        )
        .map_err(storage)
    }
    fn target(&self, name: &CString) -> Result<Option<FileIdentity>, &'static str> {
        let directory = self.directory.as_ref().ok_or("record_protocol_invalid")?;
        match platform::open_regular_at(directory, name) {
            Ok(file) => Ok(Some(platform::identity(&file).map_err(storage)?)),
            Err(NativeError::NotFound) => Ok(None),
            Err(error) => Err(storage(error)),
        }
    }
}
fn storage(_: NativeError) -> &'static str {
    "record_storage_failed"
}
fn c(value: &str) -> Result<CString, &'static str> {
    CString::new(value).map_err(|_| "record_protocol_invalid")
}
fn hex(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
fn result(changed: bool) -> Value {
    json!({ "schema_version": 2, "type": "result", "changed": changed })
}
fn valid_digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}
fn valid_record_name(value: &str) -> bool {
    value.len() == 64
        && value.starts_with('r')
        && value.ends_with(".json")
        && value.as_bytes()[1..59]
            .iter()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(byte))
}
// Recovery may encounter unknown temporary names and symbolic links. This
// operation only renames one entry inside the already pinned namespace; it
// never opens the entry or follows its target. Reserve suffix room for .bad.
fn valid_quarantine_name(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 220
        && value != "."
        && value != ".."
        && value != "record-namespace.lock"
        && !value.ends_with(".bad")
        && !value.contains(['/', '\\', '\0'])
}

fn valid_namespace(value: &str) -> bool {
    matches!(
        value,
        "agent-activities"
            | "workspace-owners-v2" | "workspace-operations-v2" | "workspace-imports-v2" | "workspace-owners-v1"
            | "workspace-operations-v1"
            | "workspace-imports-v1"
            | "creation-source-adoptions-v1"
            | "creation-file-captures-v1" | "creation-file-claims-v1" | "creation-file-artifacts-v1"
            | "manual-materials-v1"
            | "series-runs-v1"
            | "asset-references-v1"
            | "asset-adoptions-v1"
            | "asset-publications-v1"
            | "asset-native-evidence-v1"
            | "agent-documents"
            | "planning-attachments-v1"
            | "agent-memory"
            | "agent-sessions"
            | "agent-traces"
            | "managed-libraries"
            | "managed-library-approvals"
            | "managed-library-audit"
            | "managed-library-document-projections"
            | "task-conversations"
            | "task-session-search"
            | "task-sessions"
            | "task-session-composition-history"
            | "creation-sessions-v1" | "creation-sessions-v2"
            | "creation-quality-reports-v1"
            | "creation-quality-reports-v2"
            | "creation-admissions-v1" | "creation-admissions-v2"
            | "creation-task-admissions-v1" | "creation-task-admissions-v2"
            | "creation-compositions-v1"
            | "producer-checkpoints-v1"
            | "producer-final-checkpoints-v1"
            | "composition-preparations-v1"
            | "composition-executions-v1"
            | "pipeline-run-compositions-v1"
            | "pipeline-terminal-captures-v1"
            | "pipeline-source-materializations-v1"
            | "style-render-attempts-v1"
            | "creation-state-retirements-v1"
            | "creation-initializations-v1" | "creation-initializations-v2"
            | "creation-intents-v1" | "creation-intents-v2"
            | "creation-model-pins-v1"
            | "creation-research-v1"
            | "creation-planning-v1" | "creation-planning-v2"
            | "creation-documents-v1" | "creation-documents-v2"
            | "creation-journals-v1" | "creation-journals-v2"
            | "style-preview-operations-v1"
            | "resource-knowledge-index-v1"
            | "system-resource-availability-v1"
            | "system-style-preparations-v1"
            | "skill-evaluation-attempts-v1"
            | "skill-evaluation-task-operations-v1"
            | "settings-resource-effects-v1"
    )
}

fn valid_nonce(value: &str) -> bool {
    value.len() == 32
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn valid_task_id(value:&str)->bool {
 let bytes=value.as_bytes();
 !bytes.is_empty() && bytes.len()<=255 &&
 ((bytes[0].is_ascii_lowercase() && bytes.iter().all(|v|v.is_ascii_lowercase()||v.is_ascii_digit()||*v==b'_'||*v==b'-')) ||
 (bytes.len()>16 && bytes[..8].iter().all(u8::is_ascii_digit) && bytes[8]==b'_' && bytes[9..15].iter().all(u8::is_ascii_digit) && bytes[15]==b'_' && bytes[16..].iter().all(|v|v.is_ascii_lowercase()||v.is_ascii_digit())))
}

#[cfg(not(test))]
use crate::platform::sync_dir as sync_record_directory;
#[cfg(test)]
thread_local!{static FAIL_RECORD_DIRECTORY_SYNC:std::cell::Cell<bool>=const{std::cell::Cell::new(false)};}
#[cfg(test)]
fn sync_record_directory(directory:&File)->Result<(),NativeError>{
 if FAIL_RECORD_DIRECTORY_SYNC.with(|value|value.get()){return Err(NativeError::Io)}
 platform::sync_dir(directory)
}
#[cfg(test)]
mod durability_tests{
 use super::*;
 #[test]
 fn series_records_use_a_single_reviewed_namespace(){
  assert!(valid_namespace("series-runs-v1"));
  assert!(!valid_namespace("series-runs-v2"));
  assert!(!valid_namespace("../series-runs-v1"));
  assert!(!valid_namespace("series-runs-v1/child"));
 }

 #[test]
 fn initial_namespace_flush_failure_never_acknowledges_or_reenrolls(){
  let root=std::env::temp_dir().join(format!("onepix-initial-flush-{}-{}",std::process::id(),NEXT_TEMP.fetch_add(1,Ordering::Relaxed)));std::fs::create_dir(&root).unwrap();let root=std::fs::canonicalize(root).unwrap();
  let mut session=Session::with_root(&root,&root,platform::open_root(&root).unwrap());
  FAIL_RECORD_DIRECTORY_SYNC.with(|value|value.set(true));
  let outcome=session.handle(Frame::Acquire{schema_version:2,namespace:"workspace-root-registrations-v2-initial".into(),task_id:None});
  FAIL_RECORD_DIRECTORY_SYNC.with(|value|value.set(false));
  assert!(outcome.is_err());assert!(root.join("workspace-root-registrations-v2/record-namespace.lock").exists());drop(session);
  let mut restart=Session::with_root(&root,&root,platform::open_root(&root).unwrap());assert!(restart.handle(Frame::Acquire{schema_version:2,namespace:"workspace-root-registrations-v2-initial".into(),task_id:None}).is_err());
 }
 #[test]
 fn authoritative_fixed_record_never_acknowledges_commit_after_directory_flush_failure(){
  for state in ["prepared","committed","retained","reconciled"]{
   let root=std::env::temp_dir().join(format!("onepix-fixed-durability-{}-{}",std::process::id(),NEXT_TEMP.fetch_add(1,Ordering::Relaxed)));
   std::fs::create_dir(&root).unwrap();let root=std::fs::canonicalize(root).unwrap();let path=root.join("task_original");std::fs::create_dir(&path).unwrap();
   let mut session=Session::with_root(&root,&path,platform::open_root(&path).unwrap());
   session.handle(Frame::Acquire{schema_version:2,namespace:"project-output-intents-v2".into(),task_id:Some("task_original".into())}).unwrap();
   let name=format!("project-output-intent.{state}.json");let terminal=if state=="reconciled"{"committed"}else{state};
   let bytes=serde_json::to_vec(&json!({"schema_version":1,"task_id":"task_original","state":terminal})).unwrap();
   session.handle(Frame::Prepare{schema_version:2,name:name.clone(),data_base64:STANDARD.encode(&bytes),sha256:hex(&bytes),create_only:true}).unwrap();
   FAIL_RECORD_DIRECTORY_SYNC.with(|value|value.set(true));
   let result=session.handle(Frame::Commit{schema_version:2});
   FAIL_RECORD_DIRECTORY_SYNC.with(|value|value.set(false));
   assert!(result.is_err(),"published name cannot acknowledge native committed after failed directory sync");
   assert_eq!(std::fs::read(path.join(&name)).unwrap(),bytes);
   assert!(session.handle(Frame::Commit{schema_version:2}).is_err(),"no original prepared handle remains for rename replay");
   let observation=session.handle(Frame::Read{schema_version:2,name}).unwrap().unwrap();assert_eq!(observation["type"],"observation");
  }
 }
}

fn publication_observation_sequence(name:&str)->Option<u64>{
 let digits=name.strip_prefix("project-output-intent.observation-")?.strip_suffix(".json")?;
 if digits.len()!=4||!digits.bytes().all(|byte|byte.is_ascii_digit()){return None}
 let sequence=digits.parse::<u64>().ok()?;if (1..=64).contains(&sequence){Some(sequence)}else{None}
}
