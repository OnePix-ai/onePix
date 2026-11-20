import {afterEach,expect,it,vi} from "vitest";
import {FilePipelineRunCompositionStore} from "@onepix/persistence";
import {DesktopPipelineRunCompositionPort} from "../../src/utility/composition/full-pipeline-port.js";
import {compositionDigest} from "../../src/utility/media/creation-composition-authority.js";
import {phaseFeedbackFixture} from "./phase-feedback-fixture.js";

afterEach(()=>vi.restoreAllMocks());
// This boundary fixture grants no receipt or byte proof. A permitted status must
// reach the independent immutable-owner read, where it still fails closed.
it.each([
 {name:"known failed producer",run:"failed",operation:"failed",allow:true},
 {name:"settled Standard video rate limit requires original evidence",run:"failed",operation:"failed",rateLimit:true,allow:true},
 {name:"charge recorded for refused video",run:"failed",operation:"failed",rateLimit:true,charge:true,allow:false},
 {name:"a successful submission in the refused operation",run:"failed",operation:"failed",rateLimit:true,accepted:true,allow:false},
 {name:"completed producer",run:"completed",operation:"succeeded",allow:true},
 {name:"running operation under failed run",run:"failed",operation:"running",allow:false},
 {name:"unknown operation",run:"failed",operation:"unknown",allow:false},
 {name:"cancelled operation",run:"failed",operation:"cancelled",allow:false},
 {name:"dispatched operation",run:"failed",operation:"dispatched",allow:false},
 {name:"cancel requested",run:"failed",operation:"failed",cancel:true,allow:false},
 {name:"unknown nested provider",run:"failed",operation:"failed",provider:"unknown",allow:false},
 {name:"dispatched nested provider",run:"failed",operation:"failed",provider:"dispatched",allow:false},
 {name:"foreign failure receipt",run:"failed",operation:"failed",receipt:"foreign",allow:false},
 {name:"different failure code",run:"failed",operation:"failed",code:"CONFIG_MISSING",allow:false},
 {name:"retryable failure",run:"failed",operation:"failed",retryable:true,allow:false},
 {name:"missing failure evidence",run:"failed",operation:"failed",missing:true,allow:false},
 {name:"interrupted producer",run:"interrupted",operation:"failed",allow:false},
 {name:"cancelled producer",run:"cancelled",operation:"failed",allow:false},
 {name:"pending producer",run:"pending",operation:"failed",allow:false},
])("authenticates a retained labelled storyboard only after $name is safe to read",async scenario=>{
 const h=phaseFeedbackFixture(),artifact=structuredClone(h.owner.document.artifacts.find(row=>row.kind==="image")!);
 if(artifact.kind!=="image")throw Error("Missing image fixture");
 artifact.content={...artifact.content,task_id:h.owner.run.task_id};
 artifact.placeholder={schema_version:1,kind:"storyboard",phase_id:"phase_original"};
 const run={...h.owner.run,status:scenario.run,error:{code:scenario.rateLimit?"PROVIDER_RATE_LIMITED":"WORKFLOW_FAILED",message:"Original failed production",retryable:!!scenario.rateLimit}};
 const operation={id:h.parent.operation_id,status:scenario.operation,provider_receipt:run.task_id,
  ...(scenario.cancel?{cancel_requested_at:"2026-10-01T00:00:00Z"}:{}),
  ...(!scenario.missing?{outcome:{status:"failed",provider_receipt:scenario.receipt??run.task_id,error:{code:scenario.code??run.error.code,retryable:scenario.retryable??run.error.retryable}}}:{}),
  provider_calls:scenario.rateLimit?[{status:scenario.accepted?"succeeded":"failed",capability:"video",provider_task_id:run.task_id,result_ref:{task_id:run.task_id},...(scenario.charge?{actual_cost_microunits:1}:{})}]:[{status:scenario.provider??"succeeded"}]};
 const state={document:{...h.owner.document,artifacts:[artifact]},session:{task_session_id:h.parent.task_session_id},operations:[operation]};
 const ownerRead=vi.spyOn(FilePipelineRunCompositionStore.prototype,"get").mockResolvedValue(undefined);
 const authority=vi.fn(async()=>{throw Error("No authority fixture");});
 const port=new DesktopPipelineRunCompositionPort({root:"/private/tmp/onepix-retained-storyboard-status",tasks:{loadRun:async()=>run},sessions:{get:async()=>state},creationAuthority:{resolveProducerOwner:authority}} as never);
 await expect(port.verifyRetainedStoryboardArtifact(h.parent.task_session_id as never,artifact.content,new AbortController().signal))
  .rejects.toThrow(scenario.allow?"pipeline_retained_storyboard_owner_mismatch":scenario.run==="failed"?"pipeline_retained_storyboard_operation_mismatch":"pipeline_retained_storyboard_run_mismatch");
 expect(ownerRead).toHaveBeenCalledTimes(scenario.allow?1:0);expect(authority).not.toHaveBeenCalled();
});

