import {z} from "zod";
import {createHash} from "node:crypto";
import {mkdtemp,readdir,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach,expect,it} from "vitest";
import {AgentCommandRegistry,type AgentCommandRunContext} from "@onepix/agent-execution";
import {assetWorkspaceCommandSchema,creationJournalEventSchema} from "@onepix/agent-contracts";
import {canonicalCreationValue} from "@onepix/application";
import {FileAssetPublicationStore} from "@onepix/persistence";
import {recordFileName} from "../../../../packages/persistence/src/agent-record-file.js";
import {createCreatorAssetCommands} from "../../../../packages/node-engine/src/internal/utility/assets/commands.js";
import {AssetManagementAdmissions} from "../../../../packages/node-engine/src/internal/utility/assets/management-admission.js";
import type {CreationResourceExecution} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-runner-factory.js";
const roots:string[]=[];afterEach(async()=>{await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})));});
const scope={kind:"global" as const},session=`task_session_${"a".repeat(26)}`,ownerTask=`task_${"a".repeat(26)}`,version={scope,asset_id:"cup",revision:1,digest:"a".repeat(64)},hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex"),textHash=(value:string)=>createHash("sha256").update(value).digest("hex");
async function fixture(message="Create a video with Cup",operation:"archive"|"copy"|"adopt"="archive",preflightOnly=false){
 const root=await mkdtemp(join(tmpdir(),"onepix-asset-rejection-"));roots.push(root);let bridgeCalls=0,effects=0;
 const command=assetWorkspaceCommandSchema.parse(operation==="archive"?{schema_version:1,operation,version,expected_lifecycle_revision:0}:operation==="adopt"?{schema_version:1,operation,version}:{schema_version:1,operation,version,asset_id:"copy_cup"});
 const evidence={task_session_id:session,event_id:"user",sequence:0,message,digest:textHash(message),scope},action=creationJournalEventSchema.parse({schema_version:2,task_session_id:session,event_id:"action",sequence:1,timestamp:"2026-10-23T00:00:00Z",document_revision:0,stage:"brief",payload:{type:"action.intent",continuation_id:"run",decision_event_id:"decision",operation_id:"operation"}});
 const execution={task_session_id:session,action,access:{actor:"agent",task_scope:scope,allow_global:true},management_evidence:evidence,original:{document:{id:"work"},local_tool_policy:{asset_access:{read_global:true,write_global:false,read_projects:[]},asset_publication:{write_global:false}}},revalidate:async()=>undefined} as unknown as CreationResourceExecution;
 const definitions=createCreatorAssetCommands({root,binding:{resolve:async()=>execution} as never,bridge:{assetAdmission:async()=>{bridgeCalls++;return{schema_version:1,...(preflightOnly?{preflight_only:true}:{}),task_session_id:session,task_id:ownerTask,action_id:action.event_id,action_digest:hash(action),request_digest:hash(command),work:{id:"work",revision:0,digest:"b".repeat(64)},target_scope:scope,target_root:{scope,root_id:"root_global",identity:`nfi1:darwin:${"1".repeat(16)}:${"2".repeat(16)}:${"3".repeat(32)}`,revision:0},source_scopes:[scope],owner_digest:"c".repeat(64),grant_revision:0};}},flows:{execute:async()=>{effects++;throw Error("effect may have committed");},lookup:async()=>undefined},packages:{} as never,resources:{} as never,artifacts:{} as never});
 const ref={id:`assets.${operation}`,version:"1.0.0" as const},context:AgentCommandRunContext={signal:new AbortController().signal,task:{id:`agtask_${"a".repeat(32)}`,allocated_write_paths:[],allowed_commands:[ref],depends_on:[],goal:"Create",max_retries:0,max_turns:1,required_artifact_kinds:[],skill:{id:"script-to-video",version:"1.0.0"},worker_role:"creator"},autonomy:{allow_safe_local_reads:true,allow_safe_local_writes:true,max_parallel_workers:1},approval:{approval_id:"original",bundle_digest:"a".repeat(64),approved_commands:[ref],budget:{max_approval_points:0,max_cost_microunits:0,max_time_ms:10000,max_tool_calls:10}}};
 const request={schema_version:1 as const,command_id:`cmd_${"b".repeat(32)}`,task_id:context.task.id,command:ref,input:z.json().parse(command),idempotency_key:"d".repeat(64)},admissions=new AssetManagementAdmissions(new FileAssetPublicationStore(root));
 return{root,command,execution,evidence,admissions,request,context,registry:()=>new AgentCommandRegistry(definitions),counts:()=>({bridgeCalls,effects})};
}
it("settles authentic generic-work archive denial through real creator commands and registry in every phase",async()=>{
 const f=await fixture(),expected={status:"succeeded",output:{schema_version:1,saved:false,applied:false,rejection:{code:"scope_denied",reason:"creation_management_action_not_authorized"}}};
 expect(await f.registry().executeCreation(f.request,f.context,false)).toEqual(expected);
 expect(await f.registry().lookupCreation(f.request,f.context)).toEqual(expected);
 expect(await f.registry().executeCreation(f.request,f.context,true)).toEqual(expected);
 expect(f.counts()).toEqual({bridgeCalls:0,effects:0});expect(await readdir(f.root)).toEqual([]);
});
it("does not reinterpret an existing original admission as a definitive no-effect rejection",async()=>{
 const f=await fixture();await f.admissions.admit({execution:f.execution,evidence:f.evidence,command:f.command,target_scope:scope},async()=>undefined);
 expect(await f.registry().executeCreation(f.request,f.context,false)).toMatchObject({status:"unknown"});
 expect(await f.registry().executeCreation(f.request,f.context,true)).toMatchObject({status:"unknown"});expect(f.counts().effects).toBe(0);
});
it("preserves uncertain storage rather than treating unreadable admission as absence",async()=>{
 const f=await fixture(),prior=await f.admissions.admit({execution:f.execution,evidence:f.evidence,command:f.command,target_scope:scope},async()=>undefined),path=join(f.root,"asset-native-evidence-v1",recordFileName(`command_${prior.key}`));
 await writeFile(path,"corrupt");const before=await readdir(join(f.root,"asset-native-evidence-v1"));
 expect(await f.registry().executeCreation(f.request,f.context,false)).toMatchObject({status:"unknown"});expect(await f.registry().executeCreation(f.request,f.context,true)).toMatchObject({status:"unknown"});
 expect(await readdir(join(f.root,"asset-native-evidence-v1"))).toEqual(before);expect(f.counts()).toEqual({bridgeCalls:0,effects:0});
});
it("keeps a post-admission effect failure unknown and never resubmits it on recovery",async()=>{
 const f=await fixture("Copy Cup asset in library","copy");expect(await f.registry().executeCreation(f.request,f.context,false)).toMatchObject({status:"unknown"});expect(f.counts().effects).toBe(1);
 expect(await f.registry().executeCreation(f.request,f.context,true)).toMatchObject({status:"unknown"});expect(f.counts().effects).toBe(1);
});

