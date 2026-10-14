#![cfg(windows)]
use onepix_fs_guard::{platform,workspace::Workspace,fs_guard::{GuardedProjectRoot,PublicationRequest,PublicationSession,ProbeOutcome},protocol::{ArtifactSpec,canonical_manifest_sha256,PROTOCOL_VERSION}};
use serde_json::{json,Value};
use sha2::{Digest,Sha256};
use std::path::PathBuf;
fn sha(bytes:&[u8])->String{format!("{:x}",Sha256::digest(bytes))}
struct Fixture{root:PathBuf,lease:PathBuf}
impl Fixture{
 fn new()->Self{static NEXT:std::sync::atomic::AtomicU64=std::sync::atomic::AtomicU64::new(0);let base=std::env::temp_dir().join(format!("onepix-ntfs-{}-{}",std::process::id(),NEXT.fetch_add(1,std::sync::atomic::Ordering::Relaxed)));std::fs::create_dir(&base).unwrap();let root=base.join("project");let lease=base.join("leases");std::fs::create_dir(&root).unwrap();std::fs::create_dir(&lease).unwrap();Self{root:std::fs::canonicalize(root).unwrap(),lease:std::fs::canonicalize(lease).unwrap()}}
 fn session(&self)->Workspace{Workspace::new(&self.lease,&self.root)}
 fn request(&self,id:&str,op:&str,path:&str,expected:Option<&str>)->Value{let root=platform::open_root(&self.root).expect("required fixed local NTFS volume with readable original drive ancestry");json!({"schema_version":2,"type":"prepare","operation_id":sha(id.as_bytes()),"binding_sha256":sha(format!("binding-{id}").as_bytes()),"lease_id":"project-original","root_identity":platform::opaque(platform::identity(&root).unwrap()),"history_owner":{"session_id":"task_session_original","task_id":"task_original","action_id":id,"command_sha256":sha(id.as_bytes())},"operation":op,"path":path,"expected_sha256":expected})}
 fn mutate(&self,r:Value)->Value{let mut session=self.session();let ready=session.frame(r.clone());assert_eq!(ready["type"],"prepared","{ready}");session.frame(json!({"schema_version":2,"type":"commit","operation_id":r["operation_id"],"binding_sha256":r["binding_sha256"]}))}
}
#[test]
fn ntfs_workspace_unicode_copy_move_trash_restore_and_original_reconcile(){
 let f=Fixture::new();let mut r=f.request("write","write","原文.txt",None);r["text"]=json!("original");assert_eq!(f.mutate(r.clone())["status"],"committed");
 let read=json!({"schema_version":2,"type":"lookup","operation_id":r["operation_id"],"binding_sha256":r["binding_sha256"],"lease_id":r["lease_id"],"root_identity":r["root_identity"]});assert_eq!(f.session().frame(read.clone())["status"],"exact-effect-proof");
 {let mut s=f.session();let mut recovery=read;recovery["type"]=json!("reconcile");assert_eq!(s.frame(recovery)["type"],"reconcile_ready");assert_eq!(s.frame(json!({"schema_version":2,"type":"complete_reconcile","operation_id":r["operation_id"],"binding_sha256":r["binding_sha256"]}))["status"],"committed");}
 let mut copy=f.request("copy","copy","原文.txt",Some(&sha(b"original")));copy["destination"]=json!("copy.txt");assert_eq!(f.mutate(copy)["status"],"committed");
 let mut moved=f.request("move","move","copy.txt",Some(&sha(b"original")));moved["destination"]=json!("moved.txt");assert_eq!(f.mutate(moved)["status"],"committed");
 let trash=f.request("trash","trash","moved.txt",Some(&sha(b"original")));assert_eq!(f.mutate(trash.clone())["status"],"committed");
 let mut restore=f.request("restore","restore","moved.txt",Some(&sha(b"original")));restore["destination"]=json!("restored.txt");restore["trash_operation_id"]=trash["operation_id"].clone();assert_eq!(f.mutate(restore)["status"],"committed");assert_eq!(std::fs::read(f.root.join("restored.txt")).unwrap(),b"original");
 let mkdir=f.request("mkdir","mkdir","目录",None);assert_eq!(f.mutate(mkdir)["status"],"committed");
}
#[test]
fn ntfs_original_source_and_parent_share_guards_refuse_actual_replacement(){
 let f=Fixture::new();std::fs::create_dir(f.root.join("folder")).unwrap();std::fs::write(f.root.join("folder/source.txt"),b"original").unwrap();let mut r=f.request("original","move","folder/source.txt",Some(&sha(b"original")));r["destination"]=json!("destination.txt");
 let mut s=f.session();assert_eq!(s.frame(r.clone())["type"],"prepared");
 assert!(std::fs::rename(f.root.join("folder/source.txt"),f.root.join("foreign-source")).is_err());assert!(std::fs::rename(f.root.join("folder"),f.root.join("foreign-parent")).is_err());assert!(std::fs::rename(&f.root,f.root.with_file_name("foreign-root")).is_err());
 assert_eq!(s.frame(json!({"schema_version":2,"type":"commit","operation_id":r["operation_id"],"binding_sha256":r["binding_sha256"]}))["status"],"committed");assert_eq!(std::fs::read(f.root.join("destination.txt")).unwrap(),b"original");
}
#[test]
fn ntfs_reparse_hardlink_ads_and_reserved_components_fail_closed(){
 let f=Fixture::new();let outside=f.root.with_file_name("outside.txt");std::fs::write(&outside,b"outside").unwrap();
 std::os::windows::fs::symlink_file(&outside,f.root.join("link.txt")).expect("symlink privilege or Developer Mode is required; missing capability is not a passing skip");std::fs::hard_link(&outside,f.root.join("hard.txt")).unwrap();
 for (index,name) in ["link.txt","hard.txt","CON","NUL.txt","COM1","stream:payload","trail.","trail "].iter().enumerate(){let mut r=f.request(&format!("reject-{index}"),"write",name,Some(&sha(b"outside")));r["text"]=json!("never");let result=f.session().frame(r);assert_ne!(result["type"],"prepared","unsafe component {name}: {result}");}
 assert_eq!(std::fs::read(outside).unwrap(),b"outside");
}
#[test]
fn ntfs_publication_flushes_exact_media_and_refuses_collision_or_foreign_attempt(){
 let f=Fixture::new();let bytes=b"original artifact";let spec=ArtifactSpec::new(0,"原件.bin".into(),bytes.len() as u64,sha(bytes)).unwrap();let request=PublicationRequest{protocol_version:PROTOCOL_VERSION.into(),project_id:"project-original".into(),task_id:"task-original".into(),output_owner_task_id:"owner-original".into(),attempt_id:"attempt-original".into(),slot:0,manifest_sha256:canonical_manifest_sha256(std::slice::from_ref(&spec))};
 let root=GuardedProjectRoot::open(&f.root).unwrap();let identity=root.opaque_identity();assert!(identity.starts_with("nfi1:windows:"));assert_eq!(identity.len(),62);
 let mut publication=PublicationSession::reserve(root,request.clone()).unwrap();publication.start_artifact(&spec).unwrap();publication.write_artifact(0,bytes).unwrap();publication.finish_artifact(0).unwrap();publication.commit_no_replace().expect("actual NTFS complete file + namespace flush must succeed");
 let root=GuardedProjectRoot::open(&f.root).unwrap();assert!(matches!(root.probe_committed_exact(&request,std::slice::from_ref(&spec)).unwrap(),ProbeOutcome::ExactPublicationProof(_)));assert!(matches!(root.reconcile_original(&request,std::slice::from_ref(&spec)).unwrap(),ProbeOutcome::ExactPublicationProof(_)));
 let foreign=PublicationRequest{attempt_id:"foreign-attempt".into(),..request};assert!(!matches!(root.reconcile_original(&foreign,std::slice::from_ref(&spec)),Ok(ProbeOutcome::ExactPublicationProof(_))));assert_eq!(std::fs::read(f.root.join("onepix-output/owner-original/media/task-original/原件.bin")).unwrap(),bytes);
}

