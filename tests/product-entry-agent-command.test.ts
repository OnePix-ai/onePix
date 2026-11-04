import {it,expect} from "vitest";
import {originalAgentPipelineProposal} from "./e2e/fixtures/product-entry-agent-command.js";
const profile="provider_profile_"+"a".repeat(26),template={id:"onepix.1080x1920.image-default",version:"1.0.0",digest:"c".repeat(64)};
const envelope=()=>({execution_inputs:{schema_version:1,provider_snapshot:{id:"provider_snapshot_"+"a".repeat(64),digest:"a".repeat(64)},capability_catalog:(["text","image"] as const).map(cap=>({alias:cap,capabilities:[cap],model_display_name:cap,model_id:cap,profile_id:profile,provider_display_name:cap,provider_id:cap==="text"?"ollama":"openai-image"})),capability_defaults:{},standard_template:template},available_tools:[{tool:{id:"pipeline.execute",version:"1.0.0"}}]});
it("uses exact host-provided strict execution identities and preserves portrait authoring",()=>{const value=originalAgentPipelineProposal(envelope(),"Original source");expect(value.type).toBe("command");if(value.type!=="command")throw Error("Expected proposal");expect(value.input).toMatchObject({kind:"standard",input:{template,text:"Original source",text_selection:{profile_id:profile,model_id:"text"},visual:{profile_id:profile,model_id:"image"},authoring:{output:{width:1080,height:1920}}}});});
it("cannot invent missing provider metadata, capability, template or offered execution authority",()=>{expect(()=>originalAgentPipelineProposal({available_tools:[]},"Source")).toThrow();const current=envelope();expect(()=>originalAgentPipelineProposal({...current,available_tools:[]},"Source")).toThrow(/not_offered/);expect(()=>originalAgentPipelineProposal({...current,execution_inputs:{...current.execution_inputs,standard_template:undefined}},"Source")).toThrow(/template_unavailable/);expect(()=>originalAgentPipelineProposal({...current,execution_inputs:{...current.execution_inputs,capability_catalog:[]}},"Source")).toThrow(/capability_unavailable/);});

it("discovers the original supported per-shot recipe without replacing the kernel base",()=>{
 const current=envelope(),recipe={schema_version:1,policy:"caption-recipe-v1",bundle:{...template,id:"onepix.1080x1920.video-default"},layout:"video-caption",parameters:{title:{type:"string",default:"Title"},text:{type:"string",default:"Caption"}}};
 const decision=originalAgentPipelineProposal({...current,execution_inputs:{...current.execution_inputs,authoring_recipes:[recipe]}},"Original two scenes",true);
 expect(decision.type).toBe("command");if(decision.type!=="command")throw Error("Expected command");
 expect(decision.input).toMatchObject({input:{template,n_scenes:2,authoring:{output:{width:1080,height:1920,duration_frames:180},shots:[{id:"brand_source",recipe:{bundle:recipe.bundle,parameters:{title:"Original source",text:"Verify the original source date."}}},{id:"source_followup"}]}}});
 expect((decision.input as {input:{authoring:{shots:unknown[]}}}).input.authoring.shots[1]).not.toHaveProperty("recipe");
 expect(()=>originalAgentPipelineProposal(current,"Original two scenes",true)).toThrow(/recipe_unavailable/);
});

it("carries approved per-shot visual prose in the original proposal by stable shot ID",()=>{
 const current=envelope(),recipe={schema_version:1,policy:"caption-recipe-v1",bundle:{...template,id:"onepix.1080x1920.video-default"},layout:"video-caption",parameters:{title:{type:"string",default:"Title"},text:{type:"string",default:"Caption"}}};
 const document={schema_version:2,work_kind:"video",id:"entry_work",revision:2,brief:{title:"Source story",objective:"Independent source scenes",language:"en-US",output:{schema_version:1,width:1080,height:1920,fps:{numerator:30,denominator:1},duration_frames:180,duration_tolerance_frames:0}},artifacts:[],resource_bindings:[],continuity:{schema_version:1,requirements:[],visual_pins:[],voice_pins:[]},shots:[{id:"source_followup",intent:"Approved reading room",duration_frames:90,candidates:[],locked:{visual:false,duration:false,caption:false}},{id:"brand_source",intent:"Approved original record",duration_frames:90,candidates:[],locked:{visual:false,duration:false,caption:false}}],timeline:{clips:[]},audio_tracks:[]};
 const before=structuredClone(document),decision=originalAgentPipelineProposal({...current,current_document:document,execution_inputs:{...current.execution_inputs,authoring_recipes:[recipe]}},"Original two scenes",true);
 expect(decision).toMatchObject({type:"command",input:{input:{authoring:{shots:[{id:"brand_source",visual_intent:"Approved original record"},{id:"source_followup",visual_intent:"Approved reading room"}]}}}});
 expect(document).toEqual(before);
});


it("stops the controlled proposal after an actual failed pipeline observation",async()=>{
 const {readFile}=await import("node:fs/promises");const original=JSON.parse(await readFile("tests/fixtures/product-entry/interactive01-plan-visuals.json","utf8"));
 const current={...envelope(),evidence:{observations:[original.failed_observation]}};
 expect(originalAgentPipelineProposal(current,"Do not retry this original")).toMatchObject({type:"reply",assistant_message:"The original pipeline failed. Its receipt is retained; no new generation was requested."});
});

it("uses two actually different original image byte sources for the two-shot controlled response",async()=>{
 const {controlledImageSources}=await import("./e2e/fixtures/product-entry-pipeline-model.js"),{readFile}=await import("node:fs/promises"),{createHash}=await import("node:crypto");
 const sources=controlledImageSources(true);expect(sources).toHaveLength(2);expect(controlledImageSources(false)).toEqual(sources.slice(0,1));
 const hashes=await Promise.all(sources.map(async path=>createHash("sha256").update(await readFile(path)).digest("hex")));expect(new Set(hashes).size).toBe(2);
});
