import {expect,it,vi} from "vitest";
import {createTaskResourceUsageProviderHost} from "../../src/utility/task-resource-usage.js";
import {parseSpeechRequest} from "@onepix/model-ports";
const selection={provider_id:"voice-provider",profile_id:`provider_profile_${"a".repeat(26)}`,model_id:"voice-model"},signal=new AbortController().signal;
it("keeps retained input and voice capability views through the accounting wrapper",async()=>{
 const configuration={voice_ids:["voice_a"],custom_voice_id_allowed:false,speed:{min:0.5,max:2},reference_audio:false},binding={workflow_digest:"a".repeat(64),inputs:[]};
 const lease={catalog:[],defaults:{},snapshot:{},snapshot_id:"original",workflow_catalog:[],imageInputRoles:vi.fn(()=>["reference_image"]),speechConfiguration:vi.fn(()=>configuration),workflowReferenceInputs:vi.fn(()=>binding),retain(){return this;}};
 const host=createTaskResourceUsageProviderHost({host:{retainCurrent:()=>lease,retainAgentCurrent:()=>lease,restore:async()=>lease},accounting:{run:async(_input:unknown,_signal:AbortSignal,dispatch:()=>Promise<unknown>)=>dispatch()},recorder:{}} as never);
 for(const actual of [host.retainCurrent(),host.retainAgentCurrent(),await host.restore({} as never,"task_original")]){
 expect(actual.imageInputRoles!(selection)).toEqual(["reference_image"]);expect(actual.speechConfiguration!(selection)).toEqual(configuration);expect(actual.workflowReferenceInputs!({...selection,workflow_id:"workflow"})).toEqual(binding);expect(actual.retain().speechConfiguration!(selection)).toEqual(configuration);
 }
});
it("accounts the actual speech request with its original retained selection while dispatching the pure port request unchanged",async()=>{
 const configuration={voice_ids:["voice_a"],custom_voice_id_allowed:false,speed:{min:0.5,max:2},reference_audio:false};
 const request=parseSpeechRequest({task_id:"task_original",correlation_id:`correlation_${"a".repeat(26)}`,text:"Original pinned narration",voice:"voice_a",speed:0.85,format:"wav",budget:{max_duration_seconds:30,max_text_characters:100}}),synthesize=vi.fn(async()=>({adapter:{id:"fixture",version:"1.0.0"},artifact:{schema_version:1,id:`art_${"a".repeat(26)}`,task_id:request.task_id,kind:"audio",digest:"a".repeat(64)},channels:1,duration_seconds:1,format:"wav",sample_rate:48000,diagnostics:[]})),run=vi.fn(async(input,_signal,dispatch)=>{expect(input.request).toEqual({...request,selection});expect(input.speech_configuration).toEqual(configuration);return dispatch();});
 const lease={catalog:[],defaults:{},snapshot:{},snapshot_id:"original",workflow_catalog:[],speechConfiguration:()=>configuration,resolveSpeech:()=>({synthesize})};
 const wrapped=createTaskResourceUsageProviderHost({host:{retainCurrent:()=>lease,retainAgentCurrent:()=>lease,restore:async()=>lease},accounting:{run},recorder:{startGeneration:async()=>{},validateGeneration:async()=>{}}} as never).retainCurrent();
 await wrapped.resolveSpeech(selection).synthesize(request,signal);expect(run).toHaveBeenCalledOnce();expect(synthesize).toHaveBeenCalledWith(request,signal);
});

it("carries retained speech configuration and exact compiled slots into original workflow accounting",async()=>{
 const selected={...selection,workflow_id:"speech-workflow"},configuration={voice_ids:["voice_a"],custom_voice_id_allowed:false,speed:{min:0.5,max:2},reference_audio:false},binding={workflow_digest:"a".repeat(64),inputs:[]},request={task_id:"task_original",correlation_id:`correlation_${"0".repeat(24)}sp`,selection:selected,resources:[],artifacts:[],parameters:{operation:"speech",voice_id:"voice_a",speed:0.85,text:"Original"}},submit=vi.fn(async()=>({schema_version:1,adapter:{id:"fixture",version:"1.0.0"},external_task_ref:"original_ref",submitted_at:"2026-10-02T00:00:00Z"}));
 const run=vi.fn(async(input,_signal,dispatch)=>{expect(input.request).toEqual(request);expect(input.speech_configuration).toEqual(configuration);expect(input.workflow_reference_inputs).toEqual(binding);return dispatch();}),lease={catalog:[],defaults:{},snapshot:{},snapshot_id:"original",workflow_catalog:[],speechConfiguration:()=>configuration,workflowReferenceInputs:()=>binding,resolveWorkflow:()=>({submit})};
 const wrapped=createTaskResourceUsageProviderHost({host:{retainCurrent:()=>lease,retainAgentCurrent:()=>lease,restore:async()=>lease},accounting:{run},recorder:{startGeneration:async()=>{},validateGeneration:async()=>{}}} as never).retainCurrent();
 await wrapped.resolveWorkflow(selected,selected.workflow_id).submit(request,signal);expect(run).toHaveBeenCalledOnce();expect(submit).toHaveBeenCalledWith(request,signal);
});
