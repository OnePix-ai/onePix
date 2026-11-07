//! Descriptor-relative workspace mutations. The host must re-admit before commit.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;

pub const MAX_FRAME: usize = 2 * 1024 * 1024;
const MAX_BYTES: u64 = 1024 * 1024 * 1024;
const INLINE_TEXT_LIMIT: usize = 262144;

/// Partition private operation evidence by the complete attested root identity.
pub fn operations_namespace(root_identity: &str) -> String {
    use sha2::{Digest, Sha256};
    format!("workspace-operations-v3-{:x}", Sha256::digest(root_identity.as_bytes()))
}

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
    #[serde(default)]
    history_owner: Option<HistoryOwner>,
    #[serde(default)]
    trial_setup: Option<SetupDescriptor>,
    #[serde(default)]
    trial_setup_guard: Option<SetupGuard>,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct HistoryOwner {
    session_id: String,
    task_id: String,
    action_id: String,
    command_sha256: String,
}
impl HistoryOwner {
    fn valid(&self) -> bool {
        [&self.session_id, &self.task_id, &self.action_id].iter().all(|v| !v.is_empty() && v.len() <= 128 && !v.chars().any(char::is_control)) && hex(&self.command_sha256)
    }
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct HistoryWitness {
    schema_version: u32,
    custody_root_identity: String,
    custody_namespace_identity: String,
    record_identity: String,
    record_sha256: String,
    operation_id: String,
    binding_sha256: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct HistoryEntry {
    operation_id: String,
    binding_sha256: String,
    owner: HistoryOwner,
    witness: HistoryWitness,
    current_trash: bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct HistoryFrame {
    schema_version: u32,
    #[serde(rename = "type")]
    kind: String,
    lease_id: String,
    root_identity: String,
    entries: Vec<HistoryEntry>,
}
#[derive(Clone,Debug,Deserialize,Serialize,PartialEq,Eq)]
#[serde(deny_unknown_fields)]
struct SetupDescriptor {
    schema_version:u32,kind:String,owner:HistoryOwner,trial_id:String,original_owner_digest:String,
    trial_action_id:String,trial_operation_id:String,candidate_sha256:String,page_sha256:String,path:String,
}
impl SetupDescriptor {
    fn valid(&self)->bool{
        self.schema_version==1&&self.kind=="trial-directory-setup"&&self.owner.valid()&&valid_path(&self.path)
            && [&self.trial_id,&self.trial_action_id,&self.trial_operation_id].iter().all(|id|!id.is_empty()&&id.len()<=128&&!id.chars().any(char::is_control))
            && [&self.original_owner_digest,&self.candidate_sha256,&self.page_sha256].iter().all(|value|hex(value))
    }
}
#[derive(Clone,Debug,Deserialize,Serialize,PartialEq,Eq)]
#[serde(deny_unknown_fields)]
struct SetupWitness {
    schema_version:u32,kind:String,custody:HistoryWitness,root_identity:String,path:String,
    target_identity:String,parents:Vec<String>,parent_identity:String,
}
#[derive(Clone,Debug,Deserialize,Serialize,PartialEq,Eq)]
#[serde(deny_unknown_fields)]
struct SetupGuard { schema_version:u32,kind:String,setup:SetupDescriptor,witness:SetupWitness }
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SetupFrame {schema_version:u32,#[serde(rename="type")]kind:String,lease_id:String,root_identity:String,guard:SetupGuard}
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
        Some("observe_workspace_history") => { let _: HistoryFrame = serde_json::from_slice(bytes)?; }
        Some("observe_trial_setup") => { let _: SetupFrame = serde_json::from_slice(bytes)?; }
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
    // Deterministic test-only observation points. No wire field, environment flag,
    // runtime grant or production callback can install these hooks.
    #[cfg(all(test,unix))]
    mod history_test_sync {
        use std::cell::RefCell;
        #[derive(Debug)]
        pub(super) enum Point {
            BeforeTailControls,
            BeforeGuardedSyscall{boundary:&'static str},
            SetupControlBudget{phase:&'static str,remaining:usize},
            AfterEntry{index:usize},
            UnmeteredRead{name:String,length:usize},
            BoundedRead{name:String,length:usize},
            BoundedRejected{name:String,length:u64},
        }
        thread_local! { static HOOK:RefCell<Option<Box<dyn FnMut(Point)>>> = RefCell::new(None); }
        pub(super) struct Installed;
        impl Drop for Installed { fn drop(&mut self){HOOK.with(|cell|{cell.borrow_mut().take();});} }
        pub(super) fn install(hook:impl FnMut(Point)+'static)->Installed {
            HOOK.with(|cell|{assert!(cell.borrow().is_none());*cell.borrow_mut()=Some(Box::new(hook));});Installed
        }
        pub(super) fn fire(point:Point){
            // Taking the callback permits an actual nested alias Workspace mutation.
            // Its own reads are outside the observed history request and are not counted.
            let hook=HOOK.with(|cell|cell.borrow_mut().take());
            if let Some(mut hook)=hook{hook(point);HOOK.with(|cell|*cell.borrow_mut()=Some(hook));}
        }
    }
    fn read_json(parent: &File, name: &str) -> Result<Value, E> {
        let mut f = platform::open_regular_at(parent, &c(name)?)?;
        let mut bytes = vec![];
        (&mut f)
            .take(MAX_FRAME as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| E::Io)?;
        #[cfg(all(test,unix))]
        history_test_sync::fire(history_test_sync::Point::UnmeteredRead{name:name.into(),length:bytes.len()});
        if bytes.len() > MAX_FRAME {
            return Err(E::InvalidEntry);
        }
        serde_json::from_slice(&bytes).map_err(|_| E::InvalidEntry)
    }
    fn read_result_with_controls(parent:&File,request:&Request,controls:&mut impl EffectControlReader)->Value{
        let retained = || result(request, "retained", None, 0);
        let Ok(value) = controls.json(parent, "result.json") else {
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
                || controls.json(parent, "content.json").ok().as_ref() != Some(&value)
            {
                return retained();
            }
        }
        value
    }
    fn json_digest(parent:&File,name:&str)->Result<String,E>{
      let mut file=platform::open_regular_at(parent,&c(name)?)?;let mut bytes=Vec::new();Read::by_ref(&mut file).take(MAX_FRAME as u64+1).read_to_end(&mut bytes).map_err(|_|E::Io)?;
      #[cfg(all(test,unix))]
      history_test_sync::fire(history_test_sync::Point::UnmeteredRead{name:name.into(),length:bytes.len()});
      if bytes.len()>MAX_FRAME{return Err(E::InvalidEntry)}Ok(hash(&bytes))
    }
    trait EffectControlReader {
        fn json(&mut self,parent:&File,name:&str)->Result<Value,E>;
        fn digest(&mut self,parent:&File,name:&str)->Result<String,E>;
    }
    // Setup and restored inline-write controls share their caller's bounded meter.
    // The text payload remains a separate read with its existing inline limit.
    struct OriginalControls<'a>{setup:bool,budget:&'a mut usize}
    impl EffectControlReader for OriginalControls<'_>{
        fn json(&mut self,parent:&File,name:&str)->Result<Value,E>{
            if self.setup||name=="request.json"{serde_json::from_slice(&workspace_history::bounded_control(parent,name,self.budget)?.0).map_err(|_|E::InvalidEntry)}else{read_json(parent,name)}
        }
        fn digest(&mut self,parent:&File,name:&str)->Result<String,E>{
            if self.setup||name=="request.json"{Ok(workspace_history::bounded_control(parent,name,self.budget)?.1)}else{json_digest(parent,name)}
        }
    }
    fn original_json(parent:&File,name:&str,r:&Request,budget:&mut usize)->Result<Value,E>{
        OriginalControls{setup:workspace_history::directory_setup::eligible(r)||r.text.is_some(),budget}.json(parent,name)
    }
    fn original_result(parent:&File,r:&Request,budget:&mut usize)->Value{
        read_result_with_controls(parent,r,&mut OriginalControls{setup:workspace_history::directory_setup::eligible(r)||r.text.is_some(),budget})
    }
    fn original_effect(root:&Root,private:&Held,operations:&Held,slot:&Held,r:&Request,flush:bool,budget:&mut usize)->Result<Value,E>{
        verify_effect_with_controls(root,private,operations,slot,r,flush,&mut OriginalControls{setup:workspace_history::directory_setup::eligible(r)||r.text.is_some(),budget})
    }
    fn verify_effect_with_controls(root:&Root,private:&Held,operations:&Held,slot:&Held,r:&Request,flush:bool,controls:&mut impl EffectControlReader)->Result<Value,E>{
      let effect=controls.json(&slot.file,"effect.json")?;
      let source=Endpoint::open(&root.file,if r.operation=="restore"{r.destination.as_deref().ok_or(E::InvalidEntry)?}else{&r.path})?;
      let destination=r.destination.as_ref().map(|path|Endpoint::open(&root.file,path)).transpose()?;
      if effect["root"]!=platform::opaque(root.id)||effect["private"]!=platform::opaque(private.id)||effect["operations"]!=platform::opaque(operations.id)||effect["slot"]!=platform::opaque(slot.id)||effect["source_parent"]!=source.identities()?||effect["destination"]!=destination.as_ref().map(Endpoint::identities).transpose()?.unwrap_or(Value::Null)||effect["request_sha256"]!=controls.digest(&slot.file,"request.json")?||effect["content_sha256"]!=controls.digest(&slot.file,"content.json")?{return Err(E::IdentityChanged)}
      let directory=r.operation=="mkdir"||r.source_kind.as_deref()==Some("directory");
      let final_held=match r.operation.as_str(){"trash"=>Held::new(&slot.file,"old",directory)?,"copy"|"move"|"restore"=>destination.as_ref().ok_or(E::InvalidEntry)?.held(directory)?,_=>source.held(directory)?};
      let final_tree=Snapshot::read(final_held,0,&mut 0,&mut r.byte_limit())?;
      let content=controls.json(&slot.file,"content.json")?;
      // Reconcile can examine an effect without a committed result.json. Its
      // content authority must still bind the restored request's actual text.
      if let Some(text)=&r.text {
        if content!=result(r,"committed",Some(&hash(text.as_bytes())),text.len() as u64){return Err(E::IdentityChanged)}
      }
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
      let original_result=match controls.digest(&slot.file,"result.json"){Ok(digest)=>Some(digest),Err(E::NotFound)=>None,Err(error)=>return Err(error)};
      Ok(json!({"schema_version":2,"request_sha256":controls.digest(&slot.file,"request.json")?,"content_sha256":controls.digest(&slot.file,"content.json")?,"effect_sha256":controls.digest(&slot.file,"effect.json")?,"result_sha256":original_result,"receipt":content}))
    }
    struct Root {
        path: PathBuf,
        file: File,
        id: FileIdentity,
        _lease: ProjectLease,
        lease_id: String,
        _ancestors:Vec<File>,
        protected: workspace_history::Protection,
    }
    impl Root {
        fn open(lease: &Path, path: &Path, id: &str, expected: &str) -> Result<Self, E> {
            Self::open_mode(lease, path, id, expected, false)
        }
        fn open_mode(lease: &Path, path: &Path, id: &str, expected: &str, existing_only: bool) -> Result<Self, E> {
            let lease_id=id.to_owned();
            let protected = workspace_history::Protection::open(lease)?;
            let lease = if existing_only { ProjectLease::acquire_existing(lease, id) } else { ProjectLease::acquire(lease, id) }.map_err(|_| E::InvalidRoot)?;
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
                lease_id,
                _ancestors:ancestors,
                protected,
            })
        }
        fn check(&self) -> Result<(), E> {
            self._lease.verify().map_err(|_| E::IdentityChanged)?;
            self.protected.check()?;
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
        fn evidence_with_controls(&self,create:bool,controls:&mut impl EffectControlReader)->Result<(Held,Held),E>{
            let root_identity = platform::opaque(self.id);
            let namespace = operations_namespace(&root_identity);
            if create {
                match platform::create_dir_exclusive(&self.file, &c(".onepix")?) {
                    Ok(_) => platform::sync_dir(&self.file)?,
                    Err(E::Exists) => {}
                    Err(e) => return Err(e),
                }
            }
            let private = Held::new(&self.file, ".onepix", true)?;
            if create {
                match platform::create_dir_exclusive(&private.file, &c(&namespace)?) {
                    Ok(dir) => {
                        write_json(
                            &dir,
                            "owner.json",
                            &json!({"schema_version":3,"root_identity":root_identity}),
                        )?;
                        platform::sync_dir(&private.file)?
                    }
                    Err(E::Exists) => {}
                    Err(e) => return Err(e),
                }
            }
            let operations = Held::new(&private.file, &namespace, true)?;
            if controls.json(&operations.file, "owner.json")?
                != json!({"schema_version":3,"root_identity":root_identity})
            {
                return Err(E::IdentityChanged);
            }
            private.check()?;
            operations.check()?;
            self.check()?;
            Ok((private, operations))
        }
    }
    /// Private native custody; neither filenames nor record bodies are caller capabilities.
    mod workspace_history {
        use super::*;
        const NAMESPACE: &str = ".onepix-workspace-completions-v1";
        const CONTROL_LIMIT: usize = 65536;
        const READ_BUDGET: usize = 16 * 1024 * 1024;

        pub(super) struct Protection { chain: Vec<(PathBuf, File, FileIdentity)> }
        impl Protection {
            pub(super) fn open(path: &Path) -> Result<Self,E> {
                if !path.is_absolute() { return Err(E::InvalidRoot); }
                let mut chain=Vec::new();
                for ancestor in path.ancestors().filter(|p| p.is_absolute()) {
                    let file=platform::open_root(ancestor)?;
                    let id=platform::identity(&file)?;
                    chain.push((ancestor.to_path_buf(),file,id));
                }
                if chain.is_empty() || chain.len()>256 { return Err(E::InvalidRoot); }
                Ok(Self{chain})
            }
            pub(super) fn check(&self)->Result<(),E>{
                for (path,file,id) in &self.chain {
                    if platform::identity(file)? != *id || platform::identity(&platform::open_root(path)?)? != *id { return Err(E::IdentityChanged); }
                }
                Ok(())
            }
            pub(super) fn admit(&self,root:&Root,r:&Request)->Result<(),E>{
                self.check()?;
                let protected=self.chain[0].2;
                // Canonical path ancestry is opened nofollow and compared by held identity.
                for ancestor in root.path.ancestors().filter(|p|p.is_absolute()) {
                    if platform::identity(&platform::open_root(ancestor)?)?==protected { return Err(E::InvalidEntry); }
                }
                for path in std::iter::once(r.path.as_str()).chain(r.destination.as_deref()) {
                    let mut parts=path.split('/').collect::<Vec<_>>();
                    let leaf=parts.pop().ok_or(E::InvalidEntry)?;
                    let mut parent=root.file.try_clone().map_err(|_|E::Io)?;
                    let mut prefix=Vec::new();let mut complete=true;
                    for part in parts {
                        match Held::new(&parent,part,true) {
                            Ok(held)=>{
                                if held.id==protected{return Err(E::InvalidEntry);}
                                parent=held.file.try_clone().map_err(|_|E::Io)?;prefix.push(held);
                            },
                            // A verified ordinary missing/stale prefix must still reach the
                            // original operation slot's create-once conflict recording path.
                            Err(E::NotFound|E::IdentityChanged)=>{complete=false;break;},
                            Err(error)=>return Err(error),
                        }
                    }
                    if complete {
                        // Check a final directory before recursive snapshot/copy or mutation.
                        match Held::new(&parent,leaf,true) {
                            Ok(directory) if self.chain.iter().any(|(_,_,id)|*id==directory.id)=>return Err(E::InvalidEntry),
                            Ok(_) | Err(E::NotFound) | Err(E::IdentityChanged)=>{},
                            Err(error)=>return Err(error),
                        }
                    }
                    for held in prefix{held.check()?;}
                }
                self.check()
            }
        }
        #[derive(Clone,Debug,Deserialize,Serialize,PartialEq,Eq)]
        #[serde(deny_unknown_fields)]
        struct Control { name:String, identity:String, sha256:String }
        #[derive(Clone,Debug,Deserialize,Serialize,PartialEq,Eq)]
        #[serde(deny_unknown_fields)]
        struct Parents { parents:Vec<String>, parent:String }
        #[derive(Clone,Debug,Deserialize,Serialize,PartialEq,Eq)]
        #[serde(deny_unknown_fields)]
        struct FileObject { identity:String, children:Vec<()> }
        #[derive(Clone,Debug,Deserialize,Serialize,PartialEq,Eq)]
        #[serde(deny_unknown_fields)]
        struct HistoricalEffect {
            schema_version:u32,effect_started:bool,root:String,private:String,operations:String,slot:String,
            source_parent:Parents,destination:Option<Parents>,source:FileObject,target:FileObject,
            trash_slot:Option<String>,request_sha256:String,content_sha256:String,
        }
        #[derive(Clone,Debug,Deserialize,Serialize,PartialEq,Eq)]
        #[serde(deny_unknown_fields)]
        struct Intent {
            schema_version:u32,kind:String,request:Request,effect:HistoricalEffect,receipt:Value,controls:Vec<Control>,
        }
        #[derive(Clone,Debug,Deserialize,Serialize,PartialEq,Eq)]
        #[serde(deny_unknown_fields)]
        struct Record {
            schema_version:u32, kind:String, origin:String,
            lease_id:String, root_identity:String, operation_id:String, binding_sha256:String,
            owner:HistoryOwner, operation:String, path:String, destination:Option<String>, trash_operation_id:Option<String>,
            private_identity:String, operations_identity:String, slot_identity:String,
            source_identity:String, target_identity:String, effect:HistoricalEffect, receipt:Value, controls:Vec<Control>, intent:Control,
        }
        pub(super) fn eligible(r:&Request)->bool { matches!(r.operation.as_str(),"move"|"trash"|"restore") && r.source_kind.as_deref()!=Some("directory") }
        fn name(r:&Request)->String { format!("{}.json",hash(&serde_json::to_vec(&(&r.lease_id,&r.root_identity,&r.operation_id,&r.binding_sha256)).expect("string tuple"))) }
        fn intent_name(r:&Request)->String { format!("{}.intent.json",name(r).trim_end_matches(".json")) }
        fn bytes(parent:&File,name:&str,budget:&mut usize)->Result<(Vec<u8>,Control),E>{
            limited_bytes(parent,name,budget,CONTROL_LIMIT)
        }
        fn limited_bytes(parent:&File,name:&str,budget:&mut usize,limit:usize)->Result<(Vec<u8>,Control),E>{
            let held=Held::new(parent,name,false)?;
            let mut file=held.file.try_clone().map_err(|_|E::Io)?;
            let length=file.metadata().map_err(|_|E::Io)?.len();
            if length>limit as u64 || length>*budget as u64 {
                #[cfg(all(test,unix))]
                history_test_sync::fire(history_test_sync::Point::BoundedRejected{name:name.into(),length});
                return Err(E::InvalidEntry);
            }
            let mut raw=Vec::new();let read=Read::by_ref(&mut file).take(length).read_to_end(&mut raw);
            // Charge every byte read, including a truncated failed control. Metadata and
            // held identity checks avoid reading a limit+1 sentinel outside the budget.
            *budget-=raw.len();
            #[cfg(all(test,unix))]
            history_test_sync::fire(history_test_sync::Point::BoundedRead{name:name.into(),length:raw.len()});
            read.map_err(|_|E::Io)?;
            if raw.len() as u64!=length || file.metadata().map_err(|_|E::Io)?.len()!=length{return Err(E::IdentityChanged);}
            held.check()?;platform::verify_regular(&file)?;
            let control=Control{name:name.into(),identity:platform::opaque(held.id),sha256:hash(&raw)};
            Ok((raw,control))
        }
        pub(super) fn bounded_control(parent:&File,name:&str,budget:&mut usize)->Result<(Vec<u8>,String),E>{
            let (raw,control)=bytes(parent,name,budget)?;Ok((raw,control.sha256))
        }
        #[derive(Deserialize,Serialize)]
        #[serde(deny_unknown_fields)]
        struct SavedText {sha256:String,byte_count:u64}
        #[derive(Deserialize,Serialize)]
        #[serde(deny_unknown_fields)]
        struct RequestControl {schema_version:u32,kind:String,request:Request,text_payload:Option<SavedText>}
        fn decode_request_control(raw:&[u8])->Result<RequestControl,E>{
            let control:RequestControl=serde_json::from_slice(raw).map_err(|_|E::InvalidEntry)?;
            let r=&control.request;
            if control.schema_version!=1||control.kind!="workspace-request-control"||r.schema_version!=2||r.kind!="prepare"||r.text.is_some()||!hex(&r.operation_id)||!hex(&r.binding_sha256)||!valid_path(&r.path)||!matches!(r.operation.as_str(),"write"|"mkdir"|"copy"|"move"|"trash"|"restore"){return Err(E::InvalidEntry);}
            directory_setup::validate_request(r)?;
            if let Some(text)=&control.text_payload{
                if r.operation!="write"||r.source_kind.as_deref().is_some_and(|kind|kind!="file")||r.destination.is_some()||r.trash_operation_id.is_some()||r.trial_setup.is_some()||r.content_length.is_some()||r.content_sha256.is_some()||text.byte_count>INLINE_TEXT_LIMIT as u64||text.byte_count>r.byte_limit()||!hex(&text.sha256){return Err(E::InvalidEntry);}
            }else if r.operation=="write"&&(r.content_length.is_none_or(|n|n>r.byte_limit())||r.content_sha256.as_deref().is_none_or(|digest|!hex(digest))){return Err(E::InvalidEntry);}
            Ok(control)
        }
        // File/directory history requests cannot carry write text. Decode the same
        // bounded control without adding a payload read to any history proof path.
        fn control_request(raw:&[u8])->Result<Request,E>{
            let control=decode_request_control(raw)?;
            if control.text_payload.is_some(){return Err(E::InvalidEntry);}Ok(control.request)
        }
        pub(super) fn write_request(parent:&File,r:&Request)->Result<(),E>{
            let mut request=r.clone();let text=request.text.take();
            let text_payload=text.as_ref().map(|text|SavedText{sha256:hash(text.as_bytes()),byte_count:text.len() as u64});
            let control=RequestControl{schema_version:1,kind:"workspace-request-control".into(),request,text_payload};
            let value=serde_json::to_value(&control).map_err(|_|E::Io)?;let encoded=serde_json::to_vec(&value).map_err(|_|E::Io)?;
            if encoded.len()>CONTROL_LIMIT{return Err(E::InvalidEntry);}decode_request_control(&encoded)?;
            if let Some(text)=text{
                let mut payload=platform::create_file_exclusive(parent,&c("request-text")?)?;
                payload.write_all(text.as_bytes()).map_err(|_|E::Io)?;platform::sync_file(&payload)?;
            }
            write_json(parent,"request.json",&value)
        }
        // Every request control is bounded BEFORE decoding; no receipt shape, namespace
        // hint or flag can widen it. Only verified ordinary-write structure admits the
        // separately named text payload, with its own existing inline-text byte limit.
        pub(super) fn saved_request(parent:&File,budget:&mut usize)->Result<Request,E>{
            let (raw,original)=bytes(parent,"request.json",budget)?;
            let control=decode_request_control(&raw)?;let mut request=control.request;
            if let Some(text)=control.text_payload{
                let (raw,payload)=limited_bytes(parent,"request-text",budget,text.byte_count as usize)?;
                if raw.len() as u64!=text.byte_count||payload.sha256!=text.sha256{return Err(E::IdentityChanged);}
                request.text=Some(String::from_utf8(raw).map_err(|_|E::InvalidEntry)?);
                // A real precondition conflict has no sealed content. This restores
                // only the authenticated request; committed/effect readers below
                // independently require the exact sealed content before promotion.
                if bytes(parent,"request.json",budget)?.1!=original{return Err(E::IdentityChanged);}
            }
            Ok(request)
        }
        struct HistoricalEffectControls<'a>{budget:&'a mut usize}
        impl EffectControlReader for HistoricalEffectControls<'_> {
            fn json(&mut self,parent:&File,name:&str)->Result<Value,E>{
                serde_json::from_slice(&bytes(parent,name,self.budget)?.0).map_err(|_|E::InvalidEntry)
            }
            fn digest(&mut self,parent:&File,name:&str)->Result<String,E>{Ok(bytes(parent,name,self.budget)?.1.sha256)}
        }
        // History admission is existing-only and shares its request's meter with every
        // later control read. Ordinary Root::evidence create/live semantics stay separate.
        fn evidence(root:&Root,budget:&mut usize)->Result<(Held,Held,Control),E>{
            let private=Held::new(&root.file,".onepix",true)?;
            let root_identity=platform::opaque(root.id);
            let operations=Held::new(&private.file,&operations_namespace(&root_identity),true)?;
            let (raw,owner)=bytes(&operations.file,"owner.json",budget)?;
            if serde_json::from_slice::<Value>(&raw).map_err(|_|E::InvalidEntry)?
                !=json!({"schema_version":3,"root_identity":root_identity}){return Err(E::IdentityChanged);}
            private.check()?;operations.check()?;root.check()?;
            Ok((private,operations,owner))
        }
        fn namespace(root:&Root,create:bool)->Result<Held,E>{
            root.check()?;
            let lease=root._lease.root_file();
            if create {
                match platform::create_dir_exclusive(lease,&c(NAMESPACE)?) {
                    Ok(_)=>{}, Err(E::Exists)=>{}, Err(error)=>return Err(error),
                }
                // Also seal an existing namespace left by an interrupted creator.
                platform::sync_dir(lease)?;
            }
            Held::new(lease,NAMESPACE,true)
        }
        fn intent_value(root:&Root,private:&Held,operations:&Held,slot:&Held,r:&Request,expected_effect:&Value,expected_receipt:&Value,budget:&mut usize)->Result<Intent,E>{
            let mut bodies=Vec::new();let mut controls=Vec::new();
            for name in ["request.json","content.json","effect.json"]{let (raw,control)=bytes(&slot.file,name,budget)?;bodies.push(raw);controls.push(control);}
            let request=control_request(&bodies[0])?;
            let receipt:Value=serde_json::from_slice(&bodies[1]).map_err(|_|E::InvalidEntry)?;
            let effect:HistoricalEffect=serde_json::from_slice(&bodies[2]).map_err(|_|E::InvalidEntry)?;
            if request!=*r||!eligible(r)||r.history_owner.as_ref().is_none_or(|owner|!owner.valid())||receipt!=*expected_receipt||serde_json::to_value(&effect).map_err(|_|E::Io)?!=*expected_effect||effect.schema_version!=2||!effect.effect_started||effect.root!=platform::opaque(root.id)||effect.private!=platform::opaque(private.id)||effect.operations!=platform::opaque(operations.id)||effect.slot!=platform::opaque(slot.id)||effect.request_sha256!=controls[0].sha256||effect.content_sha256!=controls[1].sha256||!effect.source.children.is_empty()||!effect.target.children.is_empty()||effect.source.identity!=effect.target.identity||effect.source_parent.parents.len()>32||effect.destination.as_ref().is_some_and(|p|p.parents.len()>32){return Err(E::IdentityChanged);}
            Ok(Intent{schema_version:1,kind:"workspace-original-intent-v1".into(),request,effect,receipt,controls})
        }
        /// Native admission/uncertainty only. This record is NEVER completion or a read-time grant.
        pub(super) fn begin(root:&Root,private:&Held,operations:&Held,slot:&Held,r:&Request,expected_effect:&Value,expected_receipt:&Value)->Result<(),E>{
            if !eligible(r){return Ok(());}
            root.protected.admit(root,r)?;let ns=namespace(root,true)?;let mut budget=READ_BUDGET;
            let intent=intent_value(root,private,operations,slot,r,expected_effect,expected_receipt,&mut budget)?;
            let value=serde_json::to_value(&intent).map_err(|_|E::Io)?;
            if serde_json::to_vec(&value).map_err(|_|E::Io)?.len()>CONTROL_LIMIT{return Err(E::InvalidEntry);}
            // No overwrite/retry/backfill: prepare already refuses a second effect for this slot.
            write_json(&ns.file,&intent_name(r),&value)?;
            let (raw,_)=bytes(&ns.file,&intent_name(r),&mut budget)?;
            if serde_json::from_slice::<Intent>(&raw).map_err(|_|E::InvalidEntry)?!=intent{return Err(E::IdentityChanged);}
            for expected in &intent.controls{if bytes(&slot.file,&expected.name,&mut budget)?.1!=*expected{return Err(E::IdentityChanged);}}
            root.check()?;ns.check()?;slot.check()?;Ok(())
        }
        fn original_intent(root:&Root,private:&Held,operations:&Held,slot:&Held,r:&Request,ns:&Held,budget:&mut usize)->Result<(Intent,Control),E>{
            let (raw,control)=bytes(&ns.file,&intent_name(r),budget)?;
            let original:Intent=serde_json::from_slice(&raw).map_err(|_|E::InvalidEntry)?;
            if original.schema_version!=1||original.kind!="workspace-original-intent-v1"||original.request!=*r{return Err(E::IdentityChanged);}
            let effect=serde_json::to_value(&original.effect).map_err(|_|E::Io)?;
            if intent_value(root,private,operations,slot,r,&effect,&original.receipt,budget)?!=original{return Err(E::IdentityChanged);}
            Ok((original,control))
        }
        pub(super) fn admit_reconcile(root:&Root,private:&Held,operations:&Held,slot:&Held,r:&Request)->Result<(),E>{
            if !eligible(r){return Ok(());}
            // Existing only: even an explicitly admitted recovery cannot manufacture original intent.
            let ns=namespace(root,false)?;let mut budget=READ_BUDGET;
            original_intent(root,private,operations,slot,r,&ns,&mut budget)?;root.check()?;ns.check()
        }
        fn record(root:&Root,private:&Held,operations:&Held,slot:&Held,r:&Request,recovered:bool,budget:&mut usize)->Result<Record,E>{
            let owner=r.history_owner.clone().filter(HistoryOwner::valid).ok_or(E::InvalidEntry)?;
            if !eligible(r) { return Err(E::InvalidEntry); }
            let ns=namespace(root,false)?;
            let (original,intent)=original_intent(root,private,operations,slot,r,&ns,budget)?;
            let mut controls=Vec::new();let mut bodies=Vec::new();
            for name in ["request.json","content.json","effect.json"] { let (raw,control)=bytes(&slot.file,name,budget)?;bodies.push(raw);controls.push(control); }
            match bytes(&slot.file,"result.json",budget) { Ok((_,entry))=>controls.push(entry), Err(E::NotFound) if recovered=>{}, Err(error)=>return Err(error) }
            if recovered { controls.push(bytes(&slot.file,"reconciled.json",budget)?.1); }
            let saved=control_request(&bodies[0])?;
            let effect_value:Value=serde_json::from_slice(&bodies[2]).map_err(|_|E::InvalidEntry)?;
            let effect:HistoricalEffect=serde_json::from_slice(&bodies[2]).map_err(|_|E::InvalidEntry)?;
            let receipt:Value=serde_json::from_slice(&bodies[1]).map_err(|_|E::InvalidEntry)?;
            let source=effect_value["source"]["identity"].as_str().ok_or(E::InvalidEntry)?.to_owned();
            let target=effect_value["target"]["identity"].as_str().ok_or(E::InvalidEntry)?.to_owned();
            if saved!=*r || effect!=original.effect || receipt!=original.receipt || effect_value["source"]["children"]!=json!([]) || effect_value["target"]["children"]!=json!([]) || source!=target || effect_value["root"]!=r.root_identity || effect_value["private"]!=platform::opaque(private.id) || effect_value["operations"]!=platform::opaque(operations.id) || effect_value["slot"]!=platform::opaque(slot.id) || effect_value["request_sha256"]!=controls[0].sha256 || effect_value["content_sha256"]!=controls[1].sha256 || receipt!=result(r,"committed",r.expected_sha256.as_deref(),receipt["byte_count"].as_u64().filter(|n|*n<=r.byte_limit()).ok_or(E::InvalidEntry)?) { return Err(E::IdentityChanged); }
            Ok(Record{schema_version:1,kind:"workspace-historical-completion-v1".into(),origin:if recovered{"original_reconcile"}else{"original_commit"}.into(),lease_id:r.lease_id.clone(),root_identity:platform::opaque(root.id),operation_id:r.operation_id.clone(),binding_sha256:r.binding_sha256.clone(),owner,operation:r.operation.clone(),path:r.path.clone(),destination:r.destination.clone(),trash_operation_id:r.trash_operation_id.clone(),private_identity:platform::opaque(private.id),operations_identity:platform::opaque(operations.id),slot_identity:platform::opaque(slot.id),source_identity:source,target_identity:target,effect,receipt,controls,intent})
        }
        fn validate(root:&Root,private:&Held,operations:&Held,slot:&Held,r:&Request,ns:&Held,witness:&HistoryWitness,budget:&mut usize)->Result<Record,E>{
            if witness.schema_version!=1 || !hex(&witness.record_sha256) || witness.operation_id!=r.operation_id || witness.binding_sha256!=r.binding_sha256 || witness.custody_root_identity!=platform::opaque(platform::identity(root._lease.root_file())?) || witness.custody_namespace_identity!=platform::opaque(ns.id) { return Err(E::IdentityChanged); }
            let (raw,control)=bytes(&ns.file,&name(r),budget)?;
            if control.identity!=witness.record_identity || control.sha256!=witness.record_sha256 { return Err(E::IdentityChanged); }
            let saved:Record=serde_json::from_slice(&raw).map_err(|_|E::InvalidEntry)?;
            if !matches!(saved.origin.as_str(),"original_commit"|"original_reconcile") { return Err(E::InvalidEntry); }
            let actual=record(root,private,operations,slot,r,saved.origin=="original_reconcile",budget)?;
            if saved!=actual { return Err(E::IdentityChanged); }
            // Reopen exact bytes/objects after validation; never mint/repair during a read.
            for expected in &saved.controls {
                if bytes(&slot.file,&expected.name,budget)?.1!=*expected { return Err(E::IdentityChanged); }
            }
            if bytes(&ns.file,&name(r),budget)?.1!=control || bytes(&ns.file,&intent_name(r),budget)?.1!=saved.intent { return Err(E::IdentityChanged); }
            root.check()?;ns.check()?;private.check()?;operations.check()?;slot.check()?;
            Ok(saved)
        }
        fn live_original(root:&Root,private:&Held,operations:&Held,slot:&Held,r:&Request,ns:&Held,budget:&mut usize)->Result<(),E>{
            let (original,_)=original_intent(root,private,operations,slot,r,ns,budget)?;
            let directory=false;
            let endpoint=Endpoint::open(&root.file,r.destination.as_deref().unwrap_or(&r.path))?;
            let held=if r.operation=="trash"{Held::new(&slot.file,"old",directory)?}else{endpoint.held(directory)?};
            let tree=Snapshot::read(held,0,&mut 0,&mut r.byte_limit())?;
            if platform::opaque(tree.held.id)!=original.effect.target.identity||tree.digest!=original.receipt["sha256"].as_str().ok_or(E::InvalidEntry)?||tree.bytes!=original.receipt["byte_count"].as_u64().ok_or(E::InvalidEntry)?{return Err(E::IdentityChanged);}
            #[cfg(all(test,unix))]
            history_test_sync::fire(history_test_sync::Point::BeforeTailControls);
            verify_effect_with_controls(root,private,operations,slot,r,false,&mut HistoricalEffectControls{budget:&mut *budget})?;
            tree.check()?;endpoint.check()?;
            // Bind the live check back to the same immutable intent and exact original control objects.
            original_intent(root,private,operations,slot,r,ns,budget)?;
            Ok(())
        }
        pub(super) fn attach(root:&Root,private:&Held,operations:&Held,slot:&Held,r:&Request,mut receipt:Value,recovered:bool)->Result<Value,E>{
            root.protected.admit(root,r)?;
            let ns=namespace(root,true)?;
            let filename=name(r);let mut budget=READ_BUDGET;
            live_original(root,private,operations,slot,r,&ns,&mut budget)?;
            // Existing direct-commit custody retains its own baseline after a later reconcile.
            let control=match bytes(&ns.file,&filename,&mut budget) {
                Ok((_,control))=>control,
                Err(E::NotFound)=>{
                    let original=record(root,private,operations,slot,r,recovered,&mut budget)?;
                    if original.receipt!=receipt { return Err(E::IdentityChanged); }
                    let value=serde_json::to_value(original).map_err(|_|E::Io)?;
                    if serde_json::to_vec(&value).map_err(|_|E::Io)?.len()>CONTROL_LIMIT { return Err(E::InvalidEntry); }
                    write_json(&ns.file,&filename,&value)?;
                    bytes(&ns.file,&filename,&mut budget)?.1
                },Err(error)=>return Err(error),
            };
            let witness=HistoryWitness{schema_version:1,custody_root_identity:platform::opaque(platform::identity(root._lease.root_file())?),custody_namespace_identity:platform::opaque(ns.id),record_identity:control.identity,record_sha256:control.sha256,operation_id:r.operation_id.clone(),binding_sha256:r.binding_sha256.clone()};
            let original=validate(root,private,operations,slot,r,&ns,&witness,&mut budget)?;
            if original.receipt!=receipt { return Err(E::IdentityChanged); }
            receipt["history_witness"]=serde_json::to_value(witness).map_err(|_|E::Io)?;
            Ok(receipt)
        }
        pub(super) fn observe(lease:&Path,path:&Path,input:HistoryFrame)->Result<Value,E>{
            if input.schema_version!=1 || input.kind!="observe_workspace_history" || input.entries.is_empty() || input.entries.len()>32 { return Err(E::InvalidEntry); }
            let mut budget=READ_BUDGET;
            let root=Root::open_mode(lease,path,&input.lease_id,&input.root_identity,true)?;
            let ns=namespace(&root,false)?;let (private,operations,owner_control)=evidence(&root,&mut budget)?;
            let mut seen=std::collections::BTreeSet::new();let mut proofs=Vec::new();
            let mut retained=Vec::new();
            for entry in input.entries {
                if !hex(&entry.operation_id)||!hex(&entry.binding_sha256)||!entry.owner.valid()||!seen.insert(entry.operation_id.clone()) { return Err(E::InvalidEntry); }
                let slot=Held::new(&operations.file,&entry.operation_id,true)?;
                let (raw,_)=bytes(&slot.file,"request.json",&mut budget)?;
                let r=control_request(&raw)?;
                if r.operation_id!=entry.operation_id||r.binding_sha256!=entry.binding_sha256||r.root_identity!=input.root_identity||r.lease_id!=input.lease_id||r.history_owner.as_ref()!=Some(&entry.owner) { return Err(E::IdentityChanged); }
                let saved=validate(&root,&private,&operations,&slot,&r,&ns,&entry.witness,&mut budget)?;
                if entry.current_trash && (r.operation!="trash"||live_original(&root,&private,&operations,&slot,&r,&ns,&mut budget).is_err()) { return Err(E::IdentityChanged); }
                proofs.push(json!({"operation_id":saved.operation_id,"binding_sha256":saved.binding_sha256,"owner":saved.owner,"source_identity":saved.source_identity,"target_identity":saved.target_identity,"operation":saved.operation,"path":saved.path,"destination":saved.destination,"trash_operation_id":saved.trash_operation_id,"receipt":saved.receipt,"witness":entry.witness,"current_trash":entry.current_trash}));
                retained.push((slot,r,saved,entry.witness));
                #[cfg(all(test,unix))]
                history_test_sync::fire(history_test_sync::Point::AfterEntry{index:proofs.len()-1});
            }
            // All entries and current-tail verification precede this finite read-through
            // boundary. Other admitted alias roots use distinct leases: retain and reread
            // every original slot/control/custody expectation, not only parent directories.
            for (slot,r,expected,witness) in &retained {
                if validate(&root,&private,&operations,slot,r,&ns,witness,&mut budget)?!=*expected{return Err(E::IdentityChanged);}
                slot.check()?;
            }
            if bytes(&operations.file,"owner.json",&mut budget)?.1!=owner_control{return Err(E::IdentityChanged);}
            root.check()?;ns.check()?;private.check()?;operations.check()?;
            let result=json!({"schema_version":1,"type":"historical-transition-proof","root_identity":input.root_identity,"lease_id":input.lease_id,"proofs":proofs});
            if serde_json::to_vec(&result).map_err(|_|E::Io)?.len()+1>MAX_FRAME { return Err(E::InvalidEntry); }
            Ok(result)
        }
        /// Separate closed directory setup custody. File historical effects remain file-only.
        pub(super) mod directory_setup {
            use super::*;
            #[derive(Clone,Debug,Deserialize,Serialize,PartialEq,Eq)]
            #[serde(deny_unknown_fields)]
            struct SetupEffect {
                schema_version:u32,effect_started:bool,root:String,private:String,operations:String,slot:String,
                source_parent:Parents,destination:Option<()>,source:Option<()>,target:FileObject,
                trash_slot:Option<()>,request_sha256:String,content_sha256:String,
            }
            #[derive(Clone,Debug,Deserialize,Serialize,PartialEq,Eq)]
            #[serde(deny_unknown_fields)]
            struct SetupIntent {schema_version:u32,kind:String,request:Request,effect:SetupEffect,receipt:Value,controls:Vec<Control>}
            #[derive(Clone,Debug,Deserialize,Serialize,PartialEq,Eq)]
            #[serde(deny_unknown_fields)]
            struct SetupRecord {schema_version:u32,kind:String,recovered:bool,intent:Control,original:SetupIntent,controls:Vec<Control>}
            pub(in crate::workspace::implementation) const BUDGET:usize=READ_BUDGET;
            fn filename(r:&Request)->String{format!("{}.setup.json",name(r).trim_end_matches(".json"))}
            fn intent_filename(r:&Request)->String{format!("{}.setup-intent.json",name(r).trim_end_matches(".json"))}
            pub(in crate::workspace::implementation) fn eligible(r:&Request)->bool{r.trial_setup.is_some()}
            pub(in crate::workspace::implementation) fn validate_request(r:&Request)->Result<(),E>{
                if let Some(setup)=&r.trial_setup {
                    if !setup.valid()||r.operation!="mkdir"||r.source_kind.as_deref()!=Some("directory")||r.path!=setup.path||r.expected_sha256.is_some()||r.destination.is_some()||r.trash_operation_id.is_some()||r.trial_setup_guard.is_some()||r.history_owner.is_some(){return Err(E::InvalidEntry);}
                }
                if let Some(guard)=&r.trial_setup_guard {
                    if !matches!(r.operation.as_str(),"write"|"copy")||r.source_kind.as_deref()!=Some("file")||r.history_owner.is_some()||!guard.setup.valid()||guard.schema_version!=1||guard.kind!="trial-directory-setup-guard"||!hex(&guard.witness.custody.operation_id)||!hex(&guard.witness.custody.binding_sha256){return Err(E::InvalidEntry);}
                    let destination=if r.operation=="copy"{r.destination.as_deref().ok_or(E::InvalidEntry)?}else{&r.path};
                    if !destination.starts_with(&format!("{}/",guard.setup.path)){return Err(E::InvalidEntry);}
                }
                Ok(())
            }
            fn intent_value(root:&Root,private:&Held,operations:&Held,slot:&Held,r:&Request,budget:&mut usize)->Result<SetupIntent,E>{
                validate_request(r)?;if !eligible(r){return Err(E::InvalidEntry);}
                let mut controls=Vec::new();let mut raw=Vec::new();
                for name in ["request.json","content.json","effect.json"]{let (body,control)=bytes(&slot.file,name,budget)?;raw.push(body);controls.push(control);}
                let request=control_request(&raw[0])?;
                let receipt:Value=serde_json::from_slice(&raw[1]).map_err(|_|E::InvalidEntry)?;
                let effect:SetupEffect=serde_json::from_slice(&raw[2]).map_err(|_|E::InvalidEntry)?;
                if request!=*r||receipt!=result(r,"committed",None,0)||effect.schema_version!=2||!effect.effect_started||effect.root!=platform::opaque(root.id)||effect.private!=platform::opaque(private.id)||effect.operations!=platform::opaque(operations.id)||effect.slot!=platform::opaque(slot.id)||effect.source.is_some()||effect.destination.is_some()||effect.trash_slot.is_some()||!effect.target.children.is_empty()||effect.source_parent.parents.len()>32||effect.request_sha256!=controls[0].sha256||effect.content_sha256!=controls[1].sha256{return Err(E::IdentityChanged);}
                Ok(SetupIntent{schema_version:1,kind:"trial-directory-setup-intent".into(),request,effect,receipt,controls})
            }
            pub(in crate::workspace::implementation) fn begin(root:&Root,private:&Held,operations:&Held,slot:&Held,r:&Request,budget:&mut usize)->Result<(),E>{
                if !eligible(r){return Ok(());}
                let value=intent_value(root,private,operations,slot,r,budget)?;
                let endpoint=Endpoint::open(&root.file,&r.path)?;endpoint.absent()?;
                let stage=Snapshot::read(Held::new(&slot.file,"new",true)?,0,&mut 0,&mut r.byte_limit())?;
                if stage.objects()!=serde_json::to_value(&value.effect.target).map_err(|_|E::Io)?||!stage.children.is_empty()||endpoint.identities()?!=serde_json::to_value(&value.effect.source_parent).map_err(|_|E::Io)?{return Err(E::IdentityChanged);}
                root.protected.admit(root,r)?;let ns=namespace(root,true)?;
                let encoded=serde_json::to_value(&value).map_err(|_|E::Io)?;
                if serde_json::to_vec(&encoded).map_err(|_|E::Io)?.len()>CONTROL_LIMIT{return Err(E::InvalidEntry);}
                write_json(&ns.file,&intent_filename(r),&encoded)?;
                original_intent(root,private,operations,slot,r,&ns,budget)?;stage.check()?;endpoint.check()?;ns.check()?;root.check()
            }
            fn original_intent(root:&Root,private:&Held,operations:&Held,slot:&Held,r:&Request,ns:&Held,budget:&mut usize)->Result<(SetupIntent,Control),E>{
                let (raw,control)=bytes(&ns.file,&intent_filename(r),budget)?;
                let original:SetupIntent=serde_json::from_slice(&raw).map_err(|_|E::InvalidEntry)?;
                if original!=intent_value(root,private,operations,slot,r,budget)?{return Err(E::IdentityChanged);}
                Ok((original,control))
            }
            pub(in crate::workspace::implementation) fn admit_reconcile(root:&Root,private:&Held,operations:&Held,slot:&Held,r:&Request,budget:&mut usize)->Result<(),E>{
                if !eligible(r){return Ok(());}
                let ns=namespace(root,false)?;original_intent(root,private,operations,slot,r,&ns,budget)?;ns.check()?;root.check()
            }
            fn record(root:&Root,private:&Held,operations:&Held,slot:&Held,r:&Request,ns:&Held,recovered:bool,budget:&mut usize)->Result<SetupRecord,E>{
                let (original,intent)=original_intent(root,private,operations,slot,r,ns,budget)?;
                let mut controls=original.controls.clone();
                if recovered {
                    let (raw,control)=bytes(&slot.file,"reconciled.json",budget)?;
                    let value:Value=serde_json::from_slice(&raw).map_err(|_|E::InvalidEntry)?;
                    let original_result=match bytes(&slot.file,"result.json",budget){Ok((_,control))=>{let digest=control.sha256.clone();controls.push(control);Some(digest)},Err(E::NotFound)=>None,Err(error)=>return Err(error)};
                    if value!=json!({"schema_version":2,"request_sha256":original.controls[0].sha256,"content_sha256":original.controls[1].sha256,"effect_sha256":original.controls[2].sha256,"result_sha256":original_result,"receipt":original.receipt}){return Err(E::IdentityChanged);}
                    controls.push(control);
                } else {
                    let (raw,control)=bytes(&slot.file,"result.json",budget)?;
                    if serde_json::from_slice::<Value>(&raw).map_err(|_|E::InvalidEntry)?!=original.receipt{return Err(E::IdentityChanged);}
                    controls.push(control);
                }
                Ok(SetupRecord{schema_version:1,kind:"trial-directory-setup-completion".into(),recovered,intent,original,controls})
            }
            fn validate(root:&Root,private:&Held,operations:&Held,slot:&Held,r:&Request,ns:&Held,witness:&SetupWitness,budget:&mut usize)->Result<SetupRecord,E>{
                let custody=&witness.custody;
                if witness.schema_version!=1||witness.kind!="directory-setup-witness"||witness.root_identity!=platform::opaque(root.id)||witness.path!=r.path||witness.parents.len()>32||custody.schema_version!=1||custody.operation_id!=r.operation_id||custody.binding_sha256!=r.binding_sha256||!hex(&custody.record_sha256)||custody.custody_root_identity!=platform::opaque(platform::identity(root._lease.root_file())?)||custody.custody_namespace_identity!=platform::opaque(ns.id){return Err(E::IdentityChanged);}
                let (raw,control)=bytes(&ns.file,&filename(r),budget)?;
                if control.identity!=custody.record_identity||control.sha256!=custody.record_sha256{return Err(E::IdentityChanged);}
                let saved:SetupRecord=serde_json::from_slice(&raw).map_err(|_|E::InvalidEntry)?;
                if record(root,private,operations,slot,r,ns,saved.recovered,budget)?!=saved||witness.target_identity!=saved.original.effect.target.identity||witness.parents!=saved.original.effect.source_parent.parents||witness.parent_identity!=saved.original.effect.source_parent.parent{return Err(E::IdentityChanged);}
                for expected in &saved.controls{if bytes(&slot.file,&expected.name,budget)?.1!=*expected{return Err(E::IdentityChanged);}}
                if bytes(&ns.file,&filename(r),budget)?.1!=control||bytes(&ns.file,&intent_filename(r),budget)?.1!=saved.intent{return Err(E::IdentityChanged);}
                root.check()?;ns.check()?;private.check()?;operations.check()?;slot.check()?;Ok(saved)
            }
            pub(in crate::workspace::implementation) fn attach(root:&Root,private:&Held,operations:&Held,slot:&Held,r:&Request,mut receipt:Value,recovered:bool,budget:&mut usize)->Result<Value,E>{
                if receipt!=result(r,"committed",None,0){return Err(E::IdentityChanged);}
                let ns=namespace(root,false)?;
                let (original,_)=original_intent(root,private,operations,slot,r,&ns,budget)?;
                // Publication remains the exact original EMPTY effect, including its current actual directory ID.
                verify_effect_with_controls(root,private,operations,slot,r,false,&mut HistoricalEffectControls{budget:&mut *budget})?;
                let control=match bytes(&ns.file,&filename(r),budget){
                    Ok((_,control))=>control,
                    Err(E::NotFound)=>{let saved=record(root,private,operations,slot,r,&ns,recovered,budget)?;let value=serde_json::to_value(saved).map_err(|_|E::Io)?;if serde_json::to_vec(&value).map_err(|_|E::Io)?.len()>CONTROL_LIMIT{return Err(E::InvalidEntry);}write_json(&ns.file,&filename(r),&value)?;bytes(&ns.file,&filename(r),budget)?.1},
                    Err(error)=>return Err(error),
                };
                let witness=SetupWitness{schema_version:1,kind:"directory-setup-witness".into(),custody:HistoryWitness{schema_version:1,custody_root_identity:platform::opaque(platform::identity(root._lease.root_file())?),custody_namespace_identity:platform::opaque(ns.id),record_identity:control.identity,record_sha256:control.sha256,operation_id:r.operation_id.clone(),binding_sha256:r.binding_sha256.clone()},root_identity:r.root_identity.clone(),path:r.path.clone(),target_identity:original.effect.target.identity,parents:original.effect.source_parent.parents,parent_identity:original.effect.source_parent.parent};
                validate(root,private,operations,slot,r,&ns,&witness,budget)?;
                verify_effect_with_controls(root,private,operations,slot,r,false,&mut HistoricalEffectControls{budget:&mut *budget})?;
                receipt["setup_witness"]=serde_json::to_value(witness).map_err(|_|E::Io)?;Ok(receipt)
            }
            /// Held through admission and effect; object IDs are current finite platform identity, not incarnation IDs.
            pub(in crate::workspace::implementation) struct HeldSetup {private:Held,operations:Held,slot:Held,ns:Held,endpoint:Endpoint,directory:Held,_pin:File,request:Request,guard:SetupGuard,record:SetupRecord,owner:Control}
            impl HeldSetup {
                pub(in crate::workspace::implementation) fn open(root:&Root,guard:&SetupGuard,budget:&mut usize)->Result<Self,E>{
                    if guard.schema_version!=1||guard.kind!="trial-directory-setup-guard"||!guard.setup.valid()||guard.setup.path!=guard.witness.path||!hex(&guard.witness.custody.operation_id)||!hex(&guard.witness.custody.binding_sha256){return Err(E::InvalidEntry);}
                    let ns=namespace(root,false)?;let (private,operations,owner)=evidence(root,budget)?;
                    let slot=Held::new(&operations.file,&guard.witness.custody.operation_id,true)?;
                    let (raw,_)=bytes(&slot.file,"request.json",budget)?;let r=control_request(&raw)?;
                    if r.root_identity!=platform::opaque(root.id)||r.lease_id!=root.lease_id||r.trial_setup.as_ref()!=Some(&guard.setup){return Err(E::IdentityChanged);}
                    let saved=validate(root,&private,&operations,&slot,&r,&ns,&guard.witness,budget)?;
                    let endpoint=Endpoint::open(&root.file,&guard.setup.path)?;let directory=endpoint.held(true)?;
                    let pin=platform::pin_directory(&directory.file)?;
                    let held=Self{private,operations,slot,ns,endpoint,directory,_pin:pin,request:r,guard:guard.clone(),record:saved,owner};held.check(root,budget)?;Ok(held)
                }
                pub(in crate::workspace::implementation) fn check(&self,root:&Root,budget:&mut usize)->Result<(),E>{
                    let witness=&self.guard.witness;
                    if platform::opaque(self.directory.id)!=witness.target_identity||self.endpoint.identities()?!=json!({"parents":witness.parents,"parent":witness.parent_identity})||validate(root,&self.private,&self.operations,&self.slot,&self.request,&self.ns,witness,budget)?!=self.record||bytes(&self.operations.file,"owner.json",budget)?.1!=self.owner{return Err(E::IdentityChanged);}
                    self.endpoint.check()?;self.directory.check()?;root.check()
                }
                pub(in crate::workspace::implementation) fn admit(&self,root:&Root,r:&Request,budget:&mut usize)->Result<(),E>{
                    validate_request(r)?;if r.trial_setup_guard.as_ref()!=Some(&self.guard){return Err(E::IdentityChanged);}
                    self.check(root,budget)
                }
                pub(in crate::workspace::implementation) fn mutation(&self,root:&Root,r:&Request,endpoint:&Endpoint,budget:&mut usize)->Result<(),E>{
                    self.admit(root,r,budget)?;
                    let index=self.guard.setup.path.split('/').count()-1;
                    if endpoint.parents.get(index).is_none_or(|held|held.id!=self.directory.id){return Err(E::IdentityChanged);}
                    // Check the retained syscall chain LAST, after every original custody read.
                    // Reopening the same text path could prove replacement B while rename uses A.
                    self.endpoint.check()?;self.directory.check()?;root.check()?;endpoint.check()
                }
                fn proof(&self)->Value{json!({"schema_version":1,"kind":"historical-directory-setup-proof","guard":self.guard,"receipt":self.record.original.receipt})}
            }
            pub(in crate::workspace::implementation) fn observe(lease:&Path,path:&Path,input:SetupFrame)->Result<Value,E>{
                if input.schema_version!=1||input.kind!="observe_trial_setup"{return Err(E::InvalidEntry);}
                let root=Root::open_mode(lease,path,&input.lease_id,&input.root_identity,true)?;let mut budget=BUDGET;
                let held=HeldSetup::open(&root,&input.guard,&mut budget)?;
                let proof=held.proof();held.check(&root,&mut budget)?;
                let value=json!({"schema_version":1,"type":"historical-directory-setup-proof","root_identity":input.root_identity,"lease_id":input.lease_id,"proof":proof});
                if serde_json::to_vec(&value).map_err(|_|E::Io)?.len()+1>MAX_FRAME{return Err(E::InvalidEntry);}Ok(value)
            }
        }
        #[cfg(all(test,unix))]
        mod budget_tests {
            use super::*;
            // In-process Native unit: actual original commit, then the same held read meter.
            #[test]
            fn trial_setup_guard_rechecks_consume_the_original_control_budget(){
                let base=std::env::temp_dir().join(format!("onepix-trial-setup-meter-{}-{}",std::process::id(),std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));std::fs::create_dir(&base).unwrap();let base=std::fs::canonicalize(base).unwrap();let path=base.join("root");let lease=base.join("lease");std::fs::create_dir(&path).unwrap();std::fs::create_dir(&lease).unwrap();
                let identity=platform::opaque(platform::identity(&platform::open_root(&path).unwrap()).unwrap());
                let request=json!({"schema_version":2,"type":"prepare","operation_id":hash(b"setup"),"binding_sha256":hash(b"binding"),"lease_id":"trial-meter","root_identity":identity,"operation":"mkdir","source_kind":"directory","path":"scratch","expected_sha256":null,"trial_setup":{"schema_version":1,"kind":"trial-directory-setup","owner":{"session_id":"session","task_id":"task","action_id":"setup","command_sha256":hash(b"command")},"trial_id":"trial","original_owner_digest":hash(b"owner"),"trial_action_id":"trial-action","trial_operation_id":"trial-operation","candidate_sha256":hash(b"candidate"),"page_sha256":hash(b"page"),"path":"scratch"}});
                let mut workspace=Workspace::new(&lease,&path);assert_eq!(workspace.frame(request.clone())["type"],"prepared");let receipt=workspace.frame(json!({"schema_version":2,"type":"commit","operation_id":request["operation_id"],"binding_sha256":request["binding_sha256"]}));assert_eq!(receipt["status"],"committed");drop(workspace);
                let guard:SetupGuard=serde_json::from_value(json!({"schema_version":1,"kind":"trial-directory-setup-guard","setup":request["trial_setup"],"witness":receipt["setup_witness"]})).unwrap();
                let root=Root::open_mode(&lease,&path,"trial-meter",&identity,true).unwrap();let mut budget=READ_BUDGET;let held=directory_setup::HeldSetup::open(&root,&guard,&mut budget).unwrap();let before=budget;held.check(&root,&mut budget).unwrap();assert!(budget<before);budget=0;assert!(held.check(&root,&mut budget).is_err());assert_eq!(budget,0);
                // No guard check renewed the meter or wrote a new setup completion.
                assert!(path.join("scratch").is_dir());assert!(!path.join("scratch/note.txt").exists());
            }
            #[test]
            fn history_controls_charge_one_aggregate_budget_and_refuse_oversize(){
                let path=std::env::temp_dir().join(format!("onepix-history-budget-{}-{}",std::process::id(),std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));std::fs::create_dir(&path).unwrap();let path=std::fs::canonicalize(path).unwrap();let file=path.join("control.json");std::fs::write(&file,vec![b' ';CONTROL_LIMIT]).unwrap();let root=platform::open_root(&path).unwrap();let mut budget=READ_BUDGET;
                for _ in 0..READ_BUDGET/CONTROL_LIMIT{bytes(&root,"control.json",&mut budget).unwrap();}
                assert_eq!(budget,0);assert!(bytes(&root,"control.json",&mut budget).is_err());assert_eq!(budget,0);
                std::fs::write(&file,vec![b' ';CONTROL_LIMIT+1]).unwrap();let mut budget=READ_BUDGET;assert!(bytes(&root,"control.json",&mut budget).is_err());assert_eq!(budget,READ_BUDGET);
            }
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
        setup_guard:Option<workspace_history::directory_setup::HeldSetup>,
        setup_budget:std::cell::RefCell<usize>,
    }
    impl Prepared {
        fn check_setup(&self)->Result<(),E>{
            if let Some(guard)=&self.setup_guard{
                let endpoint=if self.request.operation=="copy"{self.destination.as_ref().ok_or(E::InvalidEntry)?}else{&self.source_endpoint};
                guard.mutation(&self.root,&self.request,endpoint,&mut self.setup_budget.borrow_mut())?;
            }
            Ok(())
        }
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
            let mut budget=self.setup_budget.borrow_mut();let mut controls=OriginalControls{setup:workspace_history::directory_setup::eligible(&self.request),budget:&mut budget};
            Ok(json!({"schema_version":2,"effect_started":true,"root":platform::opaque(self.root.id),"private":platform::opaque(self.private.id),"operations":platform::opaque(self.operations.id),"slot":platform::opaque(self.slot.id),"source_parent":self.source_endpoint.identities()?,"destination":self.destination.as_ref().map(Endpoint::identities).transpose()?,"source":self.source.as_ref().map(Snapshot::objects),"target":target,"trash_slot":self.trash_slot.as_ref().map(|slot|platform::opaque(slot.id)),"request_sha256":controls.digest(&self.slot.file,"request.json")?,"content_sha256":controls.digest(&self.slot.file,"content.json")?}))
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
            self.check_setup()?;
            self.root.protected.admit(&self.root, &self.request)?;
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
                || original_json(&self.slot.file,"content.json",&self.request,&mut self.setup_budget.borrow_mut()).ok().as_ref()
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
            if workspace_history::begin(&self.root,&self.private,&self.operations,&self.slot,&self.request,&effect,&self.content_summary()).is_err(){return result(&self.request,"retained",None,0);}
            if workspace_history::directory_setup::begin(&self.root,&self.private,&self.operations,&self.slot,&self.request,&mut self.setup_budget.borrow_mut()).is_err(){return result(&self.request,"retained",None,0);}
            let outcome = (|| -> Result<(), E> {
                self.check()?;
                let op = self.request.operation.as_str();
                if op == "write" && self.source.is_some() {
                    #[cfg(all(test,unix))]
                    history_test_sync::fire(history_test_sync::Point::BeforeGuardedSyscall{boundary:"replace-old"});
                    self.check_setup()?;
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
                #[cfg(all(test,unix))]
                history_test_sync::fire(history_test_sync::Point::BeforeGuardedSyscall{boundary:"publish"});
                self.check_setup()?;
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
                original_effect(&self.root,&self.private,&self.operations,&self.slot,&self.request,false,&mut self.setup_budget.borrow_mut())?;
                self.check_setup()?;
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
            if status=="committed"&&self.check_setup().is_err(){return result(&self.request,"retained",None,0);}
            if status=="committed"&&workspace_history::directory_setup::eligible(&self.request){return workspace_history::directory_setup::attach(&self.root,&self.private,&self.operations,&self.slot,&self.request,value,false,&mut self.setup_budget.borrow_mut()).unwrap_or_else(|_|result(&self.request,"retained",None,0));}
            if status == "committed" && workspace_history::eligible(&self.request) {
                return workspace_history::attach(&self.root, &self.private, &self.operations, &self.slot, &self.request, value, false)
                    .unwrap_or_else(|_| result(&self.request, "retained", None, 0));
            }
            value
        }
    }

    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct OwnedFile {path:String,identity:String,sha256:String,byte_count:u64}
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct RemoveOwnedFiles {schema_version:u32,#[serde(rename="type")]kind:String,root_identity:String,lease_id:String,operation_id:String,files:Vec<OwnedFile>}
    fn remove_owned_files(lease:&Path,path:&Path,raw:Value)->Result<Value,E>{
        let request:RemoveOwnedFiles=serde_json::from_value(raw).map_err(|_|E::InvalidEntry)?;
        if request.schema_version!=2||request.kind!="remove_owned_files"||!hex(&request.operation_id)||request.files.is_empty()||request.files.len()>128{return Err(E::InvalidEntry)}
        let root=Root::open(lease,path,&request.lease_id,&request.root_identity)?;
        let mut targets=Vec::new();let mut total=0u64;let mut paths=std::collections::BTreeSet::new();
        for entry in &request.files{
            let parts=entry.path.split('/').collect::<Vec<_>>();let task=if parts.first()==Some(&"onepix-output"){if parts.len()<5||parts[2]!="media"||parts[1]!=parts[3]{return Err(E::InvalidEntry)}parts[1]}else{if parts.len()<2{return Err(E::InvalidEntry)}parts[0]};
            if !valid_path(&entry.path)||!task.starts_with("task_")||task.len()!=31||!task[5..].bytes().all(|c|c.is_ascii_lowercase()||c.is_ascii_digit())||!hex(&entry.sha256)||entry.byte_count>MAX_BYTES||!paths.insert(entry.path.clone()){return Err(E::InvalidEntry)}
            total=total.checked_add(entry.byte_count).ok_or(E::InvalidEntry)?;if total>2*MAX_BYTES{return Err(E::InvalidEntry)}
            let endpoint=match Endpoint::open(&root.file,&entry.path){Ok(value)=>value,Err(E::NotFound)=>continue,Err(e)=>return Err(e)};
            let held=match Held::mutation(&endpoint.parent,endpoint.name.to_str().map_err(|_|E::InvalidEntry)?,false){Ok(value)=>value,Err(E::NotFound)=>continue,Err(e)=>return Err(e)};
            if platform::opaque(held.id)!=entry.identity||digest_file(&held.file,entry.byte_count)?!=(entry.sha256.clone(),entry.byte_count){return Err(E::IdentityChanged)}
            root.check()?;endpoint.check()?;held.check()?;targets.push((endpoint,held));
        }
        // Every present target was proved before the first unlink. Interrupted cleanup is
        // resumed only from the host's immutable deletion plan and original file identities.
        for(endpoint,held)in &targets{root.check()?;endpoint.check()?;held.check()?;platform::unlink_open_record(&held.file,&held.parent,&held.name,false)?;platform::sync_dir(&held.parent)?;}
        root.check()?;Ok(json!({"schema_version":2,"type":"owned_files_removed","operation_id":request.operation_id,"count":request.files.len()}))
    }

    struct OriginalReconcile { root: Root, private: Held, operations: Held, slot: Held, request: Request, setup_guard:Option<workspace_history::directory_setup::HeldSetup>,setup_budget:usize }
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
                "remove_owned_files"=>{if self.prepared.is_some()||self.reconciling.is_some(){Err(E::InvalidEntry)}else{remove_owned_files(&self.lease,&self.path,frame)}},
                "prepare" => self.prepare(frame),
                "commit" | "complete_reconcile" | "chunk" | "end_content" | "keepalive" => self.bound(frame),
                "lookup" | "digest" | "reconcile" => self.read(frame),
                "observe_workspace_history" => self.history(frame),
                "observe_trial_setup"=>{let input:Result<SetupFrame,_>=serde_json::from_value(frame);if self.prepared.is_some()||self.reconciling.is_some(){Err(E::InvalidEntry)}else{input.map_err(|_|E::InvalidEntry).and_then(|input|workspace_history::directory_setup::observe(&self.lease,&self.path,input))}},
                _ => Err(E::InvalidEntry),
            };
            match response {
                Ok(v) => {
                    self.terminal = v["type"]=="owned_files_removed" || v["type"] == "result" || v["type"] == "digest" || v["type"] == "historical-transition-proof" || v["type"]=="historical-directory-setup-proof";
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
            if r.history_owner.as_ref().is_some_and(|owner| !owner.valid()) || (workspace_history::eligible(&r) && r.history_owner.is_none()) { return Err(E::InvalidEntry); }
            workspace_history::directory_setup::validate_request(&r)?;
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
                            text.len() > INLINE_TEXT_LIMIT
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
            root.protected.admit(&root, &r)?;
            let mut setup_budget=workspace_history::directory_setup::BUDGET;
            let setup_guard=r.trial_setup_guard.as_ref().map(|guard|workspace_history::directory_setup::HeldSetup::open(&root,guard,&mut setup_budget)).transpose()?;
            if let Some(guard)=&setup_guard{guard.admit(&root,&r,&mut setup_budget)?;}
            if root.legacy_operation_exists(&r.operation_id)?{return Ok(result(&r,"retained",None,0));}
            let (private, operations) = root.evidence_with_controls(true,&mut OriginalControls{setup:workspace_history::directory_setup::eligible(&r),budget:&mut setup_budget})?;
            match Held::new(&operations.file, &r.operation_id, true) {
                Ok(slot) => {
                    let original=match workspace_history::saved_request(&slot.file,&mut setup_budget){Ok(original)=>original,Err(E::NotFound)=>return Ok(result(&r,"retained",None,0)),Err(error)=>return Err(error)};
                    if original != r {
                        return Ok(result(&r, "conflict", None, 0));
                    }
                    let mut observed=original_result(&slot.file,&r,&mut setup_budget);
                    if observed["status"]=="committed" {
                        if original_effect(&root,&private,&operations,&slot,&r,false,&mut setup_budget).is_err(){return Ok(result(&r,"retained",None,0))}
                        observed["status"]=json!("exact-effect-proof");
                    }
                    return Ok(observed);
                }
                Err(E::NotFound) => {}
                Err(e) => return Err(e),
            }
            let slot_file = platform::create_dir_exclusive(&operations.file, &c(&r.operation_id)?)?;
            workspace_history::write_request(&slot_file,&r)?;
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
                    let original=workspace_history::saved_request(&slot.file,&mut setup_budget)?;
                    let mut receipt = original_result(&slot.file,&original,&mut setup_budget);
                    if receipt["status"]!="committed" {
                        // Restore is a newly admitted effect. The original trash
                        // may have completed by explicit reconcile without rewriting its retained record.
                        if let Ok(proof)=original_json(&slot.file,"reconciled.json",&original,&mut setup_budget) {
                            if original_effect(&root,&private,&operations,&slot,&original,false,&mut setup_budget).is_ok_and(|exact|exact==proof){receipt=original_json(&slot.file,"content.json",&original,&mut setup_budget)?;}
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
                    setup_guard,setup_budget:std::cell::RefCell::new(setup_budget),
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
                let OriginalReconcile{root,private,operations,slot,request:r,setup_guard,mut setup_budget}=self.reconciling.take().ok_or(E::InvalidEntry)?;
                let completion=(||{
                    root.protected.admit(&root, &r)?;
                    if let Some(guard)=&setup_guard{guard.admit(&root,&r,&mut setup_budget)?;}
                    workspace_history::directory_setup::admit_reconcile(&root,&private,&operations,&slot,&r,&mut setup_budget)?;
                    workspace_history::admit_reconcile(&root,&private,&operations,&slot,&r)?;
                    let proof=original_effect(&root,&private,&operations,&slot,&r,true,&mut setup_budget)?;
                    match original_json(&slot.file,"reconciled.json",&r,&mut setup_budget){
                        Ok(existing) if existing==proof=>{let file=platform::open_regular_at(&slot.file,&c("reconciled.json")?)?;platform::sync_file(&file)?;platform::sync_dir(&slot.file)?;},
                        Err(E::NotFound)=>write_json(&slot.file,"reconciled.json",&proof)?,
                        _=>return Err(E::IdentityChanged),
                    }
                    original_effect(&root,&private,&operations,&slot,&r,false,&mut setup_budget)?;
                    root.check()?;private.check()?;operations.check()?;slot.check()?;
                    let receipt=original_json(&slot.file,"content.json",&r,&mut setup_budget)?;
                    if let Some(guard)=&setup_guard{guard.admit(&root,&r,&mut setup_budget)?;}
                    if workspace_history::directory_setup::eligible(&r){return workspace_history::directory_setup::attach(&root,&private,&operations,&slot,&r,receipt,true,&mut setup_budget);}
                    if workspace_history::eligible(&r) { workspace_history::attach(&root,&private,&operations,&slot,&r,receipt,true) } else { Ok(receipt) }
                })();
                #[cfg(all(test,unix))]
                if workspace_history::directory_setup::eligible(&r){history_test_sync::fire(history_test_sync::Point::SetupControlBudget{phase:"reconcile-complete",remaining:setup_budget});}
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
        fn history(&mut self, frame: Value) -> Result<Value, E> {
            if self.prepared.is_some() || self.reconciling.is_some() { return Err(E::InvalidEntry); }
            let input: HistoryFrame=serde_json::from_value(frame).map_err(|_| E::InvalidEntry)?;
            workspace_history::observe(&self.lease,&self.path,input)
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
            let mut setup_budget=workspace_history::directory_setup::BUDGET;
            let (private, operations) = match root.evidence_with_controls(false,&mut OriginalControls{setup:true,budget:&mut setup_budget}) {
                Ok(v) => v,
                Err(E::NotFound) => return Ok(missing),
                Err(e) => return Err(e),
            };
            let slot = match Held::new(&operations.file, id, true) {
                Ok(v) => v,
                Err(E::NotFound) => return Ok(missing),
                Err(e) => return Err(e),
            };
            let r=match workspace_history::saved_request(&slot.file,&mut setup_budget){Ok(request)=>request,Err(E::NotFound)=>{let mut retained=missing;retained["status"]=json!("retained");return Ok(retained);},Err(error)=>return Err(error)};
            if r.operation_id != id
                || r.binding_sha256 != binding
                || r.lease_id != f.lease_id
                || r.root_identity != f.root_identity
            {
                return Err(E::IdentityChanged);
            }
            let setup_guard=r.trial_setup_guard.as_ref().map(|guard|workspace_history::directory_setup::HeldSetup::open(&root,guard,&mut setup_budget)).transpose()?;
            if let Some(guard)=&setup_guard{guard.admit(&root,&r,&mut setup_budget)?;}
            let mut observed = original_result(&slot.file,&r,&mut setup_budget);
            if f.kind=="reconcile" {
                root.protected.admit(&root,&r)?;
                if workspace_history::admit_reconcile(&root,&private,&operations,&slot,&r).is_err(){return Ok(result(&r,"retained",None,0));}
                // Read-only admission while holding the original namespace lease.
                // No flush or receipt is permitted until the bound completion frame.
                if original_effect(&root,&private,&operations,&slot,&r,false,&mut setup_budget).is_err(){return Ok(result(&r,"retained",None,0))}
                let ready=json!({"schema_version":2,"type":"reconcile_ready","operation_id":r.operation_id,"binding_sha256":r.binding_sha256});
                workspace_history::directory_setup::admit_reconcile(&root,&private,&operations,&slot,&r,&mut setup_budget)?;
                if let Some(guard)=&setup_guard{guard.admit(&root,&r,&mut setup_budget)?;}
                #[cfg(all(test,unix))]
                if workspace_history::directory_setup::eligible(&r){history_test_sync::fire(history_test_sync::Point::SetupControlBudget{phase:"reconcile-ready",remaining:setup_budget});}
                self.reconciling=Some(OriginalReconcile{root,private,operations,slot,request:r,setup_guard,setup_budget});
                return Ok(ready);
            } else if observed["status"]=="committed" {
                if original_effect(&root,&private,&operations,&slot,&r,false,&mut setup_budget).is_err(){return Ok(result(&r,"retained",None,0))}
                observed["status"]=json!("exact-effect-proof");
            } else if let Ok(proof)=original_json(&slot.file,"reconciled.json",&r,&mut setup_budget) {
                if original_effect(&root,&private,&operations,&slot,&r,false,&mut setup_budget).is_ok_and(|value|value==proof){observed=original_json(&slot.file,"content.json",&r,&mut setup_budget)?;observed["status"]=json!("exact-effect-proof");}
            }
            if let Some(guard)=&setup_guard{guard.admit(&root,&r,&mut setup_budget)?;}
            root.check()?;
            private.check()?;
            operations.check()?;
            slot.check()?;
            Ok(observed)
        }
    }
    #[cfg(all(test,unix))]
    mod history_crash_tests {
        use super::*;
        #[test]
        fn original_intent_without_visible_effect_is_uncertainty_not_completion(){
            let base=std::env::temp_dir().join(format!("onepix-history-intent-crash-{}-{}",std::process::id(),std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
            std::fs::create_dir(&base).unwrap();let base=std::fs::canonicalize(base).unwrap();let path=base.join("workspace");let lease=base.join("lease");std::fs::create_dir(&path).unwrap();std::fs::create_dir(&lease).unwrap();std::fs::write(path.join("a.txt"),b"original").unwrap();
            let identity=platform::opaque(platform::identity(&platform::open_root(&path).unwrap()).unwrap());
            let frame=json!({"schema_version":2,"type":"prepare","operation_id":hash(b"original-intent-crash"),"binding_sha256":hash(b"original-binding"),"lease_id":"project-a","root_identity":identity,"operation":"move","path":"a.txt","destination":"b.txt","source_kind":"file","expected_sha256":hash(b"original"),"history_owner":{"session_id":"task_session_original","task_id":"task_original","action_id":"action_original","command_sha256":hash(b"original-command")}});
            let mut workspace=Workspace::new(&lease,&path);assert_eq!(workspace.frame(frame.clone())["type"],"prepared");
            {let p=workspace.prepared.as_ref().unwrap();let effect=p.effect_binding().unwrap();write_json(&p.slot.file,"effect.json",&effect).unwrap();workspace_history::begin(&p.root,&p.private,&p.operations,&p.slot,&p.request,&effect,&p.content_summary()).unwrap();}
            // Stop precisely after the same actual intent writer used by commit, before any syscall.
            drop(workspace);assert_eq!(std::fs::read(path.join("a.txt")).unwrap(),b"original");assert!(!path.join("b.txt").exists());
            let ns=lease.join(".onepix-workspace-completions-v1");let records=std::fs::read_dir(&ns).unwrap().map(|e|e.unwrap().file_name().to_string_lossy().into_owned()).collect::<Vec<_>>();assert_eq!(records.len(),1);assert!(records[0].ends_with(".intent.json"));
            let mut restarted=Workspace::new(&lease,&path);let reply=restarted.frame(json!({"schema_version":2,"type":"reconcile","lease_id":"project-a","root_identity":identity,"operation_id":frame["operation_id"],"binding_sha256":frame["binding_sha256"]}));assert_eq!(reply["status"],"retained");
            assert_eq!(std::fs::read_dir(&ns).unwrap().count(),1);assert_eq!(std::fs::read(path.join("a.txt")).unwrap(),b"original");
        }
    }

    #[cfg(all(test,unix))]
    mod history_readthrough_tests {
        use super::*;
        use std::{cell::RefCell,rc::Rc,collections::BTreeMap,os::unix::fs::MetadataExt};
        struct Case { base:PathBuf,root:PathBuf,lease:PathBuf }
        impl Case {
            fn new()->Self{
                static NEXT:std::sync::atomic::AtomicU64=std::sync::atomic::AtomicU64::new(0);
                let base=std::env::temp_dir().join(format!("onepix-history-readthrough-{}-{}-{}",std::process::id(),std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos(),NEXT.fetch_add(1,std::sync::atomic::Ordering::Relaxed)));
                std::fs::create_dir(&base).unwrap();let base=std::fs::canonicalize(base).unwrap();let root=base.join("workspace");let lease=base.join("lease");std::fs::create_dir(&root).unwrap();std::fs::create_dir(&lease).unwrap();std::fs::write(root.join("a.txt"),b"original").unwrap();Self{base,root,lease}
            }
            fn request(&self,id:&str,operation:&str,path:&str)->Value{request_at(&self.root,"history_original",id,operation,path,&hash(b"original"))}
            fn mutate(&self,request:&Value)->Value{mutate_at(&self.lease,&self.root,request)}
            fn slot(&self,request:&Value)->PathBuf{self.root.join(".onepix").join(operations_namespace(request["root_identity"].as_str().unwrap())).join(request["operation_id"].as_str().unwrap())}
            fn history(&self,entries:&[(&Value,&Value,bool)])->Value{
                let first=entries[0].0;json!({"schema_version":1,"type":"observe_workspace_history","lease_id":first["lease_id"],"root_identity":first["root_identity"],"entries":entries.iter().map(|(request,completion,current_trash)|json!({"operation_id":request["operation_id"],"binding_sha256":request["binding_sha256"],"owner":request["history_owner"],"witness":completion["history_witness"],"current_trash":current_trash})).collect::<Vec<_>>()})
            }
        }
        fn request_at(root:&Path,lease_id:&str,id:&str,operation:&str,path:&str,expected:&str)->Value{
            json!({"schema_version":2,"type":"prepare","operation_id":hash(id.as_bytes()),"binding_sha256":hash(format!("binding-{id}").as_bytes()),"lease_id":lease_id,"root_identity":platform::opaque(platform::identity(&platform::open_root(root).unwrap()).unwrap()),"operation":operation,"path":path,"source_kind":"file","expected_sha256":expected,"history_owner":{"session_id":"task_session_original","task_id":"task_original","action_id":id,"command_sha256":hash(id.as_bytes())}})
        }
        fn mutate_at(lease:&Path,root:&Path,request:&Value)->Value{
            let mut native=Workspace::new(lease,root);let prepared=native.frame(request.clone());assert_eq!(prepared["type"],"prepared","{prepared}");
            let completion=native.frame(json!({"schema_version":2,"type":"commit","operation_id":request["operation_id"],"binding_sha256":request["binding_sha256"]}));assert_eq!(completion["status"],"committed","{completion}");completion
        }
        fn native_alias_replace_control(lease:&Path,slot:&Path,name:&str,text:String){
            let old=std::fs::read(slot.join(name)).unwrap();
            let mut request=request_at(slot,"history_alias_distinct_lease",&format!("alias-{name}"),"write",name,&hash(&old));request["text"]=json!(text);
            let completion=mutate_at(lease,slot,&request);assert_eq!(completion["status"],"committed");
        }
        type State=BTreeMap<String,(u64,u64,u32,u64,u64,i64,i64,i64,i64,String)>;
        fn state(base:&Path)->State{
            fn walk(base:&Path,path:&Path,out:&mut State){
                let metadata=std::fs::symlink_metadata(path).unwrap();assert!(!metadata.file_type().is_symlink());
                let digest=if metadata.is_file(){hash(&std::fs::read(path).unwrap())}else{String::new()};
                out.insert(path.strip_prefix(base).unwrap().to_string_lossy().into_owned(),(metadata.dev(),metadata.ino(),metadata.mode(),metadata.nlink(),metadata.len(),metadata.mtime(),metadata.mtime_nsec(),metadata.ctime(),metadata.ctime_nsec(),digest));
                if metadata.is_dir(){let mut children=std::fs::read_dir(path).unwrap().map(|entry|entry.unwrap().path()).collect::<Vec<_>>();children.sort();for child in children{walk(base,&child,out);}}
            }
            let mut output=BTreeMap::new();walk(base,base,&mut output);output
        }
        fn trial_setup_request(case:&Case,id:&str)->Value{
            let mut r=case.request(id,"mkdir","scratch");r["expected_sha256"]=Value::Null;r["source_kind"]=json!("directory");r.as_object_mut().unwrap().remove("history_owner");
            r["trial_setup"]=json!({"schema_version":1,"kind":"trial-directory-setup","owner":{"session_id":"session","task_id":"task","action_id":id,"command_sha256":hash(id.as_bytes())},"trial_id":"trial","original_owner_digest":hash(b"owner"),"trial_action_id":"trial-action","trial_operation_id":"trial-operation","candidate_sha256":hash(b"candidate"),"page_sha256":hash(b"page"),"path":"scratch"});r
        }
        fn bound_frame(request:&Value,kind:&str)->Value{json!({"schema_version":2,"type":kind,"operation_id":request["operation_id"],"binding_sha256":request["binding_sha256"]})}
        fn read_frame(request:&Value,kind:&str)->Value{json!({"schema_version":2,"type":kind,"lease_id":request["lease_id"],"root_identity":request["root_identity"],"operation_id":request["operation_id"],"binding_sha256":request["binding_sha256"]})}
        // Actual in-process Native effects; descriptors A and B survive the late mutation boundary.
        #[test]
        fn trial_guard_checks_actual_retained_nested_endpoint_before_each_first_syscall(){
            for operation in ["write","patch","copy"]{
                let case=Case::new();let setup=trial_setup_request(&case,&format!("setup-{operation}"));let completed=case.mutate(&setup);
                let nested=case.root.join("scratch/sub");let outside=case.root.join("outside-sub");std::fs::create_dir(&nested).unwrap();
                if operation=="patch"{std::fs::write(nested.join("note.txt"),b"old").unwrap();}
                let original_directory=platform::open_root(&nested).unwrap();let original_id=platform::identity(&original_directory).unwrap();
                let mut mutation=case.request(&format!("late-{operation}"),if operation=="copy"{"copy"}else{"write"},if operation=="copy"{"a.txt"}else{"scratch/sub/note.txt"});mutation.as_object_mut().unwrap().remove("history_owner");
                mutation["trial_setup_guard"]=json!({"schema_version":1,"kind":"trial-directory-setup-guard","setup":setup["trial_setup"],"witness":completed["setup_witness"]});
                if operation=="copy"{mutation["destination"]=json!("scratch/sub/note.txt");}else{mutation["text"]=json!("new bytes");mutation["expected_sha256"]=if operation=="patch"{json!(hash(b"old"))}else{Value::Null};}
                let mut native=Workspace::new(&case.lease,&case.root);assert_eq!(native.frame(mutation.clone())["type"],"prepared");
                let reached=Rc::new(RefCell::new(false));let swapped=Rc::new(RefCell::new(false));let (armed,fired)=(reached.clone(),swapped.clone());let source=nested.clone();let moved=outside.clone();let replacement_directory=Rc::new(RefCell::new(None));let replacement_held=replacement_directory.clone();
                let boundary=if operation=="patch"{"replace-old"}else{"publish"};
                let hook=history_test_sync::install(move|point|match point{
                    history_test_sync::Point::BeforeGuardedSyscall{boundary:seen} if seen==boundary=>*armed.borrow_mut()=true,
                    history_test_sync::Point::BoundedRead{..} if *armed.borrow()&&!*fired.borrow()=>{
                        *fired.borrow_mut()=true;std::fs::rename(&source,&moved).unwrap();std::fs::create_dir(&source).unwrap();if operation=="patch"{std::fs::write(source.join("note.txt"),b"old").unwrap();}
                        let replacement=platform::open_root(&source).unwrap();assert_ne!(platform::identity(&replacement).unwrap(),original_id);assert_eq!(platform::identity(&platform::open_root(&moved).unwrap()).unwrap(),original_id);*replacement_held.borrow_mut()=Some(replacement);
                    },_=>{},
                });
                let reply=native.frame(bound_frame(&mutation,"commit"));drop(hook);
                assert!(*reached.borrow()&&*swapped.borrow(),"must reach the late custody-read boundary after Prepared.check");assert_ne!(reply["status"],"committed");
                assert_eq!(platform::identity(&original_directory).unwrap(),original_id);assert_ne!(platform::identity(replacement_directory.borrow().as_ref().unwrap()).unwrap(),original_id);
                if operation=="patch"{assert_eq!(std::fs::read(outside.join("note.txt")).unwrap(),b"old");assert_eq!(std::fs::read(nested.join("note.txt")).unwrap(),b"old");assert!(!case.slot(&mutation).join("old").exists(),"first patch move must not occur");}
                else{assert!(!outside.join("note.txt").exists(),"held A must receive zero new bytes");assert!(!nested.join("note.txt").exists(),"replacement B must receive zero new bytes");}
                assert_eq!(std::fs::read(case.root.join("a.txt")).unwrap(),b"original");drop(native);drop(original_directory);
            }
        }
        #[test]
        fn trial_patch_rechecks_custody_before_moving_the_original_note_to_old(){
            let case=Case::new();let setup=trial_setup_request(&case,"patch-custody-setup");let completed=case.mutate(&setup);std::fs::write(case.root.join("scratch/note.txt"),b"old").unwrap();
            let mut mutation=case.request("patch-custody-first","write","scratch/note.txt");mutation.as_object_mut().unwrap().remove("history_owner");mutation["expected_sha256"]=json!(hash(b"old"));mutation["text"]=json!("new");mutation["trial_setup_guard"]=json!({"schema_version":1,"kind":"trial-directory-setup-guard","setup":setup["trial_setup"],"witness":completed["setup_witness"]});
            let control=case.slot(&setup).join("result.json");let preserved=control.with_extension("preserved");let original=std::fs::File::open(&control).unwrap();let identity=platform::identity(&original).unwrap();let raw=std::fs::read(&control).unwrap();
            let mut native=Workspace::new(&case.lease,&case.root);assert_eq!(native.frame(mutation.clone())["type"],"prepared");let fired=Rc::new(RefCell::new(false));let seen=fired.clone();
            let hook=history_test_sync::install(move|point|if matches!(point,history_test_sync::Point::BeforeGuardedSyscall{boundary:"replace-old"}){assert!(!*seen.borrow());*seen.borrow_mut()=true;std::fs::rename(&control,&preserved).unwrap();std::fs::write(&control,&raw).unwrap();assert_ne!(platform::identity(&std::fs::File::open(&control).unwrap()).unwrap(),identity);});
            let reply=native.frame(bound_frame(&mutation,"commit"));drop(hook);assert!(*fired.borrow());assert_ne!(reply["status"],"committed");assert_eq!(std::fs::read(case.root.join("scratch/note.txt")).unwrap(),b"old");assert!(!case.slot(&mutation).join("old").exists());drop(native);drop(original);
        }
        #[test]
        fn original_trial_setup_commit_and_reconcile_account_every_control_read_in_one_meter(){
            let case=Case::new();let request=trial_setup_request(&case,"all-setup-controls");
            let unmetered=Rc::new(RefCell::new(Vec::new()));let bounded=Rc::new(RefCell::new(Vec::new()));let phases=Rc::new(RefCell::new(Vec::new()));let (plain,reads,snapshots)=(unmetered.clone(),bounded.clone(),phases.clone());
            let hook=history_test_sync::install(move|point|match point{
                history_test_sync::Point::UnmeteredRead{name,length}=>plain.borrow_mut().push((name,length)),
                history_test_sync::Point::BoundedRead{name,length}=>reads.borrow_mut().push((name,length)),
                history_test_sync::Point::SetupControlBudget{phase,remaining}=>snapshots.borrow_mut().push((phase,remaining,reads.borrow().iter().map(|(_,n)|n).sum::<usize>())),_=>{},
            });
            let mut native=Workspace::new(&case.lease,&case.root);assert_eq!(native.frame(request.clone())["type"],"prepared");
            let after_prepare=*native.prepared.as_ref().unwrap().setup_budget.borrow();assert_eq!(after_prepare+bounded.borrow().iter().map(|(_,n)|n).sum::<usize>(),16*1024*1024);assert!(after_prepare<16*1024*1024);
            assert_eq!(native.frame(bound_frame(&request,"commit"))["status"],"committed");let after_commit=*native.prepared.as_ref().unwrap().setup_budget.borrow();assert!(after_commit<after_prepare);assert_eq!(after_commit+bounded.borrow().iter().map(|(_,n)|n).sum::<usize>(),16*1024*1024);assert!(unmetered.borrow().is_empty(),"setup commit read unmetered controls: {:?}",unmetered.borrow());drop(native);
            let reconciled=case.slot(&request).join("reconciled.json");assert!(!reconciled.exists());
            // First independent command creates the authentic sidecar; its reads keep one meter.
            bounded.borrow_mut().clear();unmetered.borrow_mut().clear();phases.borrow_mut().clear();
            let mut first_recovery=Workspace::new(&case.lease,&case.root);assert_eq!(first_recovery.frame(read_frame(&request,"reconcile"))["type"],"reconcile_ready");assert_eq!(first_recovery.frame(bound_frame(&request,"complete_reconcile"))["status"],"committed");drop(first_recovery);
            assert!(unmetered.borrow().is_empty(),"first setup reconcile read unmetered controls: {:?}",unmetered.borrow());assert_eq!(phases.borrow().len(),2);assert_eq!(phases.borrow()[0].0,"reconcile-ready");assert_eq!(phases.borrow()[1].0,"reconcile-complete");assert!(phases.borrow()[1].1<phases.borrow()[0].1);
            for (_,remaining,read_bytes) in phases.borrow().iter(){assert_eq!(remaining+read_bytes,16*1024*1024,"admitted continuation must retain the first meter");}
            assert!(bounded.borrow().iter().all(|(_,n)|*n<=65536));assert!(bounded.borrow().iter().any(|(name,_)|name=="owner.json"));assert!(bounded.borrow().iter().any(|(name,_)|name=="result.json"));
            assert!(reconciled.is_file());
            // A distinct command now reads that real sidecar; release the first lease before opening it.
            bounded.borrow_mut().clear();unmetered.borrow_mut().clear();phases.borrow_mut().clear();let mut recovery=Workspace::new(&case.lease,&case.root);assert_eq!(recovery.frame(read_frame(&request,"reconcile"))["type"],"reconcile_ready");assert_eq!(recovery.frame(bound_frame(&request,"complete_reconcile"))["status"],"committed");drop(recovery);drop(hook);
            assert!(unmetered.borrow().is_empty(),"setup reconcile read unmetered controls: {:?}",unmetered.borrow());assert_eq!(phases.borrow().len(),2);assert_eq!(phases.borrow()[0].0,"reconcile-ready");assert_eq!(phases.borrow()[1].0,"reconcile-complete");assert!(phases.borrow()[1].1<phases.borrow()[0].1);
            for (_,remaining,read_bytes) in phases.borrow().iter(){assert_eq!(remaining+read_bytes,16*1024*1024,"admitted continuation must retain the first meter");}
            assert!(bounded.borrow().iter().all(|(_,n)|*n<=65536));assert!(bounded.borrow().iter().any(|(name,_)|name=="owner.json"));assert!(bounded.borrow().iter().any(|(name,_)|name=="result.json"));assert!(bounded.borrow().iter().any(|(name,_)|name=="reconciled.json"));
        }
        #[test]
        fn original_trial_setup_oversized_controls_are_bounded_before_commit_and_during_reconcile(){
            for phase in ["commit","reconcile","complete_reconcile"]{for name in ["request.json","content.json","effect.json","result.json","reconciled.json"]{
                if phase=="commit"&&!matches!(name,"request.json"|"content.json")||phase=="reconcile"&&name=="reconciled.json"{continue;}
                let case=Case::new();let request=trial_setup_request(&case,&format!("oversize-{phase}-{name}"));let mut native=Workspace::new(&case.lease,&case.root);assert_eq!(native.frame(request.clone())["type"],"prepared");
                if phase!="commit"{assert_eq!(native.frame(bound_frame(&request,"commit"))["status"],"committed");drop(native);native=Workspace::new(&case.lease,&case.root);}
                let unmetered=Rc::new(RefCell::new(Vec::new()));let bounded=Rc::new(RefCell::new(Vec::new()));let rejected=Rc::new(RefCell::new(Vec::new()));let phases=Rc::new(RefCell::new(Vec::new()));let (plain,reads,denied,snapshots)=(unmetered.clone(),bounded.clone(),rejected.clone(),phases.clone());
                let hook=history_test_sync::install(move|point|match point{history_test_sync::Point::UnmeteredRead{name,length}=>plain.borrow_mut().push((name,length)),history_test_sync::Point::BoundedRead{name,length}=>reads.borrow_mut().push((name,length)),history_test_sync::Point::BoundedRejected{name,length}=>denied.borrow_mut().push((name,length)),history_test_sync::Point::SetupControlBudget{phase,remaining}=>snapshots.borrow_mut().push((phase,remaining,reads.borrow().iter().map(|(_,n)|n).sum::<usize>())),_=>{}});
                if phase=="complete_reconcile"{assert_eq!(native.frame(read_frame(&request,"reconcile"))["type"],"reconcile_ready");}
                let control=case.slot(&request).join(name);let mut raw=std::fs::read(&control).unwrap_or_else(|_|b"{}".to_vec());raw.resize(65537,b' ');std::fs::write(&control,raw).unwrap();let before=state(&case.base);
                let reply=native.frame(if phase=="commit"{bound_frame(&request,"commit")}else if phase=="reconcile"{read_frame(&request,"reconcile")}else{bound_frame(&request,"complete_reconcile")});drop(hook);
                assert_ne!(reply["status"],"committed");assert_ne!(reply["type"],"reconcile_ready");assert!(unmetered.borrow().is_empty(),"{phase}/{name} read unmetered controls: {:?}",unmetered.borrow());assert!(bounded.borrow().iter().all(|(_,n)|*n<=65536));assert!(bounded.borrow().iter().map(|(_,n)|n).sum::<usize>()<=16*1024*1024);
                assert!(rejected.borrow().iter().any(|(control,n)|control==name&&*n>65536),"must reject the reached oversized original control: {phase}/{name} {:?}",rejected.borrow());
                if phase=="commit"{assert!(!case.root.join("scratch").exists());}else{assert_eq!(state(&case.base),before,"reconcile refusal must not repair controls");}
                for (_,remaining,read_bytes) in phases.borrow().iter(){assert_eq!(remaining+read_bytes,16*1024*1024);}
            }}
        }
        #[test]
        fn missing_setup_custody_does_not_select_a_large_ordinary_request_read(){
            for kind in ["lookup","reconcile"]{
                let case=Case::new();let request=trial_setup_request(&case,&format!("missing-custody-{kind}"));case.mutate(&request);
                std::fs::rename(case.lease.join(".onepix-workspace-completions-v1"),case.lease.join("preserved-setup-custody")).unwrap();
                let control=case.slot(&request).join("request.json");let mut raw=std::fs::read(&control).unwrap();raw.resize(65537,b' ');std::fs::write(&control,raw).unwrap();let before=state(&case.base);
                let bounded=Rc::new(RefCell::new(Vec::new()));let unmetered=Rc::new(RefCell::new(Vec::new()));let rejected=Rc::new(RefCell::new(false));let (reads,plain,denied)=(bounded.clone(),unmetered.clone(),rejected.clone());
                let hook=history_test_sync::install(move|point|match point{history_test_sync::Point::BoundedRead{name,length}=>reads.borrow_mut().push((name,length)),history_test_sync::Point::UnmeteredRead{name,length}=>plain.borrow_mut().push((name,length)),history_test_sync::Point::BoundedRejected{name,length} if name=="request.json"&&length==65537=>*denied.borrow_mut()=true,_=>{}});
                let reply=Workspace::new(&case.lease,&case.root).frame(read_frame(&request,kind));drop(hook);assert_ne!(reply["status"],"exact-effect-proof");assert_ne!(reply["type"],"reconcile_ready");assert!(*rejected.borrow());assert!(unmetered.borrow().is_empty());assert!(bounded.borrow().iter().all(|(_,n)|*n<=65536));assert!(!bounded.borrow().iter().any(|(name,_)|name=="request.json"));assert_eq!(state(&case.base),before);
            }
        }
        #[test]
        fn ambiguous_setup_original_refuses_oversized_control_before_any_wide_read(){
            for missing_custody in [false,true]{for kind in ["lookup","reconcile"]{
                let case=Case::new();let request=trial_setup_request(&case,&format!("ambiguous-{missing_custody}-{kind}"));let mut original=Workspace::new(&case.lease,&case.root);assert_eq!(original.frame(request.clone())["type"],"prepared");
                if missing_custody{assert_eq!(original.frame(bound_frame(&request,"commit"))["status"],"committed");}drop(original);
                let custody=case.lease.join(".onepix-workspace-completions-v1");if missing_custody{std::fs::rename(custody,case.lease.join("preserved-setup-custody")).unwrap();}else{assert!(!custody.exists(),"real prepared setup has no intent before commit");assert!(!case.root.join("scratch").exists());}
                let slot=case.slot(&request);let mut raw=std::fs::read(slot.join("request.json")).unwrap();assert!(raw.len()<=65536);raw.resize(65537,b' ');std::fs::write(slot.join("request.json"),raw).unwrap();
                let mut discriminator:Value=serde_json::from_slice(&std::fs::read(slot.join("content.json")).unwrap()).unwrap();assert!(discriminator["sha256"].is_null());discriminator["sha256"]=json!(hash(b"ordinary-looking"));discriminator["byte_count"]=json!(0);let tampered=serde_json::to_vec(&discriminator).unwrap();assert!(tampered.len()<65536);std::fs::write(slot.join("content.json"),tampered).unwrap();
                let before=state(&case.base);let bounded=Rc::new(RefCell::new(Vec::new()));let unmetered=Rc::new(RefCell::new(Vec::new()));let reached=Rc::new(RefCell::new(false));let rejected=Rc::new(RefCell::new(false));let (reads,plain,boundary,denied)=(bounded.clone(),unmetered.clone(),reached.clone(),rejected.clone());
                let hook=history_test_sync::install(move|point|match point{
                    history_test_sync::Point::BoundedRead{name,length}=>{if name=="request.json"{*boundary.borrow_mut()=true;}reads.borrow_mut().push((name,length));},
                    history_test_sync::Point::UnmeteredRead{name,length}=>{if name=="request.json"{*boundary.borrow_mut()=true;}plain.borrow_mut().push((name,length));},
                    history_test_sync::Point::BoundedRejected{name,length} if name=="request.json"&&length==65537=>{*boundary.borrow_mut()=true;*denied.borrow_mut()=true;},_=>{},
                });
                let reply=Workspace::new(&case.lease,&case.root).frame(read_frame(&request,kind));drop(hook);
                assert!(*reached.borrow(),"must reach the actual original request read boundary");assert!(!bounded.borrow().iter().any(|(name,n)|name=="request.json"&&*n>65536),"tampered content must not authorize a wide setup read: {:?}",bounded.borrow());assert!(unmetered.borrow().is_empty());assert!(*rejected.borrow());assert!(bounded.borrow().iter().all(|(_,n)|*n<=65536));
                assert_ne!(reply["status"],"committed");assert_ne!(reply["status"],"exact-effect-proof");assert_ne!(reply["type"],"reconcile_ready");assert!(reply.get("setup_witness").is_none());assert_eq!(state(&case.base),before,"refusal must not repair state, mint proof, or create effect");
            }}
        }
        #[test]
        fn ordinary_large_write_request_keeps_its_frame_limit_after_setup_meter_fix(){
            for unrelated_namespace in [false,true]{
                let case=Case::new();let mut request=case.request("ordinary-large-current-write","write","large.txt");request["expected_sha256"]=Value::Null;request["text"]=json!("x".repeat(100000));let receipt=case.mutate(&request);assert_eq!(receipt["byte_count"],100000);let slot=case.slot(&request);assert!(std::fs::metadata(slot.join("request.json")).unwrap().len()<=65536);assert_eq!(std::fs::read(slot.join("request-text")).unwrap(),vec![b'x';100000]);let control:Value=serde_json::from_slice(&std::fs::read(slot.join("request.json")).unwrap()).unwrap();assert_eq!(control["text_payload"]["byte_count"],100000);assert_eq!(control["text_payload"]["sha256"],hash(&vec![b'x';100000]));assert!(control["request"]["text"].is_null());
                if unrelated_namespace{std::fs::write(case.lease.join(".onepix-workspace-completions-v1"),b"unrelated ordinary namespace").unwrap();}
                let reads=Rc::new(RefCell::new(Vec::new()));let unmetered=Rc::new(RefCell::new(Vec::new()));let (seen,plain)=(reads.clone(),unmetered.clone());let hook=history_test_sync::install(move|point|match point{history_test_sync::Point::BoundedRead{name,length}=>seen.borrow_mut().push((name,length)),history_test_sync::Point::UnmeteredRead{name,length}=>plain.borrow_mut().push((name,length)),_=>{}});
                assert_eq!(Workspace::new(&case.lease,&case.root).frame(request.clone())["status"],"exact-effect-proof");let lookup=Workspace::new(&case.lease,&case.root).frame(read_frame(&request,"lookup"));assert_eq!(lookup["status"],"exact-effect-proof");let mut recovery=Workspace::new(&case.lease,&case.root);assert_eq!(recovery.frame(read_frame(&request,"reconcile"))["type"],"reconcile_ready");assert_eq!(recovery.frame(bound_frame(&request,"complete_reconcile"))["status"],"committed");assert_eq!(std::fs::read(case.root.join("large.txt")).unwrap(),vec![b'x';100000]);drop(hook);assert!(reads.borrow().iter().any(|(name,n)|name=="request-text"&&*n==100000));assert!(reads.borrow().iter().filter(|(name,_)|name=="request.json").all(|(_,n)|*n<=65536));assert!(!unmetered.borrow().iter().any(|(name,_)|name=="request.json"));
            }
        }
        #[test]
        fn incompatible_plain_saved_request_is_refused_without_rewriting_evidence(){
            for kind in ["lookup","reconcile"]{
                let case=Case::new();let request=trial_setup_request(&case,&format!("incompatible-{kind}"));case.mutate(&request);let slot=case.slot(&request);let original:Request=serde_json::from_value(request.clone()).unwrap();let old_format=serde_json::to_vec(&original).unwrap();assert!(old_format.len()<65536);std::fs::write(slot.join("request.json"),old_format).unwrap();let before=state(&case.base);
                let reply=Workspace::new(&case.lease,&case.root).frame(read_frame(&request,kind));assert_ne!(reply["status"],"committed");assert_ne!(reply["status"],"exact-effect-proof");assert_ne!(reply["type"],"reconcile_ready");assert!(case.root.join("scratch").is_dir());assert_eq!(state(&case.base),before,"incompatible evidence must remain intact; no migration or cleanup");
            }
        }
        #[test]
        fn saved_text_payload_requires_exact_bounded_digest_before_original_recovery(){
            for mutation in ["missing","changed","oversized"]{for kind in ["lookup","reconcile"]{
                let case=Case::new();let mut request=case.request("saved-text-binding","write","large.txt");request["expected_sha256"]=Value::Null;request["text"]=json!("x".repeat(100000));case.mutate(&request);let payload=case.slot(&request).join("request-text");
                if mutation=="missing"{std::fs::rename(&payload,payload.with_extension("preserved")).unwrap();}else{std::fs::write(&payload,vec![b'y';if mutation=="oversized"{262145}else{100000}]).unwrap();}
                let before=state(&case.base);let reads=Rc::new(RefCell::new(Vec::new()));let observed=reads.clone();let hook=history_test_sync::install(move|point|if let history_test_sync::Point::BoundedRead{name,length}=point{observed.borrow_mut().push((name,length));});let reply=Workspace::new(&case.lease,&case.root).frame(read_frame(&request,kind));drop(hook);
                assert_ne!(reply["status"],"committed");assert_ne!(reply["status"],"exact-effect-proof");assert_ne!(reply["type"],"reconcile_ready");assert!(reads.borrow().iter().all(|(name,n)|*n<=if name=="request-text"{262144}else{65536}));assert_eq!(std::fs::read(case.root.join("large.txt")).unwrap(),vec![b'x';100000]);assert_eq!(state(&case.base),before);
            }}
        }
        #[test]
        fn history_current_trash_uses_only_bounded_control_reads_after_actual_alias_replacement(){
            let case=Case::new();let request=case.request("bounded-trash","trash","a.txt");let completed=case.mutate(&request);let frame=case.history(&[(&request,&completed,true)]);
            let first=Workspace::new(&case.lease,&case.root).frame(frame.clone());assert_eq!(first["type"],"historical-transition-proof","{first}");assert_eq!(first["proofs"].as_array().unwrap().len(),1);
            let slot=case.slot(&request);let raw=std::fs::read_to_string(slot.join("effect.json")).unwrap();let padded=format!("{}{}"," ".repeat(65537),raw);assert!(padded.len()<262144);
            let calls=Rc::new(RefCell::new(0usize));let unmetered=Rc::new(RefCell::new(Vec::new()));let bounded=Rc::new(RefCell::new(Vec::new()));let rejected=Rc::new(RefCell::new(Vec::new()));let after_alias=Rc::new(RefCell::new(None));
            let (seen,reads,metered,denied,snapshot)=(calls.clone(),unmetered.clone(),bounded.clone(),rejected.clone(),after_alias.clone());let lease=case.lease.clone();let base=case.base.clone();
            let hook=history_test_sync::install(move|point|match point{
                history_test_sync::Point::BeforeTailControls=>{assert_eq!(*seen.borrow(),0);*seen.borrow_mut()+=1;native_alias_replace_control(&lease,&slot,"effect.json",padded.clone());*snapshot.borrow_mut()=Some(state(&base));},
                history_test_sync::Point::UnmeteredRead{name,length}=>reads.borrow_mut().push((name,length)),
                history_test_sync::Point::BoundedRead{name,length}=>metered.borrow_mut().push((name,length)),
                history_test_sync::Point::BoundedRejected{name,length}=>denied.borrow_mut().push((name,length)),
                _=>{},
            });
            let response=Workspace::new(&case.lease,&case.root).frame(frame);drop(hook);
            assert_eq!(*calls.borrow(),1);assert_eq!(response["type"],"error","{response}");assert_eq!(&state(&case.base),after_alias.borrow().as_ref().unwrap());
            // This is the causal RED against the separately instrumented unfixed history
            // reader: its old verify_effect reads the >64KiB actual effect control first.
            // Attribute the tail RED to the reached alias boundary and actual oversized
            // effect read before the whole-request assertion can report a common owner read.
            assert!(!unmetered.borrow().iter().any(|(name,length)|name=="effect.json"&&*length>65536),"reached_before_tail={} unmetered oversized effect.json reads: {:?}",*calls.borrow(),unmetered.borrow());
            assert!(unmetered.borrow().is_empty(),"history used unmetered controls: {:?}",unmetered.borrow());
            assert!(bounded.borrow().iter().any(|(name,length)|name=="owner.json"&&*length<=65536));
            assert!(rejected.borrow().iter().any(|(name,length)|name=="effect.json"&&*length>65536));
            assert!(bounded.borrow().iter().all(|(_,length)|*length<=65536));assert!(bounded.borrow().iter().map(|(_,length)|length).sum::<usize>()<=16*1024*1024);
        }
        #[test]
        fn history_rechecks_earlier_original_controls_after_a_real_distinct_alias_lease_write(){
            for control in ["result.json","effect.json"]{
                let case=Case::new();let mut moved=case.request("batch-move","move","a.txt");moved["destination"]=json!("b.txt");let move_completion=case.mutate(&moved);
                let trashed=case.request("batch-trash","trash","b.txt");let trash_completion=case.mutate(&trashed);let frame=case.history(&[(&moved,&move_completion,false),(&trashed,&trash_completion,true)]);
                let first=Workspace::new(&case.lease,&case.root).frame(frame.clone());assert_eq!(first["type"],"historical-transition-proof");assert_eq!(first["proofs"].as_array().unwrap().len(),2);
                let slot=case.slot(&moved);let raw=std::fs::read_to_string(slot.join(control)).unwrap();let original_identity=platform::opaque(platform::identity(&platform::open_regular_at(&platform::open_root(&slot).unwrap(),&c(control).unwrap()).unwrap()).unwrap());
                let calls=Rc::new(RefCell::new(0usize));let after_alias=Rc::new(RefCell::new(None));let metered=Rc::new(RefCell::new(0usize));let (seen,snapshot,read_bytes)=(calls.clone(),after_alias.clone(),metered.clone());let lease=case.lease.clone();let base=case.base.clone();
                let hook=history_test_sync::install(move|point|match point{
                    history_test_sync::Point::AfterEntry{index:0}=>{assert_eq!(*seen.borrow(),0);*seen.borrow_mut()+=1;native_alias_replace_control(&lease,&slot,control,raw.clone());let replaced=platform::opaque(platform::identity(&platform::open_regular_at(&platform::open_root(&slot).unwrap(),&c(control).unwrap()).unwrap()).unwrap());assert_ne!(replaced,original_identity);*snapshot.borrow_mut()=Some(state(&base));},
                    history_test_sync::Point::BoundedRead{length,..}=>*read_bytes.borrow_mut()+=length,
                    _=>{},
                });
                let response=Workspace::new(&case.lease,&case.root).frame(frame);drop(hook);
                assert_eq!(*calls.borrow(),1);assert_eq!(&state(&case.base),after_alias.borrow().as_ref().unwrap());assert!(*metered.borrow()<=16*1024*1024);
                // Old history-capable Q returns two proofs here; unsupported DTO cannot
                // reach the asserted actual-completion and AfterEntry preconditions.
                assert_eq!(response["type"],"error","changed {control} escaped final read-through: {response}");
            }
        }
        #[test]
        fn history_owner_admission_rejects_oversize_before_reading_controls_or_reaching_tail(){
            let case=Case::new();let request=case.request("owner-budget-trash","trash","a.txt");let completed=case.mutate(&request);let frame=case.history(&[(&request,&completed,true)]);
            let original=Workspace::new(&case.lease,&case.root).frame(frame.clone());assert_eq!(original["type"],"historical-transition-proof");assert_eq!(original["proofs"].as_array().unwrap().len(),1);
            let operations=case.slot(&request).parent().unwrap().to_path_buf();let raw=std::fs::read_to_string(operations.join("owner.json")).unwrap();
            let padded=format!("{}{}"," ".repeat(65537),raw);assert!(padded.len()<262144);
            // Actual admitted alias write, not a fabricated completion or owner receipt.
            // JSON ownership value is unchanged, isolating the admission byte bound.
            native_alias_replace_control(&case.lease,&operations,"owner.json",padded);
            let before=state(&case.base);let unmetered=Rc::new(RefCell::new(Vec::new()));let bounded=Rc::new(RefCell::new(Vec::new()));let rejected=Rc::new(RefCell::new(Vec::new()));let tail=Rc::new(RefCell::new(0usize));
            let (reads,metered,denied,reached)=(unmetered.clone(),bounded.clone(),rejected.clone(),tail.clone());
            let hook=history_test_sync::install(move|point|match point{
                history_test_sync::Point::UnmeteredRead{name,length}=>reads.borrow_mut().push((name,length)),
                history_test_sync::Point::BoundedRead{name,length}=>metered.borrow_mut().push((name,length)),
                history_test_sync::Point::BoundedRejected{name,length}=>denied.borrow_mut().push((name,length)),
                history_test_sync::Point::BeforeTailControls=>*reached.borrow_mut()+=1,
                _=>{},
            });
            let response=Workspace::new(&case.lease,&case.root).frame(frame);drop(hook);assert_eq!(state(&case.base),before);
            // On the unfixed full-history reader this names the actual oversized owner
            // read, rather than confusing a later tail/DTO denial with admission RED.
            assert!(!unmetered.borrow().iter().any(|(name,length)|name=="owner.json"&&*length>65536),"history admission read oversized owner.json: {:?}",unmetered.borrow());
            assert_eq!(response["type"],"error","{response}");assert_eq!(*tail.borrow(),0);
            assert!(rejected.borrow().iter().any(|(name,length)|name=="owner.json"&&*length>65536));
            assert!(unmetered.borrow().is_empty());assert!(bounded.borrow().is_empty());
        }
    }

    #[cfg(all(test, unix))]
    mod saved_request_conflict_tests {
        use super::*;
        use std::{cell::RefCell, rc::Rc};

        #[test]
        fn genuine_precommit_conflict_payload_is_metered_and_request_identity_rechecked() {
            for replace_control in [false, true] {
                let base = std::env::temp_dir().join(format!("onepix-conflict-request-{}-{}-{replace_control}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
                std::fs::create_dir(&base).unwrap();
                let base = std::fs::canonicalize(base).unwrap();
                let root = base.join("root"); let lease = base.join("lease");
                std::fs::create_dir(&root).unwrap(); std::fs::create_dir(&lease).unwrap();
                std::fs::write(root.join("a"), b"occupied").unwrap();
                let request = json!({"schema_version":2,"type":"prepare","operation_id":hash(b"real-precommit-conflict"),"binding_sha256":hash(b"real-precommit-binding"),"lease_id":"conflict-payload","root_identity":platform::opaque(platform::identity(&platform::open_root(&root).unwrap()).unwrap()),"operation":"write","path":"a","expected_sha256":null,"text":"new","max_bytes":8});
                let conflict = Workspace::new(&lease, &root).frame(request.clone());
                assert_eq!(conflict["status"], "conflict");
                let slot = root.join(".onepix").join(operations_namespace(request["root_identity"].as_str().unwrap())).join(request["operation_id"].as_str().unwrap());
                assert!(!slot.join("content.json").exists(), "a real precondition refusal precedes content sealing");
                assert!(!slot.join("effect.json").exists()); assert!(!slot.join("new").exists());
                let raw_request = std::fs::read(slot.join("request.json")).unwrap();
                let control: Value = serde_json::from_slice(&raw_request).unwrap();
                let payload = std::fs::read(slot.join("request-text")).unwrap();
                assert_eq!(payload, b"new"); assert_eq!(control["text_payload"]["sha256"], hash(&payload));
                assert_eq!(control["text_payload"]["byte_count"], 3);
                let held = platform::open_root(&slot).unwrap();
                let original = platform::open_regular_at(&held, &c("request.json").unwrap()).unwrap();
                let original_id = platform::identity(&original).unwrap();
                let reads = Rc::new(RefCell::new(Vec::new())); let plain = Rc::new(RefCell::new(Vec::new()));
                let (seen, unmetered) = (reads.clone(), plain.clone()); let target = slot.clone();
                let hook = history_test_sync::install(move |point| match point {
                    history_test_sync::Point::BoundedRead { name, length } => {
                        if replace_control && name == "request-text" {
                            let bytes = std::fs::read(target.join("request.json")).unwrap();
                            std::fs::rename(target.join("request.json"), target.join("preserved-request.json")).unwrap();
                            std::fs::write(target.join("request.json"), bytes).unwrap();
                        }
                        seen.borrow_mut().push((name, length));
                    }
                    history_test_sync::Point::UnmeteredRead { name, length } => unmetered.borrow_mut().push((name, length)),
                    _ => {}
                });
                let mut budget = 16 * 1024 * 1024;
                let restored = workspace_history::saved_request(&held, &mut budget);
                drop(hook);
                assert!(plain.borrow().is_empty());
                assert_eq!(budget + reads.borrow().iter().map(|(_, length)| length).sum::<usize>(), 16 * 1024 * 1024);
                assert_eq!(reads.borrow().iter().filter(|(name, _)| name == "request.json").count(), 2);
                assert!(reads.borrow().iter().all(|(name, length)| *length <= if name == "request-text" { 262144 } else { 65536 }));
                assert!(reads.borrow().iter().any(|(name, length)| name == "request-text" && *length == 3));
                if replace_control {
                    assert!(matches!(restored, Err(E::IdentityChanged)));
                    let replacement = platform::open_regular_at(&held, &c("request.json").unwrap()).unwrap();
                    assert_ne!(platform::identity(&replacement).unwrap(), original_id);
                    assert_eq!(std::fs::read(slot.join("preserved-request.json")).unwrap(), raw_request);
                } else {
                    assert_eq!(restored.unwrap(), serde_json::from_value::<Request>(request.clone()).unwrap());
                    let lookup = json!({"schema_version":2,"type":"lookup","operation_id":request["operation_id"],"binding_sha256":request["binding_sha256"],"lease_id":request["lease_id"],"root_identity":request["root_identity"]});
                    assert_eq!(Workspace::new(&lease, &root).frame(lookup), conflict);
                }
                assert_eq!(std::fs::read(root.join("a")).unwrap(), b"occupied");
                assert_eq!(std::fs::read(slot.join("request-text")).unwrap(), b"new");
                assert!(!slot.join("content.json").exists()); assert!(!slot.join("effect.json").exists());
                assert_eq!(serde_json::from_slice::<Value>(&std::fs::read(slot.join("result.json")).unwrap()).unwrap(), conflict);
            }
        }
    }

}
pub use implementation::Workspace;
