import {expect,test} from "vitest";
import {StandardContentService} from "../../src/utility/standard/content-service.js";
import type {TextGenerationRequest} from "@onepix/model-ports";
const selection={model_id:"original-model",profile_id:"provider_profile_aaaaaaaaaaaaaaaaaaaaaaaaaa",provider_id:"openai-compatible"};
test("all standard planning requests retain the actual generation task owner",async()=>{
 const requests:TextGenerationRequest[]=[];
 const service=new StandardContentService({ids:{nextCorrelationId:()=>"correlation_aaaaaaaaaaaaaaaaaaaaaaaaaa"},resolveText:()=>({generate:async request=>{requests.push(request);return request.response_format==="text"?{adapter:{id:"controlled",version:"1.0.0"},diagnostics:[],response_format:"text",response:"Original title"}:{adapter:{id:"controlled",version:"1.0.0"},diagnostics:[],response_format:"json",response:["Original prompt"]};}})});
 const task_id="task_original_generation";
 await service.narrations({task_id,selection,source_text:"Original source",min_words:1,max_words:20,n_scenes:1},new AbortController().signal);
 await service.title({task_id,selection,source_text:"Original source",narrations:["Original"],strategy:"automatic"},new AbortController().signal);
 await service.visualPrompts({task_id,selection,source_text:"Original source",narrations:["Original"],min_words:1,max_words:20,category:"image"},new AbortController().signal);
 expect(requests.map(request=>request.task_id)).toEqual([task_id,task_id,task_id]);
});


test("planning a foreign task is refused by the unchanged original accounting before dispatch",async()=>{
 const {createCreationProviderAccounting}=await import("../../src/utility/task-session/creation-provider-accounting.js");
 const observed:string[]=[];let calls=0;
 const entry={dependencies:{tasks:{loadRun:async(id:string)=>{observed.push(id);return undefined;}}}};
 const accounting=createCreationProviderAccounting({entry:()=>entry as never,resources:{} as never});
 const service=new StandardContentService({ids:{nextCorrelationId:()=>"correlation_aaaaaaaaaaaaaaaaaaaaaaaaaa"},resolveText:()=>({generate:(request,signal)=>accounting.run({capability:"text",request,snapshot:{} as never},signal,async()=>{calls++;return {adapter:{id:"controlled",version:"1.0.0"},diagnostics:[],response_format:"text" as const,response:"Forbidden"};})})});
 await expect(service.title({task_id:"task_foreign",selection,narrations:["Original"],source_text:"Original",strategy:"automatic"},new AbortController().signal)).rejects.toThrow("Text provider operation failed");
 expect(observed).toEqual(["task_foreign"]);expect(calls).toBe(0);
});
