import {createHash} from "node:crypto";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach,expect,it,vi} from "vitest";
import {canonicalCreationValue,CreationSessionService,compileMediaAssetManifest,assetPublicationIntentSchema} from "@onepix/application";
import {artifactRefSchema,assetPublicationSchema,assetAdoptionReceiptSchema,assetSourceBindingSchema,resourceRefSchema} from "@onepix/domain";
import type {AdoptedImageSource} from "../../../../packages/node-engine/src/internal/utility/assets/adopted-image-sources.js";
import {creationJournalEventSchema,creationResearchGrantSchema,creationResearchImportSchema,type CreationJournalEventV2,type CreationTurnV2} from "@onepix/agent-contracts";
import {FileAssetAdoptionStore,FileAssetPublicationStore,FileCreationResearchStore,FileCreationSessionStore,FileWorkspaceOwnerStore} from "@onepix/persistence";
import {creationFixture} from "../../../../packages/application/test/creation-fixture.js";
import {projectResearchEvidence} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-research-observation.js";
import {creationDurableActionEvidence,boundCreationDurableObservations} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-durable-action-evidence.js";
const roots:string[]=[];afterEach(async()=>{for(const root of roots.splice(0))await rm(root,{recursive:true,force:true});vi.restoreAllMocks();});
const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex"),bytesHash=(value:Uint8Array)=>createHash("sha256").update(value).digest("hex");
const now="2026-09-27T00:00:00Z",clock={now:()=>new Date(now)},id=`task_session_${"a".repeat(26)}`,task="task_durable_import_context",identity="nfi1:darwin:0000000000000001:0000000000000002:00000000000000000000000000000003";
async function fixture(){
 const root=await mkdtemp(join(tmpdir(),"creation-durable-evidence-"));roots.push(root);
 const sessions=new FileCreationSessionStore(root),service=new CreationSessionService({store:sessions,clock});
 await service.create({task_session_id:id,scope:"global",document:creationFixture(),execution_policy:{schema_version:1,mode:"interactive"},resource_catalog_revision:0});
 const state=(await sessions.get(id))!;
 await new FileWorkspaceOwnerStore(root).create({schema_version:2,session_id:id,original_sha256:"a".repeat(64),source:"initialization",source_operation_id:"original",task_id:task,root_id:"root_global",root_identity:identity,root_revision:0,scope:{kind:"global"},created_at:now,writable_prefixes:[""],revision:0,revoked:false});
 const events:CreationJournalEventV2[]=[],data=new Map<string,Uint8Array>(),artifacts={get:vi.fn(async(_task:string,path:string)=>data.get(path))};
 const add=(event_id:string,payload:unknown)=>{const e=creationJournalEventSchema.parse({schema_version:2,task_session_id:id,event_id,sequence:events.length,timestamp:now,document_revision:state.document.revision,stage:state.session.current_stage,payload});events.push(e);return e;};
 const command=(key:string,tool:string,input:unknown)=>{const decision=add(`decision_${key}`,{type:"model.decision",continuation_id:"original_run",request_event_id:`request_${key}`,decision:{schema_version:2,type:"command",assistant_message:"Next I will save this resource",tool:{id:tool,version:"1.0.0"},input}});const action=add(`action_${key}`,{type:"action.intent",continuation_id:"original_run",decision_event_id:decision.event_id,operation_id:`operation_${key}`});return {decision,action};};
 const research=new FileCreationResearchStore(root,clock),grant=creationResearchGrantSchema.parse({schema_version:1,id:`research_grant_${"a".repeat(64)}`,task_session_id:id,work_id:state.document.id,scope:"global",original_owner:{kind:"initialization",operation_id:"original",identity_digest:"a".repeat(64)},request_digest:"a".repeat(64),model_digest:"b".repeat(64),resource_digest:"c".repeat(64),created_at:now,connectors:[],authorization:{schema_version:1,allowed_actions:["browser.download","browser.screenshot"],connectors:[],network_policy:"public_only",budget:{max_operations:null,max_network_requests:null,max_bytes:null,max_time_ms:null,cost_policy:{kind:"bounded",max_cost_microunits:0}}}});
 const imported=async(key:string,source_url:string,bytes=new Uint8Array([1,2,3]),resourceKey?:string)=>{
  const owned=command(key,"browser.download",{schema_version:1,observed:{page_id:`page_${"a".repeat(32)}`,snapshot_epoch:1,viewport_epoch:1},element_id:`element_${key}`}),operation_id=hash({task:id,action:owned.action.event_id,operation:`operation_${key}`}),input_digest=hash({command:{id:"browser.download",version:"1.0.0"},input:owned.decision.payload.type==="model.decision"&&owned.decision.payload.decision.type==="command"?owned.decision.payload.decision.input:{},model_digest:grant.model_digest}),digest=bytesHash(bytes),recordPath=`research/${key}.png`;
  const resource=resourceRefSchema.parse({schema_version:1,id:`res_${(resourceKey?hash(resourceKey):digest).slice(0,26)}`,task_id:task,digest}),artifact=artifactRefSchema.parse({schema_version:1,id:`art_${operation_id.slice(0,26)}`,task_id:task,kind:"image",digest});
  const value=creationResearchImportSchema.parse({schema_version:1,id:`import_${operation_id.slice(0,26)}`,grant_id:grant.id,operation_id,input_digest,task_session_id:id,task_id:task,work_id:state.document.id,scope:"global",source:{kind:"download",source_url,observed:{page_id:`page_${"a".repeat(32)}`,snapshot_epoch:1,viewport_epoch:1},retrieved_at:now,content_digest:digest,content_type:"image/png",rights:"unknown"},workspace:{root_id:"root_global",root_identity:identity,root_revision:0,path:`imports/${key}.png`,native_operation_id:"d".repeat(64),binding_sha256:"e".repeat(64)},resource,media:{artifact,record:{schema_version:1,task_id:task,path:recordPath,kind:"image",created_at:now,sha256:digest,size:bytes.length}},byte_count:bytes.length,committed_at:now});
  data.set(recordPath,bytes);await research.reserve(grant,{operation_id,action_id:owned.action.event_id,input_digest,tool_id:"browser.download",cost:{kind:"known",microunits:0}},async()=>{});await research.publishImport(value);
  const output={imported:value,source:value.source,observation:{page:{text:"A full webpage body that must not enter durable facts"},observed:{page_id:`page_${"a".repeat(32)}`,snapshot_epoch:1,viewport_epoch:1}}};
  await research.finish(grant.id,operation_id,{status:"succeeded",output:JSON.parse(JSON.stringify(output))});const observation=add(`observation_${key}`,{type:"action.observation",continuation_id:"original_run",action_event_id:owned.action.event_id,operation_id:`operation_${key}`,status:"succeeded",output:projectResearchEvidence(JSON.parse(JSON.stringify(output)))});return {...owned,value,observation};
 };
 const publication=async(key:string)=>{
  const owned=command(key,"assets.register",{schema_version:1,operation:"register",asset_id:`asset_${key}`,name:"Published reference",resource:{schema_version:1,id:`res_${"a".repeat(26)}`,task_id:task,digest:"a".repeat(64)}}),operation_id=`asset_command_${hash({session:id,action:owned.action.event_id}).slice(0,40)}`;
  const manifest=compileMediaAssetManifest({asset:{asset_id:`asset_${key}`,scope:{kind:"global"},revision:1},name:"Published reference",entry:{id:"image",path:"image.png",digest:"a".repeat(64),byte_count:3,media_type:"image/png",role:"media",required:true,metadata:{kind:"image",width:1,height:1}}});
  const intent=assetPublicationIntentSchema.parse({schema_version:1,operation_id,publication_task_id:`task_publication_${key}`,source_task_id:task,source_work:{id:state.document.id,revision:state.document.revision,digest:hash(state.document)},version:{...manifest.asset,digest:hash(manifest)},manifest,root_binding:{root_id:"root_global",identity,revision:0,scope:{kind:"global"}},request_digest:"a".repeat(64),payload_digest:"b".repeat(64),source_authorization_digest:hash(owned.action),target_admission_digest:"c".repeat(64),expected_catalog_revision:0});
  const store=new FileAssetPublicationStore(root);await store.createIntent(intent);
  const retained_evidence=await store.retainNativeEvidence(operation_id,{schema_version:1,state:"committed",task_id:intent.publication_task_id,output_owner_task_id:intent.publication_task_id,manifest_sha256:intent.payload_digest,expected_root_identity:identity,expected_project_revision:0,project_id:"project_00000000000000000000000000",artifact_count:1,total_bytes:3,attempt_id:"original_attempt",protocol_version:"2.0",slot:0,prepared_at:now,updated_at:now});
  const receipt=assetPublicationSchema.parse({schema_version:1,operation_id,publication_task_id:intent.publication_task_id,source_task_id:task,source_work:intent.source_work,version:intent.version,root_binding:intent.root_binding,payload_digest:intent.payload_digest,receipt:{outcome:"committed",native_manifest_digest:intent.payload_digest,retained_evidence}});await store.commitReceipt(operation_id,receipt);
  await store.retainCommandEvidence(hash({task,path:`asset-commands/${operation_id}.receipt.json`}),{command:owned.decision.payload.type==="model.decision"&&owned.decision.payload.decision.type==="command"?owned.decision.payload.decision.input:{},action_digest:hash(owned.action),output:{schema_version:1,status:"published",publication:receipt}},async()=>{});
  const observation=add(`observation_${key}`,{type:"action.observation",continuation_id:"original_run",action_event_id:owned.action.event_id,operation_id:`operation_${key}`,status:"succeeded",output:{schema_version:1,status:"published",publication:receipt}});return {...owned,receipt,observation};
 };
 const adopted=async(key:string,asset="pip")=>{
  const version={asset_id:asset,revision:1,digest:hash(asset),scope:{kind:"global" as const}},owned=command(key,"assets.adopt",{schema_version:1,operation:"adopt",version});
  const operation=owned.action.payload.type==="action.intent"?owned.action.payload.operation_id:"",keyed=hash({task_session_id:id,operation_id:operation}),adoptionId=`asset_adopt_${hash({task:`agtask_${hash(id).slice(0,32)}`,key:keyed}).slice(0,40)}`;
  const bytes=new Uint8Array([1,2,3]),digest=bytesHash(bytes),resource=resourceRefSchema.parse({schema_version:1,id:`res_${hash(key).slice(0,26)}`,task_id:task,digest});data.set(resource.id,bytes);
  const request={schema_version:1 as const,id:adoptionId,version,target_task_id:task,target_work:{id:state.document.id,revision:state.document.revision,digest:hash(state.document)},target_scope:{kind:"global" as const}},store=new FileAssetAdoptionStore(root);
  const admission={schema_version:1 as const,request,request_digest:hash(request),source_authorization_digest:"a".repeat(64),target_admission_digest:"b".repeat(64),source_root:{root_id:"root_global",identity,revision:0,scope:{kind:"global" as const}}};
  await store.reserve(admission);const entry={entry_id:"media",source_digest:digest,target:resource,transform:"identity" as const};await store.recordEntry(adoptionId,0,entry);
  const receipt=assetAdoptionReceiptSchema.parse({schema_version:1,id:adoptionId,version,publication_digest:"c".repeat(64),target_task_id:task,target_work:request.target_work,target_scope:request.target_scope,source_authorization_digest:admission.source_authorization_digest,target_admission_digest:admission.target_admission_digest,entries:[entry]});await store.commit(adoptionId,receipt);
  const observation=add(`observation_${key}`,{type:"action.observation",continuation_id:"original_run",action_event_id:owned.action.event_id,operation_id:operation,status:"succeeded",output:receipt});
  return {...owned,receipt,observation,resource};
 };
 const verifyResource=async(ref:ReturnType<typeof resourceRefSchema.parse>)=>{const bytes=data.get(ref.id);if(!bytes||bytesHash(bytes)!==ref.digest)throw Error("changed owned resource bytes");};
 return {root,state,sessions,events,artifacts,data,imported,publication,adopted,verifyResource};
}
it("retains both exact adopted character resources across later operations and restart without repeating adoption",async()=>{
 const f=await fixture(),pip=await f.adopted("pip"),posy=await f.adopted("posy","posy");await f.adopted("pip_again");
 const before=await import("node:fs/promises").then(fs=>fs.readdir(f.root,{recursive:true})),facts=await creationDurableActionEvidence(f);
 expect(facts.truncated).toBe(false);expect(facts.items).toHaveLength(2);
 expect(facts.items.find(row=>row.operation_id==="operation_pip")?.output).toMatchObject({kind:"asset_adoption",status:"adopted",version:pip.receipt.version,adoption_id:pip.receipt.id,entries:[{entry_id:"media",target:pip.resource}],receipt_digest:hash(pip.receipt)});
 expect(facts.items.find(row=>row.operation_id==="operation_posy")?.output).toMatchObject({entries:[{target:posy.resource}]});
 expect(await creationDurableActionEvidence({...f,sessions:new FileCreationSessionStore(f.root)})).toEqual(facts);
 expect(await import("node:fs/promises").then(fs=>fs.readdir(f.root,{recursive:true}))).toEqual(before);
});
it.each(["none","angle","source","adoption"] as const)("retains only the exact verified view binding in durable context: %s",async fault=>{
 const f=await fixture(),row=await f.adopted("view"),artifact=artifactRefSchema.parse({schema_version:1,task_id:task,id:`art_${"v".repeat(26)}`,kind:"image",digest:row.resource.digest});
 const binding=assetSourceBindingSchema.parse({schema_version:1,id:"front_view",asset_id:row.receipt.version.asset_id,source:artifact,origin:{kind:"asset-version",version:row.receipt.version,adoption:row.resource},image:{width:32,height:32,exif_orientation:1},subject:{kind:"unresolved"},known_view:"front"});
 const authority:AdoptedImageSource={adoption:row.resource,adoption_id:row.receipt.id,entry_id:"media",receipt_digest:hash(row.receipt),version:row.receipt.version,task_id:task,work_id:f.state.document.id,scope:{kind:"global"},artifact,binding,record:{schema_version:1,task_id:task,path:"verified.png",kind:"image",created_at:now,sha256:artifact.digest,size:3},media_type:"image/png"};
 const selected=structuredClone(binding);
 if(fault==="angle")selected.known_view="back";
 if(fault==="source")selected.source={...selected.source,digest:"f".repeat(64)};
 if(fault==="adoption"&&selected.origin.kind==="asset-version")selected.origin.adoption={...selected.origin.adoption,digest:"f".repeat(64)};
 const image={entry_id:"media",artifact,binding:selected};
 if(row.observation.payload.type!=="action.observation")throw Error("Observation fixture required");
 row.observation.payload.output=JSON.parse(JSON.stringify({...row.receipt,adopted_images:[image]}));
 const verifyAdoptedImage=vi.fn(async()=>authority),facts=await creationDurableActionEvidence({...f,verifyAdoptedImage});
 expect(verifyAdoptedImage).toHaveBeenCalledWith(artifact,image);
 if(fault==="none"){expect(facts.truncated).toBe(false);expect(facts.items[0]?.output).toMatchObject({adopted_images:[image]});}
 else{expect(facts.items).toEqual([]);expect(facts.truncated).toBe(true);}
});
it.each(["bytes","foreign action","foreign task","revoked"])("does not retain an adoption when its original owner proof fails: %s",async fault=>{
 const f=await fixture(),row=await f.adopted("pip");
 if(fault==="bytes")f.data.set(row.resource.id,new Uint8Array([9]));
 if(fault==="foreign action"&&row.action.payload.type==="action.intent")row.action.payload.operation_id="other_operation";
 if(fault==="foreign task")f.state.document.id="other_work";
 if(fault==="revoked")await new FileWorkspaceOwnerStore(f.root).updateGrant(id,0,{writable_prefixes:[],revoked:true});
 const facts=await creationDurableActionEvidence(f);expect(facts.items).toEqual([]);if(fault!=="foreign action")expect(facts.truncated).toBe(true);
});
it("projects original imported media and native-backed published assets without retaining browser prose or paths",async()=>{
 const f=await fixture(),image=await f.imported("download_a","https://example.org/reference-a.png"),asset=await f.publication("published_a");
 const evidence=await creationDurableActionEvidence(f);
 expect(evidence.truncated).toBe(false);expect(evidence.items).toHaveLength(2);
 expect(evidence.items.find(row=>row.operation_id==="operation_download_a")?.output).toMatchObject({status:"imported",resource:image.value.resource,artifact:image.value.media!.artifact,source_url:image.value.source.source_url,kind:"research_import",research_operation_id:image.value.operation_id,receipt_digest:hash(image.value)});
 expect(evidence.items.find(row=>row.operation_id==="operation_published_a")?.output).toMatchObject({status:"published",version:asset.receipt.version,receipt_digest:hash(asset.receipt)});
 expect(JSON.stringify(evidence)).not.toMatch(/full webpage body|root_identity|native_operation_id|research\/download|Next I will/);
 expect(await creationDurableActionEvidence({...f,sessions:new FileCreationSessionStore(f.root)})).toEqual(evidence);
});
it("deduplicates repeated content before native-byte verification",async()=>{
 const f=await fixture();await f.imported("first","https://example.org/reference.png",new Uint8Array([1,2,3]),"first-ref");await f.imported("again","https://example.org/reference.png",new Uint8Array([1,2,3]),"second-ref");
 const evidence=await creationDurableActionEvidence(f);expect(evidence.items).toHaveLength(1);expect(f.artifacts.get).toHaveBeenCalledTimes(1);
});
it("retains distinct source identities for identical bytes and redacts signed source URLs without losing owned refs",async()=>{
 const f=await fixture();const first=await f.imported("public","https://example.org/reference-a.png"),signed=await f.imported("signed","https://example.org/reference-b.png?token=synthetic-reference-secret");
 await f.imported("other_signed","https://example.org/reference-c.png?token=another-synthetic-reference-secret");
 const evidence=await creationDurableActionEvidence(f);expect(evidence.items).toHaveLength(3);
 expect(evidence.items.find(row=>row.operation_id==="operation_public")?.output).toMatchObject({source_url:first.value.source.source_url});
 expect(evidence.items.find(row=>row.operation_id==="operation_signed")?.output).toMatchObject({resource:signed.value.resource,source_url_digest:hash(signed.value.source.source_url),kind:"research_import",research_operation_id:signed.value.operation_id});
 expect(JSON.stringify(evidence)).not.toContain("synthetic-reference-secret");
});
it("rejects a publication whose native-backed receipt no longer names the original source action",async()=>{
 const f=await fixture(),row=await f.publication("original");const store=new FileAssetPublicationStore(f.root),saved=(await store.load(row.receipt.operation_id))!;
 const {writeAgentRecord}=await import("../../../../packages/persistence/src/agent-record-file.js");
 await writeAgentRecord(f.root,"asset-publications-v1",saved.id,{...saved,intent:{...saved.intent,source_authorization_digest:"f".repeat(64)}});
 expect((await creationDurableActionEvidence(f)).items).toEqual([]);
});
it.each(["foreign work","changed bytes","foreign action","uncommitted publication"] as const)("excludes unverified durable evidence from %s",async mode=>{
 const f=await fixture();
 if(mode==="uncommitted publication"){
  const row=await f.publication("published_a");const {recordFileName}=await import("../../../../packages/persistence/src/agent-record-file.js");const {writeFile}=await import("node:fs/promises");await writeFile(join(f.root,"asset-native-evidence-v1",recordFileName(row.receipt.receipt.retained_evidence.record_id)),"{}");
 }else{
  const row=await f.imported("download_a","https://example.org/reference.png");
  if(mode==="foreign work")f.state.document.id="another_work";
  if(mode==="changed bytes")f.data.set(row.value.media!.record.path,new Uint8Array([4,5,6]));
  if(mode==="foreign action"){const payload=row.action.payload;if(payload.type!=="action.intent")throw Error("action missing");payload.operation_id="foreign_operation";}
 }
 expect((await creationDurableActionEvidence(f)).items).toEqual([]);
});
it("bounds verified facts to32 and16KiB with explicit truncation without slicing proof strings",()=>{
 const observation=(index:number,text="small"):CreationTurnV2["observations"][number]=>({operation_id:`completed_${index}`,tool:{id:"creation.application",version:"1.0.0"},status:"succeeded",output:{receipt_digest:hash(index),source_url:`https://example.org/${text}`}});
 const many=boundCreationDurableObservations(Array.from({length:40},(_,i)=>observation(i)));expect(many.items).toHaveLength(32);expect(many.truncated).toBe(true);expect(Buffer.byteLength(JSON.stringify(many))).toBeLessThanOrEqual(16*1024);
 const wide=boundCreationDurableObservations([observation(1,"a".repeat(9000)),observation(2,"b".repeat(9000))]);expect(wide.items).toHaveLength(1);expect(wide.truncated).toBe(true);expect(JSON.stringify(wide.items)).toContain("a".repeat(9000));expect(Buffer.byteLength(JSON.stringify(wide))).toBeLessThanOrEqual(16*1024);
});
