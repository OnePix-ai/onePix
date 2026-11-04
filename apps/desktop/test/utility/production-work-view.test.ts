import {NativeProductionWorkView} from "../../../../packages/node-engine/src/internal/utility/short-drama/work-view.js";
import {expect,it} from "vitest";
import {dramaStoryboardHostFixture} from "./drama-storyboard-host-fixture.js";
import {dramaProductionHostFixture} from "./drama-production-host-fixture.js";
import {creationAdmissionIdentity} from "@onepix/agent-contracts";
import {shortDramaPipelineInputSchema} from "@onepix/application";
import {NativeProductionFiles,productionDigest} from "../../../../packages/node-engine/src/internal/utility/short-drama/files.js";
import {NativeProductionStageStore} from "../../../../packages/node-engine/src/internal/utility/short-drama/records.js";
it("reads an authenticated old failed recipe without rerunning new execution preflight or generating media",async()=>{
 const {f,input,options}=await dramaProductionHostFixture(),admission=f.f.admission,state=f.f.state,signal=new AbortController().signal;
 input.shots[0]!.start_states[0]!.pose+=" old invalid start";expect(shortDramaPipelineInputSchema.safeParse(input).success).toBe(false);
 admission.request={schema_version:1,pipeline_id:"short-drama",pipeline_version:"1.0.0",input:JSON.parse(JSON.stringify(input))};admission.input_digest=productionDigest(admission.request);admission.identity_digest=productionDigest(creationAdmissionIdentity(admission));
 const script=input.screenplay.kind==="inline"?input.screenplay.value:undefined;if(!script)throw Error("inline fixture required");
 const files=new NativeProductionFiles({...options,task_id:admission.task_id,admit:async()=>{}}),stages=new NativeProductionStageStore({...options,admission});
 await stages.retain("screenplay",{reference:await files.putJson(script,signal),value:script},signal);
 const before=f.submits(),view=new NativeProductionWorkView({...options,admission:async()=>admission,state:async()=>state});
 const result=await view.read(admission.task_session_id,signal);expect(result?.roles).toHaveLength(2);expect(result?.dialogue).toHaveLength(2);expect(result?.assessment).toBe("not-assessed");expect(f.submits()).toBe(before);
});
it("projects original named assets and canonical screenplay, with no model effects during preview verification",async()=>{
 const {NativeProductionWorkView}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/work-view.js"),{f,options,owner}=await dramaStoryboardHostFixture(),admission=f.f.f.f.admission,active=new AbortController().signal;await owner.produce(admission,active);const state=f.f.f.f.state;
 const view=new NativeProductionWorkView({...options,admission:async()=>admission,state:async()=>state});const summary=await view.read(admission.task_session_id,active);expect(summary?.assets).toHaveLength(3);expect(summary?.roles).toHaveLength(2);expect(summary?.dialogue).toHaveLength(2);expect(summary?.boards).toHaveLength(3);expect(summary?.assessment).toBe("not-assessed");const before=f.f.f.submits();expect(await view.verifyPreview(admission.task_session_id,state.document.revision,summary!.assets[0]!.views[0]!.artifact,active)).toBe(true);expect(f.f.f.submits()).toBe(before);
 await expect(view.verifyPreview("task_session_foreign",state.document.revision,summary!.assets[0]!.views[0]!.artifact,active)).rejects.toThrow();
});
it("reads the exact original child admission selected by a series even when the child session has a newer producer",async()=>{
 const {f,options,owner}=await dramaStoryboardHostFixture(),admission=f.f.f.f.admission,active=new AbortController().signal;await owner.produce(admission,active);const state=f.f.f.f.state,newer={...admission,task_id:`task_${"n".repeat(26)}`,operation_id:"newer_producer"},view=new NativeProductionWorkView({...options,admission:async()=>newer,state:async()=>state});await expect(view.read(admission.task_session_id,active)).rejects.toThrow("production_stage_original_owner");expect((await view.readAdmission(admission,active))?.boards).toHaveLength(3);const forged={...admission,operation_id:"forged"};await expect(view.readAdmission(forged,active)).rejects.toThrow();
});
