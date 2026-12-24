/* Selected future observer journals only. Synchronous bounded-tail lossless encoding. */
const fs=require('node:fs'),path=require('node:path'),{gzipSync,gunzipSync}=require('node:zlib'),{createHash}=require('node:crypto');
const LIMIT=32768,hash=bytes=>createHash('sha256').update(bytes).digest('hex'),empty=()=>createHash('sha256');
const manifestPath=file=>file+'.manifest.json',chunkPath=(file,index)=>file+`.chunk-${String(index).padStart(6,'0')}.gz`;
function atomic(file,bytes){const pending=file+'.tmp';fs.writeFileSync(pending,bytes,{flag:'wx'});fs.renameSync(pending,file);}
// In the instrumented desktop cases, replacing two files for every child
// event blocks the very lease timer the test observes. Keep just the current
// chunk and manifest open. Both are still written synchronously on every
// event, with the same checksums. A torn pair cannot pass the reader below.
function activeFile(){
 let name,fd,version;
 function close(){
  if(fd===undefined)return;
  const old=fd;fd=undefined;fs.closeSync(old);
  // Windows may publish final write timestamps only after the last close.
  // Only refresh them for the same file. verify() checks its actual bytes.
  if(process.platform==='win32'&&version){
   const stat=fs.lstatSync(name,{bigint:true});
   check(stat,['dev','ino','size']);
   version=stat;
  }
 }
 function check(stat,fields=['dev','ino','size','mtimeNs','ctimeNs']){
  if(!stat.isFile()||stat.nlink!==1n||fields.some(k=>stat[k]!==version[k]))
   throw Error('observer_journal_active_file_changed');
 }
 function write(next,contents){
  const bytes=Buffer.isBuffer(contents)?contents:Buffer.from(contents);
  if(name!==next){
   close();
   name=next;
   version=undefined;
   fd=fs.openSync(name,'wx+',0o600);
   version=fs.fstatSync(fd,{bigint:true});
  }else{
   check(fs.lstatSync(name,{bigint:true}));
   if(fd===undefined)fd=fs.openSync(name,fs.constants.O_RDWR|(fs.constants.O_NOFOLLOW??0));
   check(fs.fstatSync(fd,{bigint:true}));
  }
  if(fs.writeSync(fd,bytes,0,bytes.length,0)!==bytes.length)throw Error('observer_journal_partial_write');
  if(version.size>BigInt(bytes.length))fs.ftruncateSync(fd,bytes.length);
  version=fs.fstatSync(fd,{bigint:true});
 }
 return {write,close};
}
function createOriginalJournal(file,identity,reuse=false){
 if(fs.existsSync(file)||fs.existsSync(manifestPath(file)))throw Error('observer_journal_already_exists');
 let count=0,totalRaw=0,rawHash=empty(),sealedHash=empty(),sealedBytes=0,chunks=[],current=Buffer.alloc(0),failed;
 const base={schema_version:1,encoding:'gzip-jsonl-chunks-v1',chunk_limit:LIMIT,...identity};
 const tail=reuse?activeFile():undefined,manifest=reuse?activeFile():undefined;
 const writeTail=tail?.write??atomic,writeManifest=manifest?.write??atomic;
 function close(){try{tail?.close();}finally{manifest?.close();}}
 try{writeManifest(manifestPath(file),JSON.stringify({...base,count:0,raw_bytes:0,stored_bytes:0,raw_sha256:hash(current),stored_sha256:hash(current),chunks:[]})+'\n');}
 catch(error){close();throw error;}
 return {append(value){
  if(failed)throw Error('observer_journal_writer_failed');
  try{
   if(value.owner_pid!==identity.owner_pid||value.thread_id!==identity.thread_id||value.sequence!==count)throw Error('observer_journal_owner_or_sequence');
   const raw=Buffer.from(JSON.stringify(value)+'\n');if(raw.length>LIMIT)throw Error('observer_journal_record_limit');
   if(current.length&&current.length+raw.length>LIMIT){const previous=chunks.at(-1),stored=fs.readFileSync(chunkPath(file,previous.index));if(hash(stored)!==previous.stored_sha256)throw Error('observer_journal_sealed_prefix_changed');sealedHash.update(stored);sealedBytes+=stored.length;current=Buffer.alloc(0);}
   const index=current.length?chunks.length-1:chunks.length,first=current.length?chunks[index].first_sequence:count;
   current=Buffer.concat([current,raw]);const stored=gzipSync(current),nextHash=rawHash.copy().update(raw);
   writeTail(chunkPath(file,index),stored);
   const entry={index,first_sequence:first,last_sequence:count,count:count-first+1,raw_bytes:current.length,stored_bytes:stored.length,raw_sha256:hash(current),stored_sha256:hash(stored)};
   const next=[...chunks];next[index]=entry;
   writeManifest(manifestPath(file),JSON.stringify({...base,count:count+1,raw_bytes:totalRaw+raw.length,stored_bytes:sealedBytes+stored.length,raw_sha256:nextHash.copy().digest('hex'),stored_sha256:sealedHash.copy().update(stored).digest('hex'),chunks:next})+'\n');
   chunks=next;rawHash=nextHash;totalRaw+=raw.length;count++;
  }catch(error){failed=error;close();throw error;}
 },verify(){
   close();
   if(failed)throw Error('observer_journal_writer_failed');
   try{
    const result=readOriginalJournal(file),m=result.manifest;
    // Even a complete, self-consistent earlier snapshot must not be accepted
    // as proof that the observer retained everything it actually recorded.
    if(result.encoding!==base.encoding||m.owner_pid!==identity.owner_pid||m.thread_id!==identity.thread_id||
       m.count!==count||m.raw_bytes!==totalRaw||m.raw_sha256!==rawHash.copy().digest('hex')||
       JSON.stringify(m.chunks)!==JSON.stringify(chunks))throw Error('observer_journal_writer_mismatch');
    return result;
   }catch(error){failed=error;throw error;}
 }};
}
function validateRows(bytes,identity,start){
 const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);if(text&&!text.endsWith('\n'))throw Error('observer_journal_truncated');const rows=text?text.slice(0,-1).split('\n').map(line=>JSON.parse(line)):[];
 for(const [i,row] of rows.entries())if(row.sequence!==start+i||row.owner_pid!==identity.owner_pid||row.thread_id!==identity.thread_id)throw Error('observer_journal_sequence_or_owner');return rows;
}
function readOriginalJournal(file){
 if(fs.existsSync(file)){
  if(fs.existsSync(manifestPath(file)))throw Error('observer_journal_ambiguous_encoding');
  const bytes=fs.readFileSync(file),first=bytes.length?JSON.parse(bytes.toString('utf8').split('\n')[0]):{owner_pid:0,thread_id:0};validateRows(bytes,first,0);return {bytes,encoding:'original-raw-jsonl'};
 }
 const m=JSON.parse(fs.readFileSync(manifestPath(file),'utf8'));
 if(m.schema_version!==1||m.encoding!=='gzip-jsonl-chunks-v1'||m.chunk_limit!==LIMIT||!Array.isArray(m.chunks)||!Number.isSafeInteger(m.owner_pid)||!Number.isSafeInteger(m.thread_id))throw Error('observer_journal_manifest');
 const names=fs.readdirSync(path.dirname(file)).filter(name=>name.startsWith(path.basename(file)+'.'));
 if(names.some(name=>name.endsWith('.tmp'))||names.filter(name=>/\.chunk-[0-9]+\.gz$/.test(name)).length!==m.chunks.length)throw Error('observer_journal_incomplete_atomic_update');
 const raw=[],stored=[];let count=0;
 for(const [index,c] of m.chunks.entries()){
  if(c.index!==index||c.first_sequence!==count||!Number.isSafeInteger(c.count)||c.count<1||c.last_sequence!==count+c.count-1)throw Error('observer_journal_chunk_order');
  const member=fs.readFileSync(chunkPath(file,index)),bytes=gunzipSync(member);
  if(!bytes.length||bytes.length>LIMIT||bytes.length!==c.raw_bytes||member.length!==c.stored_bytes||hash(bytes)!==c.raw_sha256||hash(member)!==c.stored_sha256)throw Error('observer_journal_chunk_integrity');
  if(validateRows(bytes,m,count).length!==c.count)throw Error('observer_journal_record_count');count+=c.count;raw.push(bytes);stored.push(member);
 }
 const bytes=Buffer.concat(raw),compressed=Buffer.concat(stored);
 if(count!==m.count||bytes.length!==m.raw_bytes||compressed.length!==m.stored_bytes||hash(bytes)!==m.raw_sha256||hash(compressed)!==m.stored_sha256)throw Error('observer_journal_total_integrity');
 if(compressed.length&&!gunzipSync(compressed).equals(bytes))throw Error('observer_journal_roundtrip');
 return {bytes,encoding:m.encoding,manifest:m};
}
module.exports={createOriginalJournal,readOriginalJournal};