it.each([
 {name:"one selected shot",count:1,allow:true},
 {name:"three selected shots",count:3,allow:true},
 {name:"duplicate source map",count:3,duplicate:true,allow:false},
 {name:"foreign mapped shot",count:3,foreign:true,allow:false},
 {name:"unmapped selected shot",count:3,unmapped:true,allow:false},
 {name:"unlabelled source map",count:3,unlabelled:true,allow:false},
])("keeps an exact labelled source-map bijection for $name",async scenario=>{
 const h=phaseFeedbackFixture(),document=structuredClone(h.owner.document),artifact=document.artifacts.find(row=>row.kind==="image")!;
 if(artifact.kind!=="image")throw Error("Missing image fixture");
 artifact.content={...artifact.content,task_id:h.owner.run.task_id};artifact.placeholder={schema_version:1,kind:"storyboard",phase_id:"phase_original"};
 const logical={id:artifact.id,revision:artifact.revision};document.artifacts=[artifact];document.shots=document.shots.slice(0,scenario.count).map(shot=>({...shot,selected_visual:logical}));
 const maps=document.shots.map(shot=>({shot_id:shot.id,source:logical,treatment:"labelled-placeholder"}));
 if(scenario.duplicate)maps.push(structuredClone(maps[0]!));
 if(scenario.foreign)maps[0]!.shot_id="foreign-shot";
 if(scenario.unmapped)maps.pop();
 if(scenario.unlabelled)maps[0]!.treatment="selected-source";
 const run={...h.owner.run,status:"completed"},record={path:"placeholder.png"},source={original:{...logical,digest:artifact.digest},artifact:artifact.content,record};
 const identity={...h.owner.run},owner={...h.owner,id:`pipeline_${compositionDigest(identity)}_storyboard`,document,document_digest:compositionDigest(document),phase:{kind:"storyboard",phase_id:"phase_original",source_map:maps},sources:[source]};
 const state={document,session:{task_session_id:h.parent.task_session_id,scope:"global"},operations:[{id:h.parent.operation_id,status:"succeeded"}]};
 const ownerRead=vi.spyOn(FilePipelineRunCompositionStore.prototype,"get").mockResolvedValue(owner as never),list=vi.fn(async()=>[]),authority=vi.fn(async()=>{throw Error("No authority fixture");});
 const port=new DesktopPipelineRunCompositionPort({root:"/private/tmp/onepix-retained-storyboard-map",tasks:{loadRun:async()=>run},sessions:{get:async()=>state,getDocument:async()=>document},artifacts:{list},creationAuthority:{resolveProducerOwner:authority}} as never);
 await expect(port.verifyRetainedStoryboardArtifact(h.parent.task_session_id as never,artifact.content,new AbortController().signal))
  .rejects.toThrow(scenario.allow?"pipeline_retained_storyboard_record_mismatch":"pipeline_retained_storyboard_source_mismatch");
 expect(ownerRead).toHaveBeenCalledTimes(1);expect(list).toHaveBeenCalledTimes(scenario.allow?1:0);expect(authority).not.toHaveBeenCalled();
});
