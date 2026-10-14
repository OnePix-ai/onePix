/* Selected future observer journals only. Synchronous bounded-tail lossless encoding. */
const fs=require('node:fs'),path=require('node:path'),{gzipSync,gunzipSync}=require('node:zlib'),{createHash}=require('node:crypto');
const LIMIT=32768,hash=bytes=>createHash('sha256').update(bytes).digest('hex'),empty=()=>createHash('sha256');
const manifestPath=file=>file+'.manifest.json',chunkPath=(file,index)=>file+`.chunk-${String(index).padStart(6,'0')}.gz`;
function atomic(file,bytes){const pending=file+'.tmp';fs.writeFileSync(pending,bytes,{flag:'wx'});fs.renameSync(pending,file);}
function createOriginalJournal(file,identity){
 if(fs.existsSync(file)||fs.existsSync(manifestPath(file)))throw Error('observer_journal_already_exists');
 let count=0,totalRaw=0,rawHash=empty(),sealedHash=empty(),sealedBytes=0,chunks=[],current=Buffer.alloc(0),failed;
 const base={schema_version:1,encoding:'gzip-jsonl-chunks-v1',chunk_limit:LIMIT,...identity};
 atomic(manifestPath(file),JSON.stringify({...base,count:0,raw_bytes:0,stored_bytes:0,raw_sha256:hash(current),stored_sha256:hash(current),chunks:[]})+'\n');
 return {append(value){
  if(failed)throw Error('observer_journal_writer_failed');
  try{
   if(value.owner_pid!==identity.owner_pid||value.thread_id!==identity.thread_id||value.sequence!==count)throw Error('observer_journal_owner_or_sequence');
   const raw=Buffer.from(JSON.stringify(value)+'\n');if(raw.length>LIMIT)throw Error('observer_journal_record_limit');
   if(current.length&&current.length+raw.length>LIMIT){const previous=chunks.at(-1),stored=fs.readFileSync(chunkPath(file,previous.index));if(hash(stored)!==previous.stored_sha256)throw Error('observer_journal_sealed_prefix_changed');sealedHash.update(stored);sealedBytes+=stored.length;current=Buffer.alloc(0);}
   const index=current.length?chunks.length-1:chunks.length,first=current.length?chunks[index].first_sequence:count;
   current=Buffer.concat([current,raw]);const stored=gzipSync(current),nextHash=rawHash.copy().update(raw);
   atomic(chunkPath(file,index),stored);
   const entry={index,first_sequence:first,last_sequence:count,count:count-first+1,raw_bytes:current.length,stored_bytes:stored.length,raw_sha256:hash(current),stored_sha256:hash(stored)};
   const next=[...chunks];next[index]=entry;
   atomic(manifestPath(file),JSON.stringify({...base,count:count+1,raw_bytes:totalRaw+raw.length,stored_bytes:sealedBytes+stored.length,raw_sha256:nextHash.copy().digest('hex'),stored_sha256:sealedHash.copy().update(stored).digest('hex'),chunks:next})+'\n');
   chunks=next;rawHash=nextHash;totalRaw+=raw.length;count++;
  }catch(error){failed=error;throw error;}
 },verify(){if(failed)throw Error('observer_journal_writer_failed');return readOriginalJournal(file);}};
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