#[test]
fn ntfs_occupied_case_alias_and_two_publication_runs_preserve_original_bytes(){
 let f=Fixture::new();std::fs::write(f.root.join("Case.txt"),b"occupied").unwrap();
 for (index,path) in ["Case.txt","case.txt","../escape.txt","C:\\escape.txt"].iter().enumerate(){let mut request=f.request(&format!("occupied-{index}"),"write",path,None);request["text"]=json!("never overwrite");assert_ne!(f.session().frame(request)["type"],"prepared");}
 assert_eq!(std::fs::read(f.root.join("Case.txt")).unwrap(),b"occupied");
 for (index,task) in ["task-first","task-second"].iter().enumerate(){
  let task=*task;let bytes=task.as_bytes();let spec=ArtifactSpec::new(0,"media.bin".into(),bytes.len() as u64,sha(bytes)).unwrap();
  let request=PublicationRequest{protocol_version:PROTOCOL_VERSION.into(),project_id:"project-original".into(),task_id:task.into(),output_owner_task_id:"owner-original".into(),attempt_id:format!("attempt-{task}"),slot:0,manifest_sha256:canonical_manifest_sha256(std::slice::from_ref(&spec))};
  let mut publication=PublicationSession::reserve(GuardedProjectRoot::open(&f.root).unwrap(),request.clone()).unwrap();publication.start_artifact(&spec).unwrap();publication.write_artifact(0,bytes).unwrap();publication.finish_artifact(0).unwrap();publication.commit_no_replace().unwrap();
  let mut occupied=PublicationSession::reserve(GuardedProjectRoot::open(&f.root).unwrap(),PublicationRequest{attempt_id:format!("foreign-{task}"),slot:(index+1) as u8,..request}).unwrap();occupied.start_artifact(&spec).unwrap();occupied.write_artifact(0,bytes).unwrap();occupied.finish_artifact(0).unwrap();assert!(occupied.commit_no_replace().is_err());
 }
 for task in ["task-first","task-second"]{assert_eq!(std::fs::read(f.root.join(format!("onepix-output/owner-original/media/{task}/media.bin"))).unwrap(),task.as_bytes());}
}
