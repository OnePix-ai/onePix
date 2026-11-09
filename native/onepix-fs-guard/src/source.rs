//! Read-only original-handle admission. No lease, receipt, write, or path rebinding.
use crate::platform::{self,FileIdentity};
use base64::{engine::general_purpose::STANDARD,Engine};
use serde::Deserialize;
use serde_json::{json,Value};
use sha2::{Digest,Sha256};
use std::{ffi::CString,fs::File,io::{Read,Seek,SeekFrom},path::{Path,PathBuf}};
#[derive(Deserialize)]
#[serde(tag="type",deny_unknown_fields)]
pub enum Frame {
    #[serde(rename="open")]
    Open{schema_version:u32,root_identity:Option<String>,path:Option<String>,max_bytes:u64,#[serde(default)]metadata_only:bool,#[serde(default)]entry_kind:Option<String>},
    #[serde(rename="entry")]
    Entry{schema_version:u32,name:String,entry_kind:String},
    #[serde(rename="read")]
    Read{schema_version:u32,offset:u64,length:u32},
    #[serde(rename="verify")]
    Verify{schema_version:u32},
    #[serde(rename="continuity")]
    Continuity{schema_version:u32},
    #[serde(rename="keepalive")]
    Keepalive{schema_version:u32},
    #[serde(rename="release")]
    Release{schema_version:u32},
}
struct Link {parent:File,name:CString,id:FileIdentity,directory:bool}
struct Opened {is_file:bool,_pins:Vec<File>,_ancestors:Vec<File>,root:FileIdentity,links:Vec<Link>,file:File,id:FileIdentity,size:u64,digest:Option<String>}
pub struct Session {path:PathBuf,original:File,opened:Option<Opened>,released:bool,metadata_entries:u32}
impl Session {
    pub fn new(path:&Path,original:File)->Self {Self{path:path.into(),original,opened:None,released:false,metadata_entries:0}}
    pub fn released(&self)->bool {self.released}
    pub fn handle(&mut self,frame:Frame)->Result<Option<Value>,&'static str> {
        let version=match &frame{Frame::Open{schema_version,..}|Frame::Entry{schema_version,..}|Frame::Read{schema_version,..}|Frame::Verify{schema_version}|Frame::Continuity{schema_version}|Frame::Keepalive{schema_version}|Frame::Release{schema_version}=>*schema_version};
        if version!=2||self.released{return Err("source_protocol_invalid")}
        if let Frame::Open{root_identity,path,max_bytes,metadata_only,entry_kind,..}=frame {
            if self.opened.is_some()||max_bytes>1073741824||(!metadata_only&&entry_kind.is_some())||(metadata_only&&path.is_none()&&entry_kind.as_deref()!=Some("directory"))||(metadata_only&&(max_bytes!=0||!matches!(entry_kind.as_deref(),Some("file"|"directory")))){return Err("source_protocol_invalid")}
            let (root,ancestors)=platform::retained_root(&self.path).map_err(|error|match error{platform::NativeError::NotFound=>"source_root_missing",_=>"source_root_invalid"})?;
            let root_id=platform::identity(&root).map_err(|_|"source_root_invalid")?;
            if let Some(expected)=root_identity.as_ref(){if *expected!=platform::opaque(root_id){return Err("source_identity_changed")}}
            if path.is_some()&&root_identity.is_none(){return Err("source_authority_invalid")}
            let mut links=Vec::new();let mut pins=Vec::new();let mut file=root;
            if let Some(relative)=path {
                if !valid_path(&relative){return Err("source_path_invalid")}
                let parts:Vec<_>=relative.split('/').collect();
                for (index,part) in parts.iter().enumerate(){
                    let name=CString::new(*part).map_err(|_|"source_path_invalid")?;
                    let directory=index+1!=parts.len() || (metadata_only&&entry_kind.as_deref()==Some("directory"));
                    let child=if directory{platform::open_dir_at(&file,&name)}else{platform::open_regular_at(&file,&name)}.map_err(|_|"source_entry_invalid")?;
                    let id=platform::identity(&child).map_err(|_|"source_entry_invalid")?;
                    if id.volume!=root_id.volume||id.mount!=root_id.mount{return Err("source_volume_invalid")}
                    pins.push(platform::pin_directory(&file).map_err(|_|"source_identity_changed")?);
                    links.push(Link{parent:file,name,id,directory});file=child;
                }
            } else if max_bytes!=0 {return Err("source_protocol_invalid")}
            let id=platform::identity(&file).map_err(|_|"source_entry_invalid")?;
            if platform::identity(&self.original).map_err(|_|"source_handle_invalid")?!=id{return Err("source_identity_changed")}
            let is_file=!links.is_empty()&&!(metadata_only&&entry_kind.as_deref()==Some("directory"));
            let size=if is_file{platform::verify_regular(&file).map_err(|_|"source_entry_invalid")?;file.metadata().map_err(|_|"source_entry_invalid")?.len()}else{0};
            if (metadata_only&&size>9007199254740991)||(!metadata_only&&size>max_bytes){return Err("source_bytes_exceeded")}
            let digest=if is_file&&!metadata_only{Some(digest(&mut file,size)?)}else{None};
            if !is_file{pins.push(platform::pin_directory(&file).map_err(|_|"source_identity_changed")?);}
            self.opened=Some(Opened{is_file,_pins:pins,_ancestors:ancestors,root:root_id,links,file,id,size,digest});
            self.stable()?;
            return Ok(Some(self.observation("opened")?))
        }
        self.stable()?;
        match frame {
            Frame::Continuity{..}=>{
                let opened=self.opened.as_ref().ok_or("source_not_open")?;
                if opened.is_file || !opened.links.is_empty() || opened.id!=opened.root {return Err("source_authority_invalid")}
                let digest=platform::directory_continuity(&opened.file).map_err(|_|"source_continuity_unavailable")?;
                self.stable()?;
                Ok(Some(json!({"schema_version":2,"type":"continuity","root_identity":platform::opaque(opened.root),"digest":digest})))
            },
            Frame::Entry{name,entry_kind,..}=>{
                let opened=self.opened.as_ref().ok_or("source_not_open")?;
                if opened.is_file || !valid_path(&name) || name.contains('/') || !matches!(entry_kind.as_str(),"file"|"directory"){return Err("source_authority_invalid")}
                if self.metadata_entries>=5000{return Err("source_entries_exceeded")}self.metadata_entries+=1;
                let component=CString::new(name.as_str()).map_err(|_|"source_path_invalid")?;
                let directory=entry_kind=="directory";
                let child=match if directory{platform::open_dir_at(&opened.file,&component)}else{platform::open_regular_at(&opened.file,&component)}{
                    Ok(child)=>child,
                    Err(platform::NativeError::NotFound)=>{self.stable()?;return Err("source_entry_missing")},
                    Err(_)=>return Err("source_entry_invalid"),
                };
                let id=platform::identity(&child).map_err(|_|"source_entry_invalid")?;
                if id.volume!=opened.root.volume || id.mount!=opened.root.mount{return Err("source_volume_invalid")}
                let size=if directory{0}else{platform::verify_regular(&child).map_err(|_|"source_entry_invalid")?;child.metadata().map_err(|_|"source_entry_invalid")?.len()};
                if size>9007199254740991{return Err("source_bytes_exceeded")}
                platform::revalidate_at(&opened.file,&component,id,directory).map_err(|_|"source_identity_changed")?;self.stable()?;
                Ok(Some(json!({"schema_version":2,"type":"entry","name":name,"entry_kind":entry_kind,"identity":platform::opaque(id),"byte_count":size})))
            }
            Frame::Read{offset,length,..}=>{
                let opened=self.opened.as_mut().ok_or("source_not_open")?;
                if opened.digest.is_none()||length>262144||length==0||offset.checked_add(length as u64).filter(|end|*end<=opened.size).is_none(){return Err("source_read_invalid")}
                let mut bytes=vec![0;length as usize];opened.file.seek(SeekFrom::Start(offset)).map_err(|_|"source_read_failed")?;
                opened.file.read_exact(&mut bytes).map_err(|_|"source_read_failed")?;
                self.stable()?;
                Ok(Some(json!({"schema_version":2,"type":"chunk","offset":offset,"data_base64":STANDARD.encode(bytes)})))
            }
            Frame::Verify{..}=>{
                let opened=self.opened.as_mut().ok_or("source_not_open")?;
                if let Some(expected)=opened.digest.as_ref(){if digest(&mut opened.file,opened.size)?!=*expected{return Err("source_content_changed")}}
                self.stable()?;Ok(Some(self.observation("verified")?))
            }
            Frame::Keepalive{..}=>Ok(None),
            Frame::Release{..}=>{self.released=true;Ok(Some(json!({"schema_version":2,"type":"released"})))},
            _=>Err("source_protocol_invalid")
        }
    }
    fn observation(&self,kind:&str)->Result<Value,&'static str>{let o=self.opened.as_ref().ok_or("source_not_open")?;Ok(json!({"schema_version":2,"type":kind,"root_identity":platform::opaque(o.root),"identity":platform::opaque(o.id),"byte_count":o.size,"sha256":o.digest}))}
    fn stable(&self)->Result<(),&'static str>{
        let o=self.opened.as_ref().ok_or("source_not_open")?;
        let root=platform::open_root(&self.path).map_err(|_|"source_identity_changed")?;
        if platform::identity(&root).map_err(|_|"source_identity_changed")?!=o.root||platform::identity(&self.original).map_err(|_|"source_identity_changed")?!=o.id||platform::identity(&o.file).map_err(|_|"source_identity_changed")?!=o.id{return Err("source_identity_changed")}
        for link in &o.links{platform::revalidate_at(&link.parent,&link.name,link.id,link.directory).map_err(|_|"source_identity_changed")?;}
        if o.is_file{platform::verify_regular(&o.file).map_err(|_|"source_identity_changed")?;if o.file.metadata().map_err(|_|"source_identity_changed")?.len()!=o.size{return Err("source_identity_changed")}}
        Ok(())
    }
}
fn digest(file:&mut File,size:u64)->Result<String,&'static str>{
    file.seek(SeekFrom::Start(0)).map_err(|_|"source_read_failed")?;let mut remaining=size;let mut hash=Sha256::new();let mut bytes=[0;65536];
    while remaining>0{let amount=(remaining as usize).min(bytes.len());file.read_exact(&mut bytes[..amount]).map_err(|_|"source_read_failed")?;hash.update(&bytes[..amount]);remaining-=amount as u64;}
    Ok(format!("{:x}",hash.finalize()))
}
fn valid_path(path:&str)->bool{
    !path.is_empty()&&path.len()<=4096&&path.split('/').count()<=32&&path.split('/').all(|part|{
        !part.is_empty()&&!matches!(part,"."|"..")&&!part.contains(['\\',':','\0'])&&!part.ends_with([' ','.'])&&!part.chars().any(char::is_control)
    })
}
