const {appendFileSync,readFileSync,existsSync}=require('node:fs');
const {gzipSync,gunzipSync}=require('node:zlib');
const {createHash}=require('node:crypto');
const writers=new Map();
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
/** Only future fixture transcripts. The index is part of the original evidence. */
function inspect(file){
 const stored=readFileSync(file+'.gz'),indexText=readFileSync(file+'.index.jsonl','utf8');
 if(!indexText.endsWith('\n'))throw Error('jsonl_index_truncated');
 const index=indexText.trimEnd().split('\n').map(line=>JSON.parse(line));
 let offset=0,rawBytes=0;const raw=[],rawHash=createHash('sha256'),storedHash=createHash('sha256');
 for(const [i,row] of index.entries()){
  if(row.count!==i+1||row.offset!==offset||!Number.isSafeInteger(row.length)||row.length<=0||offset+row.length>stored.length)throw Error('jsonl_index_order_or_length');
  const member=stored.subarray(offset,offset+row.length),bytes=gunzipSync(member);
  if(hash(member)!==row.member_sha256||hash(bytes)!==row.record_sha256||bytes.length!==row.record_bytes||bytes.at(-1)!==10)throw Error('jsonl_record_integrity');
  const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);if(text.slice(0,-1).includes('\n'))throw Error('jsonl_record_boundary');JSON.parse(text);
  raw.push(bytes);offset+=member.length;rawBytes+=bytes.length;rawHash.update(bytes);storedHash.update(member);
  if(row.raw_bytes!==rawBytes||row.stored_bytes!==offset||row.raw_sha256!==rawHash.copy().digest('hex')||row.stored_sha256!==storedHash.copy().digest('hex'))throw Error('jsonl_cumulative_integrity');
 }
 if(offset!==stored.length)throw Error('jsonl_unindexed_bytes');
 const bytes=Buffer.concat(raw);if(!gunzipSync(stored).equals(bytes))throw Error('jsonl_whole_stream_integrity');
 return {bytes,count:index.length,rawBytes,storedBytes:offset,rawHash,storedHash};
}
function appendJsonl(file,value){
 let state=writers.get(file);
 if(!state){
  if(existsSync(file))throw Error('jsonl_original_raw_file_is_immutable');
  state=existsSync(file+'.gz')||existsSync(file+'.index.jsonl')?inspect(file):{count:0,rawBytes:0,storedBytes:0,rawHash:createHash('sha256'),storedHash:createHash('sha256')};
  writers.set(file,state);
 }
 if(state.failed)throw Error('jsonl_original_writer_failed');
 try{
  const json=JSON.stringify(value);if(json===undefined)throw Error('jsonl_record_required');
  const raw=Buffer.from(json+'\n'),member=gzipSync(raw),offset=state.storedBytes;
  appendFileSync(file+'.gz',member);
  state.count++;state.rawBytes+=raw.length;state.storedBytes+=member.length;state.rawHash.update(raw);state.storedHash.update(member);
  appendFileSync(file+'.index.jsonl',JSON.stringify({count:state.count,offset,length:member.length,record_bytes:raw.length,record_sha256:hash(raw),member_sha256:hash(member),raw_bytes:state.rawBytes,stored_bytes:state.storedBytes,raw_sha256:state.rawHash.copy().digest('hex'),stored_sha256:state.storedHash.copy().digest('hex')})+'\n');
 }catch(error){state.failed=true;throw error;}
}
module.exports={appendJsonl,readJsonl:file=>inspect(file).bytes.toString('utf8')};
