import {expect,it} from "vitest";
import {creationStateSchema,canonicalCreationValue,type CreationStateV2} from "@onepix/application";
import {seriesCreationDocumentSchema,resourceRefSchema} from "@onepix/domain";
import {createHash} from "node:crypto";
import {resolveSeriesAuthoringOwner} from "../../../../packages/node-engine/src/internal/utility/series/authoring-owner.js";
import {creationAdmissionIdentity} from "@onepix/agent-contracts";
import {fixture as providerFixture} from "./creation-provider-recovery-fixture.js";
import {seriesProductionFixture} from "../../../../packages/application/test/series-production-fixture.js";

function fixture(){
 const document=seriesCreationDocumentSchema.parse({schema_version:2,work_kind:"series",id:"series_work",revision:0,brief:{title:"Series",objective:"Three episodes",language:"en"},artifacts:[],resource_bindings:[],series:{}});
 let state:CreationStateV2|undefined=creationStateSchema.parse({schema_version:2,revision:0,document,session:{task_session_id:`task_session_${"a".repeat(26)}`,scope:"global",execution_policy:{schema_version:1,mode:"direct",submitted_input_revision:0},current_stage:"brief",phase:"working",confirmations:[],resource_catalog_revision:0,created_at:"2026-11-10T00:00:00Z",updated_at:"2026-11-10T00:00:00Z"},undo_stack:[],redo_stack:[],receipts:[],operations:[]});
 let allowed=true;
 return{read:async()=>state&&structuredClone(state),authorize:async()=>{if(!allowed)throw Error("owner_revoked");},state:()=>state!,set:(value:CreationStateV2|undefined)=>{state=value;},revoke:()=>{allowed=false;}};
}
it("binds fresh authoring to the actual current document identity",async()=>{
 const f=fixture(),proof=await resolveSeriesAuthoringOwner(f);
 expect(proof).toMatchObject({fresh:true,work:{id:"series_work",revision:0,digest:createHash("sha256").update(canonicalCreationValue(f.state().document)).digest("hex")}});
 await expect(proof!.check()).resolves.toBeUndefined();
});
it.each(["manifest","plan","run","delivery"] as const)("does not reseal state when the owned work retains %s",async field=>{
 const f=fixture(),state=f.state();if(state.document.work_kind!=="series")throw Error("series");state.document.series[field]=resourceRefSchema.parse({schema_version:1,task_id:"task_original",id:`res_${"r".repeat(26)}`,digest:"a".repeat(64)});
 expect((await resolveSeriesAuthoringOwner(f))!.fresh).toBe(false);
});
it("does not classify a previous admitted operation as a fresh story",async()=>{
 const f=fixture();f.state().operations.push({id:"original",stage:"brief",document_revision:0,input_revision:0,input_digest:"a".repeat(64),capability:"series-production",resource_versions:[],estimated_cost:{kind:"unknown"},provider_id:"desktop_pipeline",authorization:{input_revision:0,approved_plan_revision:null,max_calls:null,max_cost_microunits:0},status:"prepared",created_at:"2026-11-10T00:00:00Z",updated_at:"2026-11-10T00:00:00Z"});
 expect((await resolveSeriesAuthoringOwner(f))!.fresh).toBe(false);
});
it("reads a checkpoint only from the verified completion selected by the current work",async()=>{
 const f=fixture(),state=f.state(),{input}=await seriesProductionFixture(["E1"]),{admission}=providerFixture();
 if(state.document.work_kind!=="series")throw Error("series");
 const digest=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
 state.session.scope="project";state.session.project_id=input.manifest.project_id;
 admission.scope="project";admission.project_id=state.session.project_id;admission.task_session_id=state.session.task_session_id;
 admission.document=structuredClone(state.document);
 input.work={id:state.document.id,revision:state.document.revision,digest:digest(state.document)};
 admission.request={schema_version:1,pipeline_id:"series-production",pipeline_version:"1.0.0",input:JSON.parse(canonicalCreationValue(input))};
 admission.input_digest=digest(admission.request);admission.identity_digest=digest(creationAdmissionIdentity(admission));
 state.document.series.delivery=resourceRefSchema.parse({schema_version:1,task_id:admission.task_id,id:`res_${"r".repeat(26)}`,digest:"a".repeat(64)});
 state.document.revision++;
 let authorized=true;
 const authority=await resolveSeriesAuthoringOwner({...f,retained:{readOriginal:async(taskId:string)=>taskId===admission.task_id?admission:undefined,authorize:async()=>{if(!authorized)throw Error("delivery_revoked");},signal:new AbortController().signal}});
 await expect(authority!.readRetainedInputState?.("series_A","E1")).resolves.toEqual(input.scripts[0]!.context.input_state);
 await expect(authority!.readRetainedInputState?.("other_series","E1")).resolves.toBeUndefined();
 authorized=false;
 await expect(authority!.readRetainedInputState?.("series_A","E1")).rejects.toThrow("delivery_revoked");
});
it.each(["revision","content","session","missing","revoked","committed"] as const)("invalidates an authoring owner after %s changes",async boundary=>{
 const f=fixture(),proof=(await resolveSeriesAuthoringOwner(f))!;
 if(boundary==="revision")f.state().document.revision++;
 if(boundary==="content")f.state().document.brief.objective="Changed intent";
 if(boundary==="session")f.state().session.task_session_id=`task_session_${"b".repeat(26)}`;
 if(boundary==="missing")f.set(undefined);
 if(boundary==="revoked")f.revoke();
 if(boundary==="committed"){
  const document=f.state().document;
  if(document.work_kind==="series")document.series.plan=resourceRefSchema.parse({schema_version:1,task_id:"task_committed",id:`res_${"r".repeat(26)}`,digest:"a".repeat(64)});
 }
 await expect(proof.check()).rejects.toThrow();
});