it("settles original target and read-scope denials before bridge admission",async()=>{
 const wrongTarget=await fixture("Archive Other asset");
 expect(await wrongTarget.registry().executeCreation(wrongTarget.request,wrongTarget.context,false)).toMatchObject({status:"succeeded",output:{applied:false,rejection:{reason:"creation_management_target_not_identified"}}});
 const deniedScope=await fixture("Archive Cup asset");
 Object.assign(deniedScope.execution.original.local_tool_policy!,{asset_access:{read_global:false,write_global:false,read_projects:[]}});
 expect(await deniedScope.registry().executeCreation(deniedScope.request,deniedScope.context,false)).toMatchObject({status:"succeeded",output:{applied:false,rejection:{reason:"asset_source_scope_denied"}}});
 expect(await deniedScope.registry().executeCreation(deniedScope.request,deniedScope.context,true)).toMatchObject({status:"succeeded",output:{applied:false,rejection:{reason:"asset_source_scope_denied"}}});
 for(const f of [wrongTarget,deniedScope]){expect(f.counts()).toEqual({bridgeCalls:0,effects:0});expect(await readdir(f.root)).toEqual([]);}
});

it("settles authoritative absence of any original user event without creating effects or state",async()=>{
 const f=await fixture();Object.assign(f.execution,{management_evidence:undefined});const expected={status:"succeeded",output:{schema_version:1,saved:false,applied:false,rejection:{code:"scope_denied",reason:"creation_management_original_evidence_required"}}};
 expect(await f.registry().executeCreation(f.request,f.context,false)).toEqual(expected);expect(await f.registry().lookupCreation(f.request,f.context)).toEqual(expected);expect(await f.registry().executeCreation(f.request,f.context,true)).toEqual(expected);
 expect(f.counts()).toEqual({bridgeCalls:0,effects:0});expect(await readdir(f.root)).toEqual([]);
});

it("never accepts a diagnostic-only host proof as target execution authority",async()=>{
 const f=await fixture("Create a video with Cup","adopt",true);
 expect(await f.registry().executeCreation(f.request,f.context,false)).toMatchObject({status:"unknown"});
 expect(f.counts()).toEqual({bridgeCalls:1,effects:0});expect(await readdir(f.root)).toEqual([]);
});
