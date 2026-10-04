//! Descriptor-relative workspace mutations. The host must re-admit before commit.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;

pub const MAX_FRAME: usize = 2 * 1024 * 1024;
const MAX_BYTES: u64 = 1024 * 1024 * 1024;
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Request {
    schema_version: u32,
    #[serde(rename = "type")]
    kind: String,
    operation_id: String,
    binding_sha256: String,
    lease_id: String,
    root_identity: String,
    operation: String,
    path: String,
    expected_sha256: Option<String>,
    #[serde(default)]
    destination: Option<String>,
    #[serde(default)]
    source_kind: Option<String>,
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    trash_operation_id: Option<String>,
    #[serde(default)]
    content_length: Option<u64>,
    #[serde(default)]
    content_sha256: Option<String>,
    #[serde(default)]
    max_bytes: Option<u64>,
}
impl Request {
    fn byte_limit(&self) -> u64 {
        self.max_bytes.unwrap_or(MAX_BYTES)
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BoundFrame {
    schema_version: u32,
    #[serde(rename = "type")]
    kind: String,
    operation_id: String,
    binding_sha256: String,
    #[serde(default)]
    offset: Option<u64>,
    #[serde(default)]
    data_base64: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReadFrame {
    schema_version: u32,
    #[serde(rename = "type")]
    kind: String,
    lease_id: String,
    root_identity: String,
    #[serde(default)]
    operation_id: Option<String>,
    #[serde(default)]
    binding_sha256: Option<String>,
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    source_kind: Option<String>,
    #[serde(default)]
    max_bytes: Option<u64>,
}
/// Deserialize directly into strict frame structs before Value can discard duplicate keys.
pub fn decode_frame(bytes: &[u8]) -> Result<Value, serde_json::Error> {
    let value: Value = serde_json::from_slice(bytes)?;
    match value.get("type").and_then(Value::as_str) {
        Some("prepare") => {
            let _: Request = serde_json::from_slice(bytes)?;
        }
        Some("commit" | "complete_reconcile" | "chunk" | "end_content" | "keepalive") => {
            let _: BoundFrame = serde_json::from_slice(bytes)?;
        }
        Some("lookup" | "digest" | "reconcile") => {
            let _: ReadFrame = serde_json::from_slice(bytes)?;
        }
        _ => {}
    }
    Ok(value)
}

fn hex(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|x| x.is_ascii_digit() || (b'a'..=b'f').contains(&x))
}
fn valid_path(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 4096
        && s.split('/').count() <= 32
        && s.split('/').all(|p| {
            let lower = p.to_ascii_lowercase();
            !p.is_empty()
                && p != "."
                && p != ".."
                && !p.contains(['\\', '\0', ':'])
                && !p.chars().any(char::is_control)
                && !p.ends_with([' ', '.'])
                && !matches!(
                    lower.as_str(),
                    ".onepix" | ".git" | ".ssh" | ".aws" | ".codex" | ".agents" | "node_modules"
                )
                && !lower.starts_with(".env")
                && !lower.starts_with(".onepix-")
        })
}
fn result(r: &Request, status: &str, digest: Option<&str>, bytes: u64) -> Value {
    let mut value = json!({"schema_version":2,"type":"result","operation_id":r.operation_id,"binding_sha256":r.binding_sha256,"status":status,"sha256":digest,"byte_count":bytes});
    if r.operation == "trash" {
        value["trash_operation_id"] = json!(r.operation_id);
    }
    if let Some(id) = &r.trash_operation_id {
        value["trash_operation_id"] = json!(id);
    }
    value
}

mod implementation {
    use super::*;
    use crate::{
        lease::ProjectLease,
        platform::{self, FileIdentity, NativeError},
    };
    use base64::{engine::general_purpose::STANDARD, Engine};
    use sha2::{Digest, Sha256};
    use std::ffi::CString;
    use std::fs::File;
    use std::io::{Read, Seek, SeekFrom, Write};
    use std::path::PathBuf;
    type E = NativeError;
    fn c(s: &str) -> Result<CString, E> {
        CString::new(s).map_err(|_| E::InvalidEntry)
    }
    fn hash(bytes: &[u8]) -> String {
        format!("{:x}", Sha256::digest(bytes))
    }
    fn same_mount(a: FileIdentity, b: FileIdentity) -> Result<(), E> {
        if a.volume == b.volume && a.mount == b.mount {
            Ok(())
        } else {
            Err(E::Unsupported)
        }
    }
    struct Held {
        parent: File,
        name: CString,
        file: File,
        id: FileIdentity,
        directory: bool,
    }
    impl Held {
        fn new(parent: &File, name: &str, directory: bool) -> Result<Self, E> {
            let name = c(name)?;
            let opened = if directory {
                platform::open_dir_at(parent, &name)
            } else {
                platform::open_regular_at(parent, &name)
            };
            let file = match opened {
                Err(E::InvalidEntry) => {
                    // A verified ordinary opposite kind is a stale precondition;
                    // symlinks, hardlinks and special files never pass this check.
                    let ordinary_opposite = if directory {
                        platform::open_regular_at(parent, &name)
                    } else {
                        platform::open_dir_at(parent, &name)
                    };
                    return Err(if ordinary_opposite.is_ok() {
                        E::IdentityChanged
                    } else {
                        E::InvalidEntry
                    });
                }
                other => other?,
            };
            let id = platform::identity(&file)?;
            same_mount(platform::identity(parent)?, id)?;
            Ok(Self {
                parent: parent.try_clone().map_err(|_| E::Io)?,
                name,
                file,
                id,
                directory,
            })
        }
        fn mutation(parent:&File,name:&str,directory:bool)->Result<Self,E>{
            let name=c(name)?;
            let file=match platform::open_mutation_at(parent,&name,directory) {
                Err(E::InvalidEntry)=>{
                    let opposite=if directory{platform::open_regular_at(parent,&name)}else{platform::open_dir_at(parent,&name)};
                    return Err(if opposite.is_ok(){E::IdentityChanged}else{E::InvalidEntry});
                },other=>other?,
            };
            let id=platform::identity(&file)?;same_mount(platform::identity(parent)?,id)?;
            Ok(Self{parent:parent.try_clone().map_err(|_|E::Io)?,name,file,id,directory})
        }
        fn check(&self) -> Result<(), E> {
            platform::revalidate_at(&self.parent, &self.name, self.id, self.directory)
        }
    }
    struct Endpoint {
        parents: Vec<Held>,
        _pins: Vec<File>,
        parent: File,
        name: CString,
    }
    impl Endpoint {
        fn open(root: &File, path: &str) -> Result<Self, E> {
            let mut parts = path.split('/').collect::<Vec<_>>();
            let name = c(parts.pop().ok_or(E::InvalidEntry)?)?;
            let mut parent = root.try_clone().map_err(|_| E::Io)?;
            let mut parents = vec![];
            let mut pins=vec![platform::pin_directory(root)?];
            for part in parts {
                let held = Held::new(&parent, part, true)?;
                pins.push(platform::pin_directory(&held.file)?);
                parent = held.file.try_clone().map_err(|_| E::Io)?;
                parents.push(held);
            }
            Ok(Self {
                parents,
                _pins:pins,
                parent,
                name,
            })
        }
        fn check(&self) -> Result<(), E> {
            for p in &self.parents {
                p.check()?;
            }
            Ok(())
        }
        fn identities(&self)->Result<Value,E>{Ok(json!({"parents":self.parents.iter().map(|parent|platform::opaque(parent.id)).collect::<Vec<_>>(),"parent":platform::opaque(platform::identity(&self.parent)?)}))}
        fn flush(&self)->Result<(),E>{platform::sync_dir(&self.parent)?;for parent in self.parents.iter().rev(){platform::sync_dir(&parent.file)?;}self.check()}
        fn absent(&self) -> Result<(), E> {
            platform::entry_absent(&self.parent, &self.name)
        }
        fn held(&self, directory: bool) -> Result<Held, E> {
            Held::new(
                &self.parent,
                self.name.to_str().map_err(|_| E::InvalidEntry)?,
                directory,
            )
        }
    }
    struct Snapshot {
        held: Held,
        children: Vec<(String, Snapshot)>,
        digest: String,
        bytes: u64,
    }
    impl Snapshot {
        fn read(held: Held, depth: usize, count: &mut usize, budget: &mut u64) -> Result<Self, E> {
            *count += 1;
            if *count > 4096 || depth > 32 {
                return Err(E::InvalidEntry);
            }
            let mut children = vec![];
            let (digest, bytes) = if held.directory {
                let names = platform::workspace_entries(&held.file, 4096)?;
                let mut encoded = b"onepix-tree-v1\0".to_vec();
                let mut size = 0;
                for name in names {
                    if !valid_path(&name) || name.contains('/') {
                        return Err(E::InvalidEntry);
                    }
                    let child = match Held::new(&held.file, &name, true) {
                        Ok(x) => x,
                        Err(_) => Held::new(&held.file, &name, false)?,
                    };
                    let node = Self::read(child, depth + 1, count, budget)?;
                    encoded.extend_from_slice(&(name.len() as u32).to_be_bytes());
                    encoded.extend_from_slice(name.as_bytes());
                    encoded.push(if node.held.directory { b'd' } else { b'f' });
                    encoded.extend_from_slice(node.digest.as_bytes());
                    size += node.bytes;
                    children.push((name, node));
                }
                (hash(&encoded), size)
            } else {
                let m = held.file.metadata().map_err(|_| E::Io)?;
                if m.len() > *budget {
                    return Err(E::InvalidEntry);
                }
                let (digest, n) = digest_file(&held.file, *budget)?;
                *budget -= n;
                (digest, n)
            };
            held.check()?;
            Ok(Self {
                held,
                children,
                digest,
                bytes,
            })
        }
        fn check(&self) -> Result<(), E> {
            self.held.check()?;
            self.check_contents()
        }
        fn objects(&self)->Value{json!({"identity":platform::opaque(self.held.id),"children":self.children.iter().map(|(name,child)|json!([name,child.objects()])).collect::<Vec<_>>()})}
        fn flush(&self)->Result<(),E>{if self.held.directory{for (_,child) in &self.children{child.flush()?;}platform::sync_dir(&self.held.file)?;}else{platform::sync_file(&self.held.file)?;}self.check_contents()}
        fn check_contents(&self) -> Result<(), E> {
            if self.held.directory {
                let names = platform::workspace_entries(&self.held.file, 4096)?;
                if names
                    != self
                        .children
                        .iter()
                        .map(|(n, _)| n.clone())
                        .collect::<Vec<_>>()
                {
                    return Err(E::IdentityChanged);
                }
                for (_, child) in &self.children {
                    child.check()?;
                }
            } else if digest_file(&self.held.file, self.bytes)? != (self.digest.clone(), self.bytes)
            {
                return Err(E::IdentityChanged);
            }
            Ok(())
        }
        fn copy_to(&self, parent: &File, name: &str) -> Result<File, E> {
            if self.held.directory {
                let target = platform::create_dir_exclusive(parent, &c(name)?)?;
                for (n, node) in &self.children {
                    node.copy_to(&target, n)?;
                }
                platform::sync_dir(&target)?;
                Ok(target)
            } else {
                let mut target = platform::create_file_exclusive(parent, &c(name)?)?;
                let mut source = self.held.file.try_clone().map_err(|_| E::Io)?;
                source.seek(SeekFrom::Start(0)).map_err(|_| E::Io)?;
                let n = std::io::copy(&mut source.take(self.bytes + 1), &mut target)
                    .map_err(|_| E::Io)?;
                if n != self.bytes {
                    return Err(E::IdentityChanged);
                }
                target.sync_all().map_err(|_| E::Io)?;
                if digest_file(&platform::open_regular_at(parent, &c(name)?)?, MAX_BYTES)?.0
                    != self.digest
                {
                    return Err(E::IdentityChanged);
                }
                Ok(target)
            }
        }
    }
    fn digest_file(file: &File, max: u64) -> Result<(String, u64), E> {
        platform::verify_regular(file)?;
        let mut reader = file.try_clone().map_err(|_| E::Io)?;
        reader.seek(SeekFrom::Start(0)).map_err(|_| E::Io)?;
        let mut h = Sha256::new();
        let mut bytes = 0;
        let mut buf = [0; 65536];
        loop {
            let n = reader.read(&mut buf).map_err(|_| E::Io)?;
            if n == 0 {
                break;
            }
            bytes += n as u64;
            if bytes > max {
                return Err(E::InvalidEntry);
            }
            h.update(&buf[..n]);
        }
        platform::verify_regular(file)?;
        Ok((format!("{:x}", h.finalize()), bytes))
    }
    fn write_json(parent: &File, name: &str, value: &Value) -> Result<(), E> {
        let mut f = platform::create_file_exclusive(parent, &c(name)?)?;
        let bytes = serde_json::to_vec(value).map_err(|_| E::Io)?;
        f.write_all(&bytes).map_err(|_| E::Io)?;
        f.sync_all().map_err(|_| E::Io)?;
        platform::sync_dir(parent)
    }
    fn read_json(parent: &File, name: &str) -> Result<Value, E> {
        let mut f = platform::open_regular_at(parent, &c(name)?)?;
        let mut bytes = vec![];
        (&mut f)
            .take(MAX_FRAME as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| E::Io)?;
        if bytes.len() > MAX_FRAME {
            return Err(E::InvalidEntry);
        }
        serde_json::from_slice(&bytes).map_err(|_| E::InvalidEntry)
    }
    fn read_result(parent: &File, request: &Request) -> Value {
        let retained = || result(request, "retained", None, 0);
        let Ok(value) = read_json(parent, "result.json") else {
            return retained();
        };
        let Some(status) = value["status"]
            .as_str()
            .filter(|s| matches!(*s, "committed" | "retained" | "conflict" | "denied"))
        else {
            return retained();
        };
        let Some(bytes) = value["byte_count"]
            .as_u64()
            .filter(|n| *n <= request.byte_limit())
        else {
            return retained();
        };
        let digest = value["sha256"].as_str();
        if !value["sha256"].is_null() && digest.is_none_or(|s| !hex(s)) {
            return retained();
        }
        if value != result(request, status, digest, bytes) {
            return retained();
        }
        if status == "committed" {
            let expected = if request.operation == "write" {
                request
                    .text
                    .as_ref()
                    .map(|text| hash(text.as_bytes()))
                    .or_else(|| request.content_sha256.clone())
            } else {
                request.expected_sha256.clone()
            };
            let expected_bytes = if request.operation == "write" {
                request
                    .text
                    .as_ref()
                    .map(|text| text.len() as u64)
                    .or(request.content_length)
            } else if request.operation == "mkdir" {
                Some(0)
            } else {
                None
            };
            if digest != expected.as_deref()
                || expected_bytes.is_some_and(|n| n != bytes)
                || read_json(parent, "content.json").ok().as_ref() != Some(&value)
            {
                return retained();
            }
        }
        value
    }
    fn json_digest(parent:&File,name:&str)->Result<String,E>{
      let mut file=platform::open_regular_at(parent,&c(name)?)?;let mut bytes=Vec::new();Read::by_ref(&mut file).take(MAX_FRAME as u64+1).read_to_end(&mut bytes).map_err(|_|E::Io)?;if bytes.len()>MAX_FRAME{return Err(E::InvalidEntry)}Ok(hash(&bytes))
    }
    fn verify_effect(root:&Root,private:&Held,operations:&Held,slot:&Held,r:&Request,flush:bool)->Result<Value,E>{
      let effect=read_json(&slot.file,"effect.json")?;
      let source=Endpoint::open(&root.file,if r.operation=="restore"{r.destination.as_deref().ok_or(E::InvalidEntry)?}else{&r.path})?;
      let destination=r.destination.as_ref().map(|path|Endpoint::open(&root.file,path)).transpose()?;
      if effect["root"]!=platform::opaque(root.id)||effect["private"]!=platform::opaque(private.id)||effect["operations"]!=platform::opaque(operations.id)||effect["slot"]!=platform::opaque(slot.id)||effect["source_parent"]!=source.identities()?||effect["destination"]!=destination.as_ref().map(Endpoint::identities).transpose()?.unwrap_or(Value::Null)||effect["request_sha256"]!=json_digest(&slot.file,"request.json")?||effect["content_sha256"]!=json_digest(&slot.file,"content.json")?{return Err(E::IdentityChanged)}
      let directory=r.operation=="mkdir"||r.source_kind.as_deref()==Some("directory");
      let final_held=match r.operation.as_str(){"trash"=>Held::new(&slot.file,"old",directory)?,"copy"|"move"|"restore"=>destination.as_ref().ok_or(E::InvalidEntry)?.held(directory)?,_=>source.held(directory)?};
      let final_tree=Snapshot::read(final_held,0,&mut 0,&mut r.byte_limit())?;
      let content=read_json(&slot.file,"content.json")?;
      if effect["target"]!=final_tree.objects()||content["byte_count"]!=final_tree.bytes||(!content["sha256"].is_null()&&content["sha256"]!=final_tree.digest){return Err(E::IdentityChanged)}
      if r.operation=="mkdir"&&!final_tree.children.is_empty(){return Err(E::IdentityChanged)}
      if matches!(r.operation.as_str(),"move"|"trash"){source.absent()?;}
      let mut old=None;
      if r.operation=="write"&&!effect["source"].is_null(){let tree=Snapshot::read(Held::new(&slot.file,"old",false)?,0,&mut 0,&mut r.byte_limit())?;if tree.objects()!=effect["source"]||Some(&tree.digest)!=r.expected_sha256.as_ref(){return Err(E::IdentityChanged)}old=Some(tree);}
      if r.operation=="copy"{let tree=Snapshot::read(source.held(directory)?,0,&mut 0,&mut r.byte_limit())?;if tree.objects()!=effect["source"]||Some(&tree.digest)!=r.expected_sha256.as_ref(){return Err(E::IdentityChanged)}old=Some(tree);}
      let trash=if r.operation=="restore"{let original=Held::new(&operations.file,r.trash_operation_id.as_deref().ok_or(E::InvalidEntry)?,true)?;if effect["trash_slot"]!=platform::opaque(original.id){return Err(E::IdentityChanged)}platform::entry_absent(&original.file,&c("old")?)?;Some(original)}else{None};
      if flush{
        final_tree.flush()?;if r.operation!="copy"{if let Some(tree)=&old{tree.flush()?;}}if let Some(trash)=&trash{platform::sync_dir(&trash.file)?;}
        source.flush()?;if let Some(destination)=&destination{destination.flush()?;}
        for directory in [&slot.file,&operations.file,&private.file,&root.file]{platform::sync_dir(directory)?;}
      }
      root.check()?;private.check()?;operations.check()?;slot.check()?;source.check()?;if let Some(destination)=&destination{destination.check()?;}final_tree.check()?;
      let original_result=match json_digest(&slot.file,"result.json"){Ok(digest)=>Some(digest),Err(E::NotFound)=>None,Err(error)=>return Err(error)};
      Ok(json!({"schema_version":2,"request_sha256":json_digest(&slot.file,"request.json")?,"content_sha256":json_digest(&slot.file,"content.json")?,"effect_sha256":json_digest(&slot.file,"effect.json")?,"result_sha256":original_result,"receipt":content}))
    }
    struct Root {
        path: PathBuf,
        file: File,
        id: FileIdentity,
        _lease: ProjectLease,
        _ancestors:Vec<File>,
    }
    impl Root {
        fn open(lease: &Path, path: &Path, id: &str, expected: &str) -> Result<Self, E> {
            let lease = ProjectLease::acquire(lease, id).map_err(|_| E::InvalidRoot)?;
            let (file,ancestors) = platform::retained_root(path)?;
            if expected != platform::opaque(platform::identity(&file)?) {
                return Err(E::IdentityChanged);
            }
            let id = platform::identity(&file)?;
            Ok(Self {
                path: path.to_owned(),
                file,
                id,
                _lease: lease,
                _ancestors:ancestors,
            })
        }
        fn check(&self) -> Result<(), E> {
            if platform::identity(&platform::open_root(&self.path)?)? != self.id {
                return Err(E::IdentityChanged);
            }
            Ok(())
        }
        fn legacy_operation_exists(&self,id:&str)->Result<bool,E>{
            let private=match Held::new(&self.file,".onepix",true){Ok(value)=>value,Err(E::NotFound)=>return Ok(false),Err(error)=>return Err(error)};
            let old=match Held::new(&private.file,"workspace-operations",true){Ok(value)=>value,Err(E::NotFound)=>return Ok(false),Err(error)=>return Err(error)};
            platform::record_entry_exists(&old.file,&c(id)?)
        }
        fn evidence(&self, create: bool) -> Result<(Held, Held), E> {
            if create {
                match platform::create_dir_exclusive(&self.file, &c(".onepix")?) {
                    Ok(_) => platform::sync_dir(&self.file)?,
                    Err(E::Exists) => {}
                    Err(e) => return Err(e),
                }
            }
            let private = Held::new(&self.file, ".onepix", true)?;
            if create {
                match platform::create_dir_exclusive(&private.file, &c("workspace-operations-v2")?) {
                    Ok(dir) => {
                        write_json(
                            &dir,
                            "owner.json",
                            &json!({"schema_version":2,"root_identity":platform::opaque(self.id)}),
                        )?;
                        platform::sync_dir(&private.file)?
                    }
                    Err(E::Exists) => {}
                    Err(e) => return Err(e),
                }
            }
            let operations = Held::new(&private.file, "workspace-operations-v2", true)?;
            if read_json(&operations.file, "owner.json")?
                != json!({"schema_version":2,"root_identity":platform::opaque(self.id)})
            {
                return Err(E::IdentityChanged);
            }
            private.check()?;
            operations.check()?;
            self.check()?;
            Ok((private, operations))
        }
    }
    struct Prepared {
        request: Request,
        root: Root,
        private: Held,
        operations: Held,
        slot: Held,
        source: Option<Snapshot>,
        source_endpoint: Endpoint,
        destination: Option<Endpoint>,
        stage: Option<File>,
        stage_id: Option<FileIdentity>,
        stage_digest: Option<String>,
        stage_bytes: u64,
        ready: bool,
        trash_slot: Option<Held>,
    }
    impl Prepared {
        fn content_summary(&self) -> Value {
            result(
                &self.request,
                "committed",
                self.stage_digest
                    .as_deref()
                    .or_else(|| self.source.as_ref().map(|s| s.digest.as_str())),
                if self.stage_digest.is_some() {
                    self.stage_bytes
                } else {
                    self.source.as_ref().map_or(0, |s| s.bytes)
                },
            )
        }
        fn effect_binding(&self)->Result<Value,E>{
            let target=if let Some(stage)=&self.stage {
                let directory=self.request.operation=="mkdir"||self.request.source_kind.as_deref()==Some("directory");
                let snapshot=Snapshot::read(Held::new(&self.slot.file,"new",directory)?,0,&mut 0,&mut self.request.byte_limit())?;
                if platform::identity(stage)?!=snapshot.held.id{return Err(E::IdentityChanged)}
                snapshot.objects()
            }else{self.source.as_ref().ok_or(E::InvalidEntry)?.objects()};
            Ok(json!({"schema_version":2,"effect_started":true,"root":platform::opaque(self.root.id),"private":platform::opaque(self.private.id),"operations":platform::opaque(self.operations.id),"slot":platform::opaque(self.slot.id),"source_parent":self.source_endpoint.identities()?,"destination":self.destination.as_ref().map(Endpoint::identities).transpose()?,"source":self.source.as_ref().map(Snapshot::objects),"target":target,"trash_slot":self.trash_slot.as_ref().map(|slot|platform::opaque(slot.id)),"request_sha256":json_digest(&self.slot.file,"request.json")?,"content_sha256":json_digest(&self.slot.file,"content.json")?}))
        }
        fn seal_content(&self) -> Result<(), E> {
            write_json(&self.slot.file, "content.json", &self.content_summary())
        }
        fn check(&self) -> Result<(), E> {
            if self.stage_bytes > self.request.byte_limit()
                || self
                    .source
                    .as_ref()
                    .is_some_and(|s| s.bytes > self.request.byte_limit())
            {
                return Err(E::InvalidEntry);
            }
            self.root.check()?;
            self.private.check()?;
            self.operations.check()?;
            self.slot.check()?;
            self.source_endpoint.check()?;
            if let Some(d) = &self.destination {
                d.check()?;
                d.absent()?;
            }
            if let Some(t) = &self.trash_slot {
                t.check()?;
            }
            if let Some(s) = &self.source {
                s.check()?;
            } else {
                self.source_endpoint.absent()?;
            }
            if let Some(id) = self.stage_id {
                let directory = self.request.operation == "mkdir"
                    || self.request.source_kind.as_deref() == Some("directory");
                platform::revalidate_at(&self.slot.file, &c("new")?, id, directory)?;
                if self.ready {
                    let stage = Snapshot::read(
                        Held::new(&self.slot.file, "new", directory)?,
                        0,
                        &mut 0,
                        &mut self.request.byte_limit(),
                    )?;
                    if self
                        .stage_digest
                        .as_ref()
                        .is_some_and(|d| d != &stage.digest)
                        || stage.bytes != self.stage_bytes
                        || (self.request.operation == "mkdir" && !stage.children.is_empty())
                    {
                        return Err(E::IdentityChanged);
                    }
                }
            }
            Ok(())
        }
        fn finish(&mut self) -> Result<(), E> {
            let stage = self.stage.as_ref().ok_or(E::InvalidEntry)?;
            stage.sync_all().map_err(|_| E::Io)?;
            let reader = platform::open_regular_at(&self.slot.file, &c("new")?)?;
            if platform::identity(&reader)? != self.stage_id.ok_or(E::InvalidEntry)? {
                return Err(E::IdentityChanged);
            }
            let (d, n) = digest_file(&reader, self.request.byte_limit())?;
            if Some(n) != self.request.content_length
                || Some(&d) != self.request.content_sha256.as_ref()
            {
                return Err(E::InvalidEntry);
            }
            self.stage_digest = Some(d);
            self.stage_bytes = n;
            self.check()?;
            self.ready = true;
            self.seal_content()?;
            Ok(())
        }
        fn commit(&mut self) -> Value {
            if !self.ready {
                return result(&self.request, "denied", None, 0);
            }
            if self.check().is_err()
                || read_json(&self.slot.file, "content.json").ok().as_ref()
                    != Some(&self.content_summary())
            {
                return self.receipt("conflict");
            }
            let effect=match self.effect_binding(){Ok(value)=>value,Err(_)=>return result(&self.request,"retained",None,0)};
            if self.request.operation!="copy" && self.source.as_ref().is_some_and(|source|source.flush().is_err()){return result(&self.request,"retained",None,0);}
            // Durable uncertainty marker precedes the first user-visible syscall.
            if write_json(
                &self.slot.file,
                "effect.json",
                &effect,
            )
            .is_err()
            {
                return result(&self.request, "retained", None, 0);
            }
            let outcome = (|| -> Result<(), E> {
                let op = self.request.operation.as_str();
                if op == "write" && self.source.is_some() {
                    platform::rename_open_no_replace(
                        &self.source.as_ref().ok_or(E::InvalidEntry)?.held.file,
                        &self.source_endpoint.parent,
                        &self.source_endpoint.name,
                        &self.slot.file,
                        &c("old")?,
                    )?;
                    platform::sync_dir(&self.source_endpoint.parent)?;
                    platform::sync_dir(&self.slot.file)?;
                    let source = self.source.as_ref().unwrap();
                    platform::revalidate_at(&self.slot.file, &c("old")?, source.held.id, false)?;
                    if digest_file(&source.held.file, source.bytes)?
                        != (source.digest.clone(), source.bytes)
                    {
                        return Err(E::IdentityChanged);
                    }
                    self.root.check()?;
                    self.source_endpoint.check()?;
                }
                match op {
                    "write" | "mkdir" => platform::rename_open_no_replace(
                        self.stage.as_ref().ok_or(E::InvalidEntry)?,
                        &self.slot.file,
                        &c("new")?,
                        &self.source_endpoint.parent,
                        &self.source_endpoint.name,
                    )?,
                    "copy" => {
                        let d = self.destination.as_ref().unwrap();
                        platform::rename_open_no_replace(
                            self.stage.as_ref().ok_or(E::InvalidEntry)?,
                            &self.slot.file,
                            &c("new")?,
                            &d.parent,
                            &d.name,
                        )?;
                    }
                    "move" => {
                        let d = self.destination.as_ref().unwrap();
                        platform::rename_open_no_replace(
                            &self.source.as_ref().ok_or(E::InvalidEntry)?.held.file,
                            &self.source_endpoint.parent,
                            &self.source_endpoint.name,
                            &d.parent,
                            &d.name,
                        )?;
                    }
                    "trash" => platform::rename_open_no_replace(
                        &self.source.as_ref().ok_or(E::InvalidEntry)?.held.file,
                        &self.source_endpoint.parent,
                        &self.source_endpoint.name,
                        &self.slot.file,
                        &c("old")?,
                    )?,
                    "restore" => {
                        let d = self.destination.as_ref().unwrap();
                        let t = self.trash_slot.as_ref().unwrap();
                        platform::rename_open_no_replace(&self.source.as_ref().ok_or(E::InvalidEntry)?.held.file,&t.file, &c("old")?, &d.parent, &d.name)?;
                        platform::sync_dir(&t.file)?;
                    }
                    _ => return Err(E::InvalidEntry),
                }
                platform::sync_dir(&self.slot.file)?;
                self.source_endpoint.flush()?;
                platform::sync_dir(&self.operations.file)?;platform::sync_dir(&self.private.file)?;platform::sync_dir(&self.root.file)?;
                if let Some(d) = &self.destination {
                    d.flush()?;
                    d.check()?;
                }
                self.root.check()?;
                self.private.check()?;
                self.operations.check()?;
                self.slot.check()?;
                self.source_endpoint.check()?;
                let (parent, name, id, is_dir) = match op {
                    "trash" => (
                        &self.slot.file,
                        c("old")?,
                        self.source.as_ref().unwrap().held.id,
                        self.source.as_ref().unwrap().held.directory,
                    ),
                    "move" | "restore" => {
                        let d = self.destination.as_ref().unwrap();
                        (
                            &d.parent,
                            d.name.clone(),
                            self.source.as_ref().unwrap().held.id,
                            self.source.as_ref().unwrap().held.directory,
                        )
                    }
                    "copy" => {
                        let d = self.destination.as_ref().unwrap();
                        (
                            &d.parent,
                            d.name.clone(),
                            self.stage_id.unwrap(),
                            self.source.as_ref().unwrap().held.directory,
                        )
                    }
                    _ => (
                        &self.source_endpoint.parent,
                        self.source_endpoint.name.clone(),
                        self.stage_id.unwrap(),
                        op == "mkdir",
                    ),
                };
                platform::revalidate_at(parent, &name, id, is_dir)?;
                if matches!(op, "move" | "trash" | "restore") {
                    self.source
                        .as_ref()
                        .ok_or(E::InvalidEntry)?
                        .check_contents()?;
                }
                let final_snapshot = Snapshot::read(
                    Held::new(parent, name.to_str().map_err(|_| E::InvalidEntry)?, is_dir)?,
                    0,
                    &mut 0,
                    &mut self.request.byte_limit(),
                )?;
                if let Some(expected) = self
                    .stage_digest
                    .as_ref()
                    .or_else(|| self.source.as_ref().map(|s| &s.digest))
                {
                    if &final_snapshot.digest != expected {
                        return Err(E::IdentityChanged);
                    }
                } else if !final_snapshot.children.is_empty() {
                    return Err(E::IdentityChanged);
                }
                self.root.check()?;
                self.source_endpoint.check()?;
                if let Some(destination) = &self.destination {
                    destination.check()?;
                }
                verify_effect(&self.root,&self.private,&self.operations,&self.slot,&self.request,false)?;
                Ok(())
            })();
            self.receipt(if outcome.is_ok() {
                "committed"
            } else {
                "retained"
            })
        }
        fn receipt(&self, status: &str) -> Value {
            let value = result(
                &self.request,
                status,
                self.stage_digest
                    .as_deref()
                    .or_else(|| self.source.as_ref().map(|s| s.digest.as_str())),
                if self.stage_digest.is_some() {
                    self.stage_bytes
                } else {
                    self.source.as_ref().map_or(0, |s| s.bytes)
                },
            );
            if write_json(&self.slot.file, "result.json", &value).is_err() {
                return result(&self.request, "retained", None, 0);
            }
            value
        }
    }

    struct OriginalReconcile { root: Root, private: Held, operations: Held, slot: Held, request: Request }
    pub struct Workspace {
        lease: PathBuf,
        path: PathBuf,
        prepared: Option<Prepared>,
        reconciling: Option<OriginalReconcile>,
        terminal: bool,
    }
    impl Workspace {
        pub fn new(lease: &Path, path: &Path) -> Self {
            Self {
                lease: lease.to_owned(),
                path: path.to_owned(),
                prepared: None,
                reconciling: None,
                terminal: false,
            }
        }
        pub fn terminal(&self) -> bool {
            self.terminal
        }
        pub fn frame(&mut self, frame: Value) -> Value {
            let kind = frame
                .get("type")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            if self.terminal {
                return json!({"schema_version":2,"type":"error","code":"protocol"});
            }
            let response = match kind.as_str() {
                "prepare" => self.prepare(frame),
                "commit" | "complete_reconcile" | "chunk" | "end_content" | "keepalive" => self.bound(frame),
                "lookup" | "digest" | "reconcile" => self.read(frame),
                _ => Err(E::InvalidEntry),
            };
            match response {
                Ok(v) => {
                    self.terminal = v["type"] == "result" || v["type"] == "digest";
                    v
                }
                Err(_) => {
                    self.terminal = true;
                    json!({"schema_version":2,"type":"error","code":"denied"})
                }
            }
        }
        fn prepare(&mut self, frame: Value) -> Result<Value, E> {
            if self.prepared.is_some() || self.reconciling.is_some() {
                return Err(E::InvalidEntry);
            }
            let r: Request = serde_json::from_value(frame).map_err(|_| E::InvalidEntry)?;
            if r.max_bytes.is_some_and(|n| n > MAX_BYTES)
                || r.schema_version != 2
                || r.kind != "prepare"
                || !hex(&r.operation_id)
                || !hex(&r.binding_sha256)
                || !valid_path(&r.path)
                || r.destination.as_ref().is_some_and(|p| !valid_path(p))
                || r.expected_sha256.as_ref().is_some_and(|s| !hex(s))
                || !matches!(
                    r.operation.as_str(),
                    "write" | "mkdir" | "copy" | "move" | "trash" | "restore"
                )
                || r.source_kind
                    .as_ref()
                    .is_some_and(|s| s != "file" && s != "directory")
            {
                return Err(E::InvalidEntry);
            }
            let op = r.operation.as_str();
            let is_dir = r.source_kind.as_deref() == Some("directory");
            if matches!(op, "copy" | "move" | "restore") != r.destination.is_some()
                || (op != "restore" && r.trash_operation_id.is_some())
                || (op == "restore" && r.trash_operation_id.as_deref().is_none_or(|id| !hex(id)))
                || (op != "write"
                    && (r.text.is_some()
                        || r.content_length.is_some()
                        || r.content_sha256.is_some()))
                || (op == "write" && is_dir)
                || (op == "mkdir" && r.expected_sha256.is_some())
                || (matches!(op, "copy" | "move" | "trash" | "restore")
                    && r.expected_sha256.is_none())
                || r.destination.as_ref().is_some_and(|d| {
                    (d == &r.path && op != "restore") || d.starts_with(&format!("{}/", r.path))
                })
                || (op == "write"
                    && match &r.text {
                        Some(text) => {
                            text.len() > 262144
                                || text.len() as u64 > r.byte_limit()
                                || r.content_length.is_some()
                                || r.content_sha256.is_some()
                        }
                        None => {
                            r.content_length.is_none_or(|n| n > r.byte_limit())
                                || r.content_sha256.as_deref().is_none_or(|d| !hex(d))
                        }
                    })
            {
                return Err(E::InvalidEntry);
            }
            let root = Root::open(
                &self.lease,
                &self.path,
                &r.lease_id,
                &r.root_identity,
            )?;
            if root.legacy_operation_exists(&r.operation_id)?{return Ok(result(&r,"retained",None,0));}
            let (private, operations) = root.evidence(true)?;
            match Held::new(&operations.file, &r.operation_id, true) {
                Ok(slot) => {
                    let original: Request =
                        serde_json::from_value(read_json(&slot.file, "request.json")?)
                            .map_err(|_| E::InvalidEntry)?;
                    if original != r {
                        return Ok(result(&r, "conflict", None, 0));
                    }
                    let mut observed=read_result(&slot.file,&r);
                    if observed["status"]=="committed" {
                        if verify_effect(&root,&private,&operations,&slot,&r,false).is_err(){return Ok(result(&r,"retained",None,0))}
                        observed["status"]=json!("exact-effect-proof");
                    }
                    return Ok(observed);
                }
                Err(E::NotFound) => {}
                Err(e) => return Err(e),
            }
            let slot_file = platform::create_dir_exclusive(&operations.file, &c(&r.operation_id)?)?;
            write_json(
                &slot_file,
                "request.json",
                &serde_json::to_value(&r).map_err(|_| E::Io)?,
            )?;
            platform::sync_dir(&operations.file)?;
            let slot = Held::new(&operations.file, &r.operation_id, true)?;
            let original_request = r.clone();
            let outcome = (|| -> Result<Value, E> {
                let source_endpoint = Endpoint::open(
                    &root.file,
                    if r.operation == "restore" {
                        r.destination.as_deref().ok_or(E::InvalidEntry)?
                    } else {
                        &r.path
                    },
                )?;
                let destination = if let Some(d) = &r.destination {
                    let e = Endpoint::open(&root.file, d)?;
                    e.absent()?;
                    Some(e)
                } else {
                    None
                };
                let is_dir = r.source_kind.as_deref() == Some("directory");
                let op = r.operation.as_str();
                let mut trash_slot = None;
                let source = if op == "restore" {
                    let id = r.trash_operation_id.as_deref().ok_or(E::InvalidEntry)?;
                    let slot = Held::new(&operations.file, id, true)?;
                    let original: Request =
                        serde_json::from_value(read_json(&slot.file, "request.json")?)
                            .map_err(|_| E::InvalidEntry)?;
                    let mut receipt = read_result(&slot.file, &original);
                    if receipt["status"]!="committed" {
                        // Restore is a newly admitted effect. The original trash
                        // may have completed by explicit reconcile without rewriting its retained record.
                        if let Ok(proof)=read_json(&slot.file,"reconciled.json") {
                            if verify_effect(&root,&private,&operations,&slot,&original,false).is_ok_and(|exact|exact==proof){receipt=read_json(&slot.file,"content.json")?;}
                        }
                    }
                    if original.operation != "trash"
                        || original.path != r.path
                        || original.expected_sha256 != r.expected_sha256
                        || original.source_kind != r.source_kind
                        || original.root_identity != r.root_identity
                        || original.lease_id != r.lease_id
                        || receipt["status"] != "committed"
                    {
                        return Err(E::IdentityChanged);
                    }
                    let held = Held::mutation(&slot.file, "old", is_dir)?;
                    let snapshot = Snapshot::read(held, 0, &mut 0, &mut r.byte_limit())?;
                    trash_slot = Some(slot);
                    Some(snapshot)
                } else if r.expected_sha256.is_some() {
                    Some(Snapshot::read(
                        if matches!(op,"write"|"move"|"trash"){Held::mutation(&source_endpoint.parent,source_endpoint.name.to_str().map_err(|_|E::InvalidEntry)?,is_dir)?}else{source_endpoint.held(is_dir)?},
                        0,
                        &mut 0,
                        &mut r.byte_limit(),
                    )?)
                } else {
                    source_endpoint.absent()?;
                    None
                };
                if source
                    .as_ref()
                    .is_some_and(|s| Some(&s.digest) != r.expected_sha256.as_ref())
                {
                    return Err(E::IdentityChanged);
                }
                let mut stage = None;
                let mut stage_digest = None;
                let mut stage_bytes = 0;
                let mut ready = true;
                match op {
                    "write" => {
                        let mut f = platform::create_file_exclusive(&slot.file, &c("new")?)?;
                        if let Some(text) = &r.text {
                            f.write_all(text.as_bytes()).map_err(|_| E::Io)?;
                            f.sync_all().map_err(|_| E::Io)?;
                            stage_digest = Some(hash(text.as_bytes()));
                            stage_bytes = text.len() as u64;
                        } else {
                            ready = false;
                        }
                        stage = Some(f);
                    }
                    "mkdir" => {
                        stage = Some(platform::create_dir_exclusive(&slot.file, &c("new")?)?);
                    }
                    "copy" => {
                        let s = source.as_ref().ok_or(E::InvalidEntry)?;
                        stage = Some(s.copy_to(&slot.file, "new")?);
                        stage_digest = Some(s.digest.clone());
                        stage_bytes = s.bytes;
                    }
                    _ => {}
                }
                let stage_id = stage.as_ref().map(platform::identity).transpose()?;
                let p = Prepared {
                    request: r,
                    root,
                    private,
                    operations,
                    slot,
                    source,
                    source_endpoint,
                    destination,
                    stage,
                    stage_id,
                    stage_digest,
                    stage_bytes,
                    ready,
                    trash_slot,
                };
                p.check()?;
                if p.ready {
                    p.seal_content()?;
                }
                let reply = json!({"schema_version":2,"type":if ready{"prepared"}else{"content_ready"},"operation_id":p.request.operation_id,"binding_sha256":p.request.binding_sha256});
                self.prepared = Some(p);
                Ok(reply)
            })();
            match outcome {
                Err(E::Exists | E::NotFound | E::IdentityChanged) => {
                    let conflict = result(&original_request, "conflict", None, 0);
                    if write_json(&slot_file, "result.json", &conflict).is_err() {
                        return Ok(result(&original_request, "retained", None, 0));
                    }
                    Ok(conflict)
                }
                other => other,
            }
        }
        fn bound(&mut self, frame: Value) -> Result<Value, E> {
            let f: BoundFrame = serde_json::from_value(frame).map_err(|_| E::InvalidEntry)?;
            if let Some(original)=self.reconciling.as_ref(){
                if f.schema_version!=2 || f.operation_id!=original.request.operation_id || f.binding_sha256!=original.request.binding_sha256 || f.offset.is_some() || f.data_base64.is_some(){return Err(E::InvalidEntry)}
                if f.kind=="keepalive"{return Ok(Value::Null)}
                if f.kind!="complete_reconcile"{return Err(E::InvalidEntry)}
                let OriginalReconcile{root,private,operations,slot,request:r}=self.reconciling.take().ok_or(E::InvalidEntry)?;
                let completion=(||{
                    let proof=verify_effect(&root,&private,&operations,&slot,&r,true)?;
                    match read_json(&slot.file,"reconciled.json"){
                        Ok(existing) if existing==proof=>{let file=platform::open_regular_at(&slot.file,&c("reconciled.json")?)?;platform::sync_file(&file)?;platform::sync_dir(&slot.file)?;},
                        Err(E::NotFound)=>write_json(&slot.file,"reconciled.json",&proof)?,
                        _=>return Err(E::IdentityChanged),
                    }
                    verify_effect(&root,&private,&operations,&slot,&r,false)?;
                    root.check()?;private.check()?;operations.check()?;slot.check()?;
                    read_json(&slot.file,"content.json")
                })();
                return Ok(completion.unwrap_or_else(|_|result(&r,"retained",None,0)));
            }
            let p = self.prepared.as_mut().ok_or(E::InvalidEntry)?;
            if f.schema_version != 2
                || f.operation_id != p.request.operation_id
                || f.binding_sha256 != p.request.binding_sha256
            {
                return Err(E::InvalidEntry);
            }
            match f.kind.as_str() {
                "keepalive" => {
                    if !p.ready || f.offset.is_some() || f.data_base64.is_some() {
                        return Err(E::InvalidEntry);
                    }
                    // Exact prepared-ready admission is still in progress. A
                    // bound noop grants nothing and produces no evidence/ack.
                    Ok(Value::Null)
                }
                "commit" => {
                    if f.offset.is_some() || f.data_base64.is_some() {
                        return Err(E::InvalidEntry);
                    }
                    Ok(p.commit())
                }
                "chunk" => {
                    if p.ready || f.offset != Some(p.stage_bytes) {
                        return Err(E::InvalidEntry);
                    }
                    let encoded = f.data_base64.ok_or(E::InvalidEntry)?;
                    if encoded.len() > 349528 {
                        return Err(E::InvalidEntry);
                    }
                    let data = STANDARD.decode(encoded).map_err(|_| E::InvalidEntry)?;
                    if data.is_empty()
                        || data.len() > 262144
                        || p.stage_bytes + data.len() as u64
                            > p.request.content_length.ok_or(E::InvalidEntry)?
                    {
                        return Err(E::InvalidEntry);
                    }
                    p.check()?;
                    p.stage
                        .as_mut()
                        .ok_or(E::InvalidEntry)?
                        .write_all(&data)
                        .map_err(|_| E::Io)?;
                    p.stage_bytes += data.len() as u64;
                    Ok(
                        json!({"schema_version":2,"type":"chunk_received","operation_id":f.operation_id,"binding_sha256":f.binding_sha256,"offset":p.stage_bytes}),
                    )
                }
                "end_content" => {
                    if p.ready || f.offset.is_some() || f.data_base64.is_some() {
                        return Err(E::InvalidEntry);
                    }
                    p.finish()?;
                    Ok(
                        json!({"schema_version":2,"type":"prepared","operation_id":f.operation_id,"binding_sha256":f.binding_sha256}),
                    )
                }
                _ => Err(E::InvalidEntry),
            }
        }
        fn read(&mut self, frame: Value) -> Result<Value, E> {
            if self.prepared.is_some() || self.reconciling.is_some() {
                return Err(E::InvalidEntry);
            }
            if frame["type"] == "lookup" && frame.get("max_bytes").is_some() {
                return Err(E::InvalidEntry);
            }
            let f: ReadFrame = serde_json::from_value(frame).map_err(|_| E::InvalidEntry)?;
            if f.schema_version != 2 {
                return Err(E::InvalidEntry);
            }
            let root = Root::open(
                &self.lease,
                &self.path,
                &f.lease_id,
                &f.root_identity,
            )?;
            if f.kind == "digest" {
                if f.operation_id.is_some() || f.binding_sha256.is_some() {
                    return Err(E::InvalidEntry);
                }
                let path = f
                    .path
                    .as_deref()
                    .filter(|p| valid_path(p))
                    .ok_or(E::InvalidEntry)?;
                let kind = f.source_kind.as_deref().unwrap_or("file");
                if kind != "file" && kind != "directory" {
                    return Err(E::InvalidEntry);
                }
                let mut budget = f.max_bytes.filter(|bytes| *bytes <= MAX_BYTES).ok_or(E::InvalidEntry)?;
                let endpoint = Endpoint::open(&root.file, path)?;
                let s = Snapshot::read(
                    endpoint.held(kind == "directory")?,
                    0,
                    &mut 0,
                    &mut budget,
                )?;
                root.check()?;
                endpoint.check()?;
                s.check()?;
                return Ok(
                    json!({"schema_version":2,"type":"digest","sha256":s.digest,"byte_count":s.bytes}),
                );
            }
            let id = f
                .operation_id
                .as_deref()
                .filter(|s| hex(s))
                .ok_or(E::InvalidEntry)?;
            let binding = f
                .binding_sha256
                .as_deref()
                .filter(|s| hex(s))
                .ok_or(E::InvalidEntry)?;
            if f.path.is_some() || f.source_kind.is_some() || f.max_bytes.is_some() {
                return Err(E::InvalidEntry);
            }
            let missing = json!({"schema_version":2,"type":"result","operation_id":id,"binding_sha256":binding,"status":"missing","sha256":null,"byte_count":0});
            if root.legacy_operation_exists(id)?{let mut retained=missing;retained["status"]=json!("retained");return Ok(retained);}
            let (private, operations) = match root.evidence(false) {
                Ok(v) => v,
                Err(E::NotFound) => return Ok(missing),
                Err(e) => return Err(e),
            };
            let slot = match Held::new(&operations.file, id, true) {
                Ok(v) => v,
                Err(E::NotFound) => return Ok(missing),
                Err(e) => return Err(e),
            };
            let r: Request = serde_json::from_value(read_json(&slot.file, "request.json")?)
                .map_err(|_| E::InvalidEntry)?;
            if r.operation_id != id
                || r.binding_sha256 != binding
                || r.lease_id != f.lease_id
                || r.root_identity != f.root_identity
            {
                return Err(E::IdentityChanged);
            }
            let mut observed = read_result(&slot.file, &r);
            if f.kind=="reconcile" {
                // Read-only admission while holding the original namespace lease.
                // No flush or receipt is permitted until the bound completion frame.
                if verify_effect(&root,&private,&operations,&slot,&r,false).is_err(){return Ok(result(&r,"retained",None,0))}
                let ready=json!({"schema_version":2,"type":"reconcile_ready","operation_id":r.operation_id,"binding_sha256":r.binding_sha256});
                self.reconciling=Some(OriginalReconcile{root,private,operations,slot,request:r});
                return Ok(ready);
            } else if observed["status"]=="committed" {
                if verify_effect(&root,&private,&operations,&slot,&r,false).is_err(){return Ok(result(&r,"retained",None,0))}
                observed["status"]=json!("exact-effect-proof");
            } else if let Ok(proof)=read_json(&slot.file,"reconciled.json") {
                if verify_effect(&root,&private,&operations,&slot,&r,false).is_ok_and(|value|value==proof){observed=read_json(&slot.file,"content.json")?;observed["status"]=json!("exact-effect-proof");}
            }
            root.check()?;
            operations.check()?;
            slot.check()?;
            Ok(observed)
        }
    }
}
pub use implementation::Workspace;
