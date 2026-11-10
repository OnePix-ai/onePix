import {expect,it} from "vitest";
import {templateBundleRefSchema,resourceRefSchema} from "@onepix/domain";
import {canonicalCreationValue,compileEpisodeContext,createStoryStateSnapshot,type SeriesProductionInputV1} from "@onepix/application";
import {DeterministicAgentExecutionRequestNormalizer,executionInputValidationDiagnostic} from "@onepix/agent-planning";
import {seriesProductionFixture} from "../../application/test/series-production-fixture.js";

const template=templateBundleRefSchema.parse({id:"onepix.1080x1920.actual-template",version:"1.0.0",digest:"f".repeat(64)});
type Owner={work:SeriesProductionInputV1["work"];fresh:boolean;check():Promise<void>};
function normalizer(templates=[template]){
 return new DeterministicAgentExecutionRequestNormalizer({listNativeTemplates:async()=>templates,resolveDefaultTemplate:async()=>template,resolveTemplateCategory:async()=>"image",resolveSpeechVoiceId:async(_selection,voice)=>voice});
}
const owner=(input:SeriesProductionInputV1,fresh=true):Owner=>({work:input.work,fresh,check:async()=>{}});
async function prepare(input:SeriesProductionInputV1,authority:Owner|undefined|null=owner(input),templates=[template]){
 return normalizer(templates).normalizeExecutionRequest(JSON.parse(canonicalCreationValue({kind:"series-production",input})),authority??undefined);
}

it("seals a fresh explicit initial state from unchanged authored content before approval",async()=>{
 const {input}=await seriesProductionFixture(["E1"]);input.scripts[0]!.context.input_state.digest="a".repeat(64);input.scripts[0]!.context.outline.input_state_digest="b".repeat(64);
 const before=structuredClone(input),result=await prepare(input);if(result.kind!=="series-production")throw Error("series");
 const context=result.input.scripts[0]!.context,expected=await createStoryStateSnapshot(before.scripts[0]!.context.input_state.content);
 expect(context.input_state).toEqual(expected);expect(context.outline.input_state_digest).toBe(expected.digest);
 await expect(compileEpisodeContext(context)).resolves.toMatchObject({episode_id:"E1",input_state_digest:expected.digest});
 expect(input).toEqual(before);expect(context.input_state.content).toEqual(before.scripts[0]!.context.input_state.content);
 expect(result.input.episodes[0]!.recipe.template).toEqual(template);
});

it.each(["missing","foreign-id","stale-revision","wrong-digest"] as const)("refuses series sealing with %s ownership",async boundary=>{
 const {input}=await seriesProductionFixture(["E1"]),proof=owner(input);proof.work={...proof.work};
 if(boundary==="foreign-id")proof.work.id="foreign_work";if(boundary==="stale-revision")proof.work.revision++;if(boundary==="wrong-digest")proof.work.digest="e".repeat(64);
 await expect(prepare(input,boundary==="missing"?null:proof)).rejects.toThrow();
});

it.each(["retained-owner","retained-screenplay"] as const)("never repairs a forged checkpoint for %s",async boundary=>{
 const {input}=await seriesProductionFixture(["E1"]);input.scripts[0]!.context.input_state.digest="a".repeat(64);input.scripts[0]!.context.outline.input_state_digest="a".repeat(64);
 if(boundary==="retained-screenplay")input.scripts[0]!.retained_screenplay=resourceRefSchema.parse({schema_version:1,task_id:"task_retained",id:`res_${"r".repeat(26)}`,digest:"c".repeat(64)});
 const before=structuredClone(input);await expect(prepare(input,owner(input,boundary!=="retained-owner"))).rejects.toThrow();expect(input).toEqual(before);
});

it("rejects an unknown required fact without manufacturing known state",async()=>{
 const {input}=await seriesProductionFixture(["E1"]);input.scripts[0]!.context.input_state.content.facts[0]!.value={status:"unknown"};
 const before=structuredClone(input),error=await prepare(input).catch(error=>error);
 expect(executionInputValidationDiagnostic(error)?.issues).toContainEqual({code:"custom",path:["input","scripts",0,"context","outline","required_facts"]});
 expect(input).toEqual(before);
});

it("does not compile speculative predecessor state or treat empty expected changes as exhaustive",async()=>{
 const {input}=await seriesProductionFixture(["E1","E2"]),second=input.scripts[1]!;
 input.scripts[0]!.context.outline.expected_changes=[];input.scripts[0]!.context.outline.forbidden_reveals=[];second.state_source="predecessor";second.context.outline.predecessor_episode_id="E1";second.context.outline.required_facts=["gate"];second.context.outline.forbidden_reveals=[];
 const before=structuredClone(second.context.input_state),result=await prepare(input);if(result.kind!=="series-production")throw Error("series");
 expect(result.input.scripts[1]!.context.input_state).toEqual(before);
});

