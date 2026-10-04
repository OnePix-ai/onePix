import {afterEach,expect,it,vi} from "vitest";
import {pipelineNativeSourceFixture} from "../../../../packages/persistence/test/pipeline-native-source-fixture.js";
import {verifyPipelineSpeechRequest} from "../../src/utility/composition/pipeline-speech-request.js";
import * as sealedOwner from "../../src/utility/composition/production-plan-owner.js";
import {DesktopCreationPhaseFeedback} from "../../src/utility/task-session/creation-phase-feedback.js";
afterEach(()=>vi.restoreAllMocks());
const baseSelection={provider_id:"voice",profile_id:`provider_profile_${"a".repeat(26)}`,model_id:"original_voice"};
it.each(["standard","asset-based","standard-workflow","asset-workflow"])("binds exact %s original voice and explicit narration to the actual request",async variant=>{
 const workflow=variant.endsWith("workflow"),kind=variant.startsWith("standard")?"standard":"asset-based",selection={...baseSelection,...(workflow?{workflow_id:"original-speech"}:{})},workflow_reference_inputs={workflow_digest:"a".repeat(64),inputs:[]};
 const {value}=pipelineNativeSourceFixture(),original=structuredClone(value.plan.document),document=structuredClone(original),pin={id:"voice_pin",selection,voice_id:"voice_a",speed:0.85,locked:true};
 original.continuity={schema_version:1,visual_pins:[],voice_pins:[pin]};document.continuity=structuredClone(original.continuity);original.shots[0]!.continuity={visuals:[],voice_pin_id:pin.id};document.shots[0]!.continuity={visuals:[],voice_pin_id:pin.id};document.shots[0]!.narration={schema_version:1,parts:["Explicit first.","Explicit second."]};
 const task_id=value.run.task_id,plan={...value.plan,document,effective:{...value.plan.effective,pipeline_id:kind,shots:value.plan.effective.shots.map((shot,index)=>index===0?{...shot,text:"Explicit first. Explicit second.",narration:document.shots[0]!.narration}:shot)}},checkpoint={...value.checkpoint,context:{...value.checkpoint.context,storyboard:{frames:[{narration:"Original narration"}]},scenes:[{narrations:["Original first.","Original second."]}]}};
 const direct={budget:{max_duration_seconds:3600,max_text_characters:20000},correlation_id:`correlation_${"0".repeat(kind==="standard"?24:23)}${kind==="standard"?"":"1"}sp`,format:"wav",speed:0.85,task_id,text:kind==="standard"?"Explicit first. Explicit second.":"Explicit second.",voice:"voice_a",selection};
 const request=workflow?{task_id,correlation_id:direct.correlation_id,selection,resources:[],artifacts:[],parameters:{operation:"speech",format:direct.format,speed:direct.speed,text:direct.text,voice_id:direct.voice}}:direct;
 const configuration={voice_ids:["voice_a"],custom_voice_id_allowed:false,speed:{min:0.5,max:2},reference_audio:false},verifySource=vi.fn(async()=>{}),options={pipeline_id:kind,task_id,original,plan,checkpoint,request,configuration,verifySource,...(workflow?{workflow_reference_inputs}:{})};
 expect(await verifyPipelineSpeechRequest(options as never,new AbortController().signal)).toMatchObject({frame_index:0,part_index:kind==="standard"?0:1,shot_id:document.shots[0]!.id});
 for(const changed of [{...request,text:"Injected narration"},{...request,voice:"new_voice"},{...request,speed:1.1},{...request,selection:{...selection,model_id:"other"}},{...request,correlation_id:`correlation_${"0".repeat(23)}2sp`}])await expect(verifyPipelineSpeechRequest({...options,request:changed} as never,new AbortController().signal)).rejects.toThrow();
 const altered=structuredClone(original);altered.shots[0]!.continuity=undefined;
 await expect(verifyPipelineSpeechRequest({...options,original:altered} as never,new AbortController().signal)).rejects.toThrow();
 await expect(verifyPipelineSpeechRequest({...options,configuration:{...configuration,voice_ids:["other"]}} as never,new AbortController().signal)).rejects.toThrow();
 expect(verifySource).not.toHaveBeenCalled();
 const host=new DesktopCreationPhaseFeedback({phase:{}} as never),parent={task_id,document:original};
 const verify=vi.spyOn(host,"verifyProduction").mockResolvedValue(plan as never);vi.spyOn(sealedOwner,"readSealedProductionPlan").mockResolvedValue({owner:{run:{pipeline_id:kind}},plan,checkpoint} as never);
 expect(host.verifyVoice).toBeTypeOf("function");await host.verifyVoice(parent as never,{} as never,{capability:workflow?"workflow":"speech",request,snapshot:{} as never,speech_configuration:configuration,...(workflow?{workflow_reference_inputs}:{})},new AbortController().signal);expect(verify).toHaveBeenCalledTimes(2);

});
