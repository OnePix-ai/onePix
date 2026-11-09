import {afterEach,expect,it,vi} from "vitest";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {assetWorkspaceAdmissionSchema,assetWorkspaceCommandSchema,creationJournalEventSchema} from "@onepix/agent-contracts";
import {FileWorkspaceOwnerStore,FsArtifactStore,FsTaskWorkspaceStore,FileCreationJournalStore} from "@onepix/persistence";
import {assetAdoptionFixture,assetFixtureHash} from "../../../../packages/application/test/asset-adoption-fixture.js";
import {recordFileName} from "../../../../packages/persistence/src/agent-record-file.js";
import {NativeAssetCommandFlows} from "../../../../packages/node-engine/src/internal/utility/assets/command-flows.js";
import {createCreatorAssetCommands} from "../../../../packages/node-engine/src/internal/utility/assets/commands.js";
import type {CreationResourceExecution} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-runner-factory.js";
const roots:string[]=[];
afterEach(async()=>{await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})));});
const signal=new AbortController().signal,scope={kind:"project" as const,project_id:`project_${"a".repeat(26)}`},session=`task_session_${"a".repeat(26)}`,task=`task_${"a".repeat(26)}`;
async function fixture(){
 const root=await mkdtemp(join(tmpdir(),"onepix-asset-command-preflight-"));roots.push(root);
 const source=assetAdoptionFixture(scope),command=assetWorkspaceCommandSchema.parse({schema_version:1,operation:"promote",asset_id:"cup",version:source.publication.version});
 const action=creationJournalEventSchema.parse({schema_version:2,task_session_id:session,event_id:"action",sequence:1,timestamp:"2026-11-08T00:00:00Z",document_revision:0,stage:"final",payload:{type:"action.intent",continuation_id:"run",decision_event_id:"decision",operation_id:"operation"}});
 let reads=0,effects=0,beforeRead=async()=>{};let nativeRecord:import("@onepix/persistence").ProjectOutputIntentRecordV1|undefined;
 const execution={task_session_id:session,action,revalidate:async()=>{}} as CreationResourceExecution;
 const owners=new FileWorkspaceOwnerStore(root);
 await owners.create({schema_version:2,session_id:session,task_id:task,original_sha256:"a".repeat(64),source:"initialization",source_operation_id:"initialize",root_id:"root_project",root_identity:source.publication.root_binding.identity,root_revision:0,scope,created_at:"2026-11-08T00:00:00Z",writable_prefixes:[],revision:0,revoked:false});
 const admission=assetWorkspaceAdmissionSchema.parse({schema_version:1,task_session_id:session,task_id:task,action_id:action.event_id,action_digest:assetFixtureHash(action),request_digest:assetFixtureHash(command),work:{id:"work",revision:0,digest:"b".repeat(64)},target_scope:{kind:"global"},target_root:{scope:{kind:"global"},root_id:"root_global",identity:source.publication.root_binding.identity,revision:0},source_scopes:[scope],owner_digest:"a".repeat(64),grant_revision:0});
 const forbidden=async():Promise<never>=>{effects++;throw Error("unexpected publication effect");};
 const create=(publicationHook?:()=>void,unpublished?:ConstructorParameters<typeof NativeAssetCommandFlows>[0]["unpublished"])=>{const clock={now:()=>new Date("2026-11-08T00:00:00Z")},flows=new NativeAssetCommandFlows({root,...(unpublished?{unpublished}:{}),resources:{} as never,artifacts:publicationHook?new FsArtifactStore(join(root,"tasks"),clock):{put:forbidden,putStream:forbidden} as never,packages:{open:async()=>{reads++;await beforeRead();return source.manifest;},readEntry:async(_publication:unknown,entry:{id:string})=>source.bytes[entry.id as keyof typeof source.bytes]} as never,workspaces:publicationHook?new FsTaskWorkspaceStore(join(root,"tasks")):{load:async()=>undefined,create:forbidden},clock,publisher:{complete:publicationHook?async(_task,check)=>{publicationHook();await check?.();throw Error("native publication boundary");}:forbidden},intents:{load:async()=>nativeRecord},admit:async()=>{if(publicationHook)return admission;throw Error("original publication boundary");},inspect:forbidden});flows.publications.findPublication=async()=>source.publication;return flows;};
 const operation=`asset_command_${assetFixtureHash({session,action:action.event_id}).slice(0,40)}`,proofKey=assetFixtureHash({task,path:`asset-commands/${operation}.json`});
 return{root,command,execution,owners,admission,create,operation,proofKey,setNativeRecord:(value:typeof nativeRecord)=>{nativeRecord=value;},counts:()=>({reads,effects}),beforeRead:(hook:()=>Promise<void>)=>{beforeRead=hook;}};
}
it("seals a missing promotion proof before publication and preserves that failure across restarts",async()=>{
 const f=await fixture(),flows=f.create();
 expect(await flows.lookup(f.command,f.execution)).toBeUndefined();
 const commands=createCreatorAssetCommands({root:f.root,flows,binding:{resolve:async()=>f.execution} as never,bridge:{assetAdmission:async()=>{throw Error("recovery cannot dispatch");}},packages:{} as never,resources:{} as never,artifacts:{} as never});
 expect(await commands.find(command=>command.id==="assets.promote")!.settlePreflight!(f.command,{signal} as never)).toMatchObject({code:"asset_publication_not_started",retryable:true});
 expect(await f.create().lookup(f.command,f.execution)).toMatchObject({status:"failed",output:{applied:false,rejection:{code:"asset_publication_not_started"}}});
 expect(await f.create().execute(f.command as never,f.execution,f.admission,async()=>{},signal)).toMatchObject({applied:false});
 expect(f.counts()).toEqual({reads:0,effects:0});expect(await flows.publications.load(f.operation)).toBeUndefined();
});
it("fences abandoned preparation before native intent while retaining its immutable proof",async()=>{
 const f=await fixture(),flows=f.create();
 await expect(flows.execute(f.command as never,f.execution,f.admission,async()=>{},signal)).rejects.toThrow("original publication boundary");
 const proof=await flows.publications.commandEvidence(f.proofKey) as {intent:import("@onepix/application").AssetPublicationIntentV1};
 expect(await f.create().settlePreflight(f.command,f.execution,signal)).toMatchObject({code:"asset_publication_not_started"});
 expect(await f.create().lookup(f.command,f.execution)).toMatchObject({status:"failed",output:{applied:false}});
 await expect(flows.publications.createIntent(proof.intent)).rejects.toThrow("asset_publication_not_started");
 expect(await flows.publications.commandEvidence(f.proofKey)).toEqual(proof);expect(f.counts().effects).toBe(0);
});
it("keeps an original native publication intent uncertain instead of claiming no effects",async()=>{
 const f=await fixture(),flows=f.create();
 await expect(flows.execute(f.command as never,f.execution,f.admission,async()=>{},signal)).rejects.toThrow("original publication boundary");
 const proof=await flows.publications.commandEvidence(f.proofKey) as {intent:import("@onepix/application").AssetPublicationIntentV1};
 await flows.publications.createIntent(proof.intent);
 expect(await f.create().settlePreflight(f.command,f.execution,signal)).toBeUndefined();
 expect(await f.create().lookup(f.command,f.execution)).toBeUndefined();expect(f.counts().effects).toBe(0);
});
it("waits for the original publication lease and preserves a native intent that wins",async()=>{
 const f=await fixture(),flows=f.create();
 await expect(flows.execute(f.command as never,f.execution,f.admission,async()=>{},signal)).rejects.toThrow("original publication boundary");
 const proof=await flows.publications.commandEvidence(f.proofKey) as {intent:import("@onepix/application").AssetPublicationIntentV1};
 const started=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
 const publishing=flows.publications.withPublication({operation_id:f.operation} as never,async()=>{started.resolve();await release.promise;await flows.publications.createIntent(proof.intent);});
 await started.promise;const recovering=f.create().settlePreflight(f.command,f.execution,signal);release.resolve();await publishing;
 expect(await recovering).toBeUndefined();expect(await f.create().lookup(f.command,f.execution)).toBeUndefined();
});
it("preserves a preparation proof that wins the race after recovery reads its absence",async()=>{
 const f=await fixture(),flows=f.create(),read=flows.publications.commandEvidence.bind(flows.publications);let injected=false;
 flows.publications.commandEvidence=async key=>{const value=await read(key);if(key===f.proofKey&&!injected){injected=true;await expect(f.create().execute(f.command as never,f.execution,f.admission,async()=>{},signal)).rejects.toThrow("original publication boundary");}return value;};
 expect(await flows.settlePreflight(f.command,f.execution,signal)).toBeUndefined();
 expect(await f.create().lookup(f.command,f.execution)).toBeUndefined();expect(f.counts().effects).toBe(0);
});
it("fences an executor that is still reading its immutable source when recovery settles the original",async()=>{
 const f=await fixture(),flows=f.create(),started=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
 f.beforeRead(async()=>{started.resolve();await release.promise;});
 const running=flows.execute(f.command as never,f.execution,f.admission,async()=>{},signal);
 await started.promise;expect(await f.create().settlePreflight(f.command,f.execution,signal)).toBeDefined();release.resolve();
 await expect(running).rejects.toThrow("asset_command_identity_conflict");expect(f.counts().effects).toBe(0);expect(await flows.publications.load(f.operation)).toBeUndefined();
});
it("does not turn corrupted or revoked evidence into a no-effect settlement",async()=>{
 const f=await fixture(),flows=f.create();await flows.publications.retainCommandEvidence(f.proofKey,{unreadable:true},async()=>{});
 await writeFile(join(f.root,"asset-native-evidence-v1",recordFileName(`command_${f.proofKey}`)),"corrupt");
 await expect(flows.settlePreflight(f.command,f.execution,signal)).rejects.toThrow();
 const revoked=await fixture();await revoked.owners.updateGrant(session,0,{writable_prefixes:[],revoked:true});
 await expect(revoked.create().settlePreflight(revoked.command,revoked.execution,signal)).rejects.toThrow("asset_command_lookup_scope");
 expect(await revoked.create().publications.commandEvidence(revoked.proofKey)).toBeUndefined();
});
it("uses the original signal inside the native lease callback after full owner admission",async()=>{
 const f=await fixture();let inLease=false;
 const flows=f.create(()=>{inLease=true;});
 await expect(flows.execute(f.command as never,f.execution,f.admission,async()=>{if(inLease)throw Error("duplicate full admission inside native frame fence");},signal)).rejects.toThrow("native publication boundary");
});
it("rejects an original command signal cancelled while waiting for its native lease",async()=>{
 const f=await fixture(),controller=new AbortController(),flows=f.create(()=>controller.abort(Error("original command cancelled")));
 await expect(flows.execute(f.command as never,f.execution,f.admission,async()=>{},controller.signal)).rejects.toThrow("original command cancelled");
});
it("seals a reserved intent only inside the supplied native output absence guard",async()=>{
 const f=await fixture(),flows=f.create();await expect(flows.execute(f.command as never,f.execution,f.admission,async()=>{},signal)).rejects.toThrow("original publication boundary");
 const proof=await flows.publications.commandEvidence(f.proofKey) as {intent:import("@onepix/application").AssetPublicationIntentV1};await flows.publications.createIntent(proof.intent);
 let guarded=false;const recovery=f.create(undefined,{withAbsent:async(_intent,seal)=>{guarded=true;return seal({verify:async()=>{},assertActive:()=>{}});}});
 expect(await recovery.settlePreflight(f.command,f.execution,signal)).toMatchObject({code:"asset_publication_not_started"});expect(guarded).toBe(true);
 expect(await recovery.lookup(f.command,f.execution)).toMatchObject({status:"failed",output:{applied:false}});
 await expect(flows.publications.createIntent(proof.intent)).rejects.toThrow("asset_publication_not_started");
});
it("does not commit a reserved-intent fence after its native root lease is lost",async()=>{
 const f=await fixture(),flows=f.create();await expect(flows.execute(f.command as never,f.execution,f.admission,async()=>{},signal)).rejects.toThrow("original publication boundary");
 const proof=await flows.publications.commandEvidence(f.proofKey) as {intent:import("@onepix/application").AssetPublicationIntentV1};await flows.publications.createIntent(proof.intent);
 const recovery=f.create(undefined,{withAbsent:async(_intent,seal)=>seal({verify:async()=>{throw Error("native root lease lost");},assertActive:()=>{throw Error("native root lease lost");}})});
 await expect(recovery.settlePreflight(f.command,f.execution,signal)).rejects.toThrow("native root lease lost");
 expect(await flows.publications.unpublishedRejection(proof.intent)).toBeUndefined();
});
it("rechecks the root lease at native record prepare after the asynchronous admission",async()=>{
 const f=await fixture(),flows=f.create();await expect(flows.execute(f.command as never,f.execution,f.admission,async()=>{},signal)).rejects.toThrow("original publication boundary");
 const proof=await flows.publications.commandEvidence(f.proofKey) as {intent:import("@onepix/application").AssetPublicationIntentV1};await flows.publications.createIntent(proof.intent);let lost=false;
 const recovery=f.create(undefined,{withAbsent:async(_intent,seal)=>seal({verify:async()=>{},assertActive:()=>{if(lost)throw Error("native root lease lost after admission");}})});
 const retain=recovery.publications.retainCommandEvidence.bind(recovery.publications);recovery.publications.retainCommandEvidence=(id,value,admit,assertActive)=>retain(id,value,async()=>{await admit();lost=true;},assertActive);
 await expect(recovery.settlePreflight(f.command,f.execution,signal)).rejects.toThrow();
 expect(await flows.publications.unpublishedRejection(proof.intent)).toBeUndefined();
});
it("closes only an expired explicitly resumed command while preserving unknown native effects",async()=>{
 const f=await fixture(),flows=f.create();await expect(flows.execute(f.command as never,f.execution,f.admission,async()=>{},signal)).rejects.toThrow("original publication boundary");
 const proof=await flows.publications.commandEvidence(f.proofKey) as {intent:import("@onepix/application").AssetPublicationIntentV1};await flows.publications.createIntent(proof.intent);const before=await flows.publications.load(f.operation);
 f.setNativeRecord({state:"retained"} as never);Object.assign(f.execution,{phase:"lookup",original:{local_tool_policy:{schema_version:1,max_time_ms:300000}},continuation:{timestamp:"2026-11-07T23:50:00Z"}});
 let explicit=false,probes=0,conflict=true;
 const control=creationJournalEventSchema.parse({...f.execution.action,event_id:"continue",sequence:5,payload:{type:"control.notice",text:"Continue creation: {}"}});
 const head=vi.spyOn(FileCreationJournalStore.prototype,"readHead").mockResolvedValue(undefined),visit=vi.spyOn(FileCreationJournalStore.prototype,"visit").mockImplementation(async(_id,consume)=>{if(explicit)consume(control);});
 const recovery=f.create(undefined,{withAbsent:async()=>undefined,probeUnverified:async()=>{probes++;return conflict?{code:"original_asset_publication_unverified",retryable:false,original_effect_status:"unknown",retained_native_intent:true}:undefined;}} as never);
 try{
  expect(await recovery.lookup(f.command,f.execution,signal)).toBeUndefined();expect(probes).toBe(0);
  explicit=true;Object.assign(f.execution,{continuation:{timestamp:"2026-11-08T00:00:00Z"}});expect(await recovery.lookup(f.command,f.execution,signal)).toBeUndefined();expect(probes).toBe(0);
  Object.assign(f.execution,{continuation:{timestamp:"2026-11-07T23:50:00Z"}});
  const failed=await recovery.lookup(f.command,f.execution,signal);expect(failed).toMatchObject({status:"failed",output:{original_effect_status:"unknown",retained_native_intent:true}});expect(failed!.output).not.toHaveProperty("applied");
  conflict=false;expect(await recovery.lookup(f.command,f.execution,signal)).toBeUndefined();expect(await flows.publications.load(f.operation)).toEqual(before);expect(f.counts().effects).toBe(0);
 }finally{head.mockRestore();visit.mockRestore();}
});