it("rejects a required fact explicitly left unknown by the immediate predecessor target",async()=>{
 const {input}=await seriesProductionFixture(["E1","E2"]),first=input.scripts[0]!,second=input.scripts[1]!;
 first.context.outline.forbidden_reveals=[];first.context.outline.expected_changes=[{kind:"fact",fact_id:"gate",value:{status:"unknown"}}];
 second.state_source="predecessor";second.context.outline.predecessor_episode_id="E1";second.context.outline.required_facts=["gate"];second.context.outline.forbidden_reveals=[];
 const error=await prepare(input).catch(error=>error);
 expect(executionInputValidationDiagnostic(error)?.issues).toContainEqual({code:"custom",path:["input","scripts",1,"context","outline","required_facts"]});
});

it.each(["source","budget"] as const)("compiles the explicit context's %s constraints before approval",async boundary=>{
 const {input}=await seriesProductionFixture(["E1"]);
 if(boundary==="source")input.scripts[0]!.context.selected_source_span_ids=["unselected_source"];
 else{input.max_input_bytes=1024;input.scripts[0]!.context.max_input_bytes=1024;}
 const error=await prepare(input).catch(error=>error);
 expect(executionInputValidationDiagnostic(error)?.issues).toContainEqual({code:"custom",path:["input","scripts",0,"context",boundary==="source"?"selected_source_span_ids":"max_input_bytes"]});
});

it("verifies an already canonical retained checkpoint without rewriting it",async()=>{
 const {input}=await seriesProductionFixture(["E1"]),before=structuredClone(input.scripts[0]!.context);
 const result=await prepare(input,owner(input,false));if(result.kind!=="series-production")throw Error("series");
 expect(result.input.scripts[0]!.context.input_state).toEqual(before.input_state);
 expect(result.input.scripts[0]!.context.outline).toEqual(before.outline);
});

it("accounts for runtime script slots in the approved context byte budget",async()=>{
 const {input}=await seriesProductionFixture(["E1"]),context=input.scripts[0]!.context;
 const pack=await compileEpisodeContext(context);input.max_input_bytes=context.max_input_bytes=new TextEncoder().encode(pack.body).length;
 const error=await prepare(input).catch(error=>error);
 expect(executionInputValidationDiagnostic(error)?.issues).toContainEqual({code:"custom",path:["input","scripts",0,"context","max_input_bytes"]});
});

it.each(["explicit","predecessor"] as const)("rejects recipe-incompatible script slots for %s contexts",async state_source=>{
 const {input}=await seriesProductionFixture(["E1","E2"]),row=input.scripts[1]!;
 row.state_source=state_source;if(state_source==="predecessor")row.context.outline.predecessor_episode_id="E1";
 row.context.script_slots={role_ids:["wrong_role"],utterances:[]};
 const error=await prepare(input).catch(error=>error);
 expect(executionInputValidationDiagnostic(error)?.issues).toContainEqual({code:"custom",path:["input","scripts",1,"context","script_slots"]});
});

it("points forbidden expected reveals to the outline that needs correction",async()=>{
 const {input}=await seriesProductionFixture(["E1"]),outline=input.scripts[0]!.context.outline;
 outline.expected_changes=[{kind:"fact",fact_id:"gate",value:{status:"known",value:true}}];outline.forbidden_reveals=["gate"];
 const error=await prepare(input).catch(error=>error);
 expect(executionInputValidationDiagnostic(error)?.issues).toContainEqual({code:"custom",path:["input","scripts",0,"context","outline","expected_changes"]});
});

it.each(["empty","ambiguous"] as const)("refuses %s native template authority",async boundary=>{
 const {input}=await seriesProductionFixture(["E1"]);
 await expect(prepare(input,owner(input),boundary==="empty"?[]:[template,{...template,id:"onepix.1080x1920.other-template"}])).rejects.toThrow();
});

it("preserves an exact selected template among several authoritative choices",async()=>{
 const {input}=await seriesProductionFixture(["E1"]);input.episodes[0]!.recipe.template=template;
 const result=await prepare(input,owner(input),[template,{...template,id:"onepix.1080x1920.other-template"}]);
 if(result.kind!=="series-production")throw Error("series");expect(result.input.episodes[0]!.recipe.template).toEqual(template);
});

it("rechecks the owner after asynchronous template reads",async()=>{
 const {input}=await seriesProductionFixture(["E1"]);let current=true;
 const proof={...owner(input),check:async()=>{if(!current)throw Error("series_owner_changed");}};
 const service=new DeterministicAgentExecutionRequestNormalizer({listNativeTemplates:async()=>{current=false;return[template];},resolveDefaultTemplate:async()=>template,resolveTemplateCategory:async()=>"image",resolveSpeechVoiceId:async(_selection,voice)=>voice});
 await expect(service.normalizeExecutionRequest(JSON.parse(canonicalCreationValue({kind:"series-production",input})),proof)).rejects.toThrow();
});
