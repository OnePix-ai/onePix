import {expect,it} from "vitest";
import {templateBundleRefSchema,resourceRefSchema} from "@onepix/domain";
import {canonicalCreationValue,compileEpisodeContext,createStoryStateSnapshot,type SeriesProductionInputV1} from "@onepix/application";
import {DeterministicAgentExecutionRequestNormalizer,executionInputValidationDiagnostic,type SeriesAuthoringOwner} from "@onepix/agent-planning";
import {seriesProductionFixture} from "../../application/test/series-production-fixture.js";
import {assetFixture,artifact} from "../../application/test/asset-preparation-fixture.js";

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

it("seals the saved series screenplay language and keeps an explicitly selected episode language",async()=>{
 const {input}=await seriesProductionFixture(["E1","E2"]);
 input.scripts[1]!.context.language="en-US";
 const authority:SeriesAuthoringOwner={...owner(input),language:"zh-CN"};
 const result=await prepare(input,authority);
 if(result.kind!=="series-production")throw Error("series");
 expect(result.input.scripts.map(row=>row.context.language)).toEqual(["zh-CN","en-US"]);
 for(const row of result.input.scripts){
  const {body}=await compileEpisodeContext(row.context);
  expect(JSON.parse(body).language).toBe(row.context.language);
 }
});

it("preserves the finished episode mix unless the fresh plan explicitly changes it",async()=>{
 const {input}=await seriesProductionFixture(["E1"]);
 const cue={id:"theme",role:"music" as const,description:"Current episode soundtrack",start_frame:0,duration_frames:24,gain:0.4,
  source:{id:"music",revision:1,episode_version:{task_id:"task_earlier_edit",work:{id:"episode_work",revision:3,digest:"d".repeat(64)}}}};
 const authority={...owner(input),readIterationAudio:async()=>[cue]};
 const inherited=await prepare(input,authority);
 expect(inherited.kind==="series-production"&&inherited.input.episodes[0]!.audio_cues).toEqual([cue]);
 const edited=structuredClone(input);
 edited.episodes[0]!.audio_cues=[{...cue,gain:0.2}];
 const replacement=await prepare(edited,authority);
 expect(replacement.kind==="series-production"&&replacement.input.episodes[0]!.audio_cues).toEqual([{...cue,gain:0.2}]);
 edited.episodes[0]!.audio_cues=[{...cue,source:{...cue.source,episode_version:{...cue.source.episode_version,task_id:"task_wrong"}}}];
 await expect(prepare(edited,authority)).rejects.toThrow("agent_planning_failure:model_output_schema_mismatch");
 edited.episodes[0]!.audio_cues=[];
 const intentionallySilent=await prepare(edited,authority);
 expect(intentionallySilent.kind==="series-production"&&intentionallySilent.input.episodes[0]!.audio_cues).toEqual([]);
});

it("pins uniquely bound native speakers before approving a fresh episode",async()=>{
 const {input}=await seriesProductionFixture(["E1"]);
 const result=await prepare(input);
 if(result.kind!=="series-production")throw Error("series");
 expect(result.input.scripts[0]!.context.script_slots?.utterances).toEqual([
  {utterance_id:"line_A",role_id:"A"},{utterance_id:"line_B",role_id:"B"},
 ]);
 input.scripts[0]!.context.script_slots={role_ids:["A","B"],utterances:[
  {utterance_id:"line_A",role_id:"B"},{utterance_id:"line_B",role_id:"A"},
 ]};
 const failure=await prepare(input).catch(error=>error);
 expect(executionInputValidationDiagnostic(failure)?.issues).toContainEqual({code:"custom",path:["input","scripts",0,"context","script_slots"]});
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

it("hydrates missing retained hashes and keeps predecessor state outside model authority",async()=>{
 const {input}=await seriesProductionFixture(["E1","E2"]),[first,second]=input.scripts;
 second!.state_source="predecessor";second!.context.outline.predecessor_episode_id="E1";
 const checkpoint=first!.context.input_state;
 const {digest:_digest,...retainedState}=checkpoint;
 const {input_state_digest:_outlineDigest,...retainedOutline}=first!.context.outline;
 const {input_state_digest:_predecessorDigest,...predecessorOutline}=second!.context.outline;
 const draft={...input,scripts:[{...first,context:{...first!.context,input_state:retainedState,outline:retainedOutline}},{...second,context:{...second!.context,input_state:undefined,outline:predecessorOutline}}]};
 const authority:SeriesAuthoringOwner={...owner(input,false),readRetainedInputState:async(seriesId:string,episodeId:string)=>seriesId==="series_A"&&episodeId==="E1"?checkpoint:undefined};
 const result=await normalizer().normalizeExecutionRequest(JSON.parse(canonicalCreationValue({kind:"series-production",input:draft})),authority);
 if(result.kind!=="series-production")throw Error("series");
 expect(result.input.scripts[0]!.context.input_state).toEqual(checkpoint);
 expect(result.input.scripts[0]!.context.outline.input_state_digest).toBe(checkpoint.digest);
 expect(result.input.scripts[1]).toMatchObject({state_source:"predecessor",context:{outline:{predecessor_episode_id:"E1"}}});
 await expect(compileEpisodeContext(result.input.scripts[0]!.context)).resolves.toMatchObject({episode_id:"E1",input_state_digest:checkpoint.digest});
});

it("refuses a canonical but substituted retained state",async()=>{
 const {input}=await seriesProductionFixture(["E1"]),context=input.scripts[0]!.context,checkpoint=context.input_state;
 context.input_state=await createStoryStateSnapshot({...checkpoint.content,story_time:{...checkpoint.content.story_time,offset_minutes:checkpoint.content.story_time.offset_minutes+1}});
 context.outline.input_state_digest=context.input_state.digest;
 const authority:SeriesAuthoringOwner={...owner(input,false),readRetainedInputState:async()=>checkpoint};
 const error=await prepare(input,authority).catch(error=>error);
 expect(executionInputValidationDiagnostic(error)?.issues).toContainEqual({code:"custom",path:["input","scripts",0,"context","input_state"]});
});

it("keeps the admitted composition and source bindings for a host-authorized retry",async()=>{
 const {input:retained}=await seriesProductionFixture(["E1"]),episode=retained.episodes[0]!,asset=retained.shared_assets.plan.assets[0]!;
 const originalSource={...assetFixture("human",["front"]).asset.sources[0]!,asset_id:asset.definition.asset_id};
 asset.sources=[originalSource];asset.definition.source_binding_ids=[originalSource.id];
 asset.nodes=asset.nodes.map(node=>node.angle==="front"?{...node,kind:"adopt",source_binding_id:originalSource.id}:node);
 episode.recipe.presentation={opening:{duration_frames:24}};
 episode.recipe.template=template;
 episode.delivery_fps={numerator:60000,denominator:1001};
 episode.audio_cues=[{id:"theme",role:"music",description:"Original music",start_frame:0,duration_frames:60,source:{id:"score",revision:2}}];
 const input=structuredClone(retained),proposed=input.episodes[0]!.recipe;
 delete input.episodes[0]!.delivery_fps;
 input.episodes[0]!.audio_cues=[];
 input.work={...retained.work,revision:7,digest:"7".repeat(64)};
 input.manifest.title="Unrequested new title";
 input.shared_assets.plan.assets[0]!.sources[0]!.source=artifact("unverified replacement");
 proposed.shots[0]!.action="Unrequested new action";
 proposed.presentation={opening:{duration_frames:5}};
 proposed.video.selection={...proposed.video.selection,model_id:"selected-new-model"};
 const authority:SeriesAuthoringOwner={...owner(input,false),readRetainedRetryInput:async()=>retained};
 const result=await prepare(input,authority);if(result.kind!=="series-production")throw Error("series");
 expect(result.input.work).toEqual(input.work);
 expect(result.input.manifest).toEqual(retained.manifest);
 expect(result.input.shared_assets.plan).toEqual(retained.shared_assets.plan);
 expect(result.input.episodes[0]!.recipe.shots).toEqual(episode.recipe.shots);
 expect(result.input.episodes[0]!.recipe.presentation).toEqual(episode.recipe.presentation);
 expect(result.input.episodes[0]!.delivery_fps).toEqual(episode.delivery_fps);
 expect(result.input.episodes[0]!.audio_cues).toEqual(episode.audio_cues);
 expect(result.input.episodes[0]!.recipe.video.selection).toEqual(proposed.video.selection);
 const edited=await prepare(input,owner(input,false));if(edited.kind!=="series-production")throw Error("series");
 expect(edited.input.episodes[0]!.recipe.shots).toEqual(proposed.shots);
});

it("builds a complete retry from a minimal authenticated candidate",async()=>{
 const {input:retained}=await seriesProductionFixture(["E1","E2"]);
 for(const episode of retained.episodes)episode.recipe.template=template;
 const predecessor=retained.scripts[1]!;
 predecessor.state_source="predecessor";
 predecessor.context.outline.predecessor_episode_id="E1";
 predecessor.context.input_state.digest=predecessor.context.outline.input_state_digest="0".repeat(64);
 const work={...retained.work,revision:7,digest:"7".repeat(64)};
 const authority:SeriesAuthoringOwner={work,fresh:false,check:async()=>{},readRetainedRetryInput:async()=>retained};
 const result=await normalizer().normalizeExecutionRequest({kind:"series-production",input:{schema_version:1}},authority);
 if(result.kind!=="series-production")throw Error("series");
 expect(result.input.work).toEqual(work);
 expect(result.input.manifest).toEqual(retained.manifest);
 expect(result.input.shared_assets).toEqual(retained.shared_assets);
 expect(result.input.episodes).toEqual(retained.episodes);
 expect(result.input.scripts).toEqual(retained.scripts);
});

it("rejects a corrupted explicit checkpoint from a retained retry source",async()=>{
 const {input:retained}=await seriesProductionFixture(["E1"]),context=retained.scripts[0]!.context;
 retained.episodes[0]!.recipe.template=template;
 context.input_state.digest=context.outline.input_state_digest="0".repeat(64);
 const authority:SeriesAuthoringOwner={...owner(retained,false),readRetainedRetryInput:async()=>retained};
 const error=await normalizer().normalizeExecutionRequest({kind:"series-production",input:{schema_version:1}},authority).catch(error=>error);
 expect(executionInputValidationDiagnostic(error)?.issues).toContainEqual({code:"custom",path:["input","scripts",0,"context","input_state","digest"]});
});

it.each(["forbidden reveal","unknown prerequisite"] as const)("flags %s in retained predecessor planning",async problem=>{
 const {input}=await seriesProductionFixture(["E1","E2"]),[first,second]=input.scripts;
 for(const episode of input.episodes)episode.recipe.template=template;
 second!.state_source="predecessor";
 second!.context.outline.predecessor_episode_id="E1";
 if(problem==="forbidden reveal"){
  second!.context.outline.expected_changes=[{kind:"fact",fact_id:"gate",value:{status:"known",value:true}}];
  second!.context.outline.forbidden_reveals=["gate"];
 }else{
  first!.context.outline.forbidden_reveals=[];
  first!.context.outline.expected_changes=[{kind:"fact",fact_id:"gate",value:{status:"unknown"}}];
  second!.context.outline.required_facts=["gate"];
  second!.context.outline.forbidden_reveals=[];
 }
 const authority:SeriesAuthoringOwner={...owner(input,false),readRetainedRetryInput:async()=>input};
 const error=await normalizer().normalizeExecutionRequest({kind:"series-production",input:{schema_version:1}},authority).catch(error=>error);
 expect(executionInputValidationDiagnostic(error)?.issues).toContainEqual({code:"custom",path:["input","scripts",1,"context","outline",problem==="forbidden reveal"?"expected_changes":"required_facts"]});
});

it("requires the retry owner and rejects any explicitly different work reference",async()=>{
 const {input:retained}=await seriesProductionFixture(["E1"]);
 retained.episodes[0]!.recipe.template=template;
 const work={...retained.work,revision:7,digest:"7".repeat(64)};
 const authority:SeriesAuthoringOwner={work,fresh:false,check:async()=>{},readRetainedRetryInput:async()=>retained};
 const draft={kind:"series-production",input:{schema_version:1,work:retained.work}} as const;
 await expect(normalizer().normalizeExecutionRequest(draft,authority)).rejects.toThrow();
 await expect(normalizer().normalizeExecutionRequest({kind:"series-production",input:{schema_version:1}},owner(retained,false))).rejects.toThrow();
});

it("uses model selections only for existing retries' exact routes",async()=>{
 const {input:retained}=await seriesProductionFixture(["E1"]),recipe=retained.episodes[0]!.recipe;
 recipe.template=template;
 const authority:SeriesAuthoringOwner={...owner(retained,false),readRetainedRetryInput:async()=>retained};
 const {profile_id,provider_id}=recipe.video.selection;
 const selection={profile_id,provider_id,model_id:"selected-new-model"};
 const input={schema_version:1,episodes:[{episode_id:"E1",recipe:{video:{route_id:"different-valid-route",selection,dialogue_route:"voiceover"},shots:[],template:{id:"invented-template"}}}],recovery:{original_task_id:"invented-task"},manifest:{title:"invented title"}};
 const result=await normalizer().normalizeExecutionRequest({kind:"series-production",input},authority);
 if(result.kind!=="series-production")throw Error("series");
 expect(result.input.episodes[0]!.recipe).toEqual(recipe);
 expect(result.input.manifest.title).toBe(retained.manifest.title);
 expect(result.input.recovery).toBeUndefined();
 input.episodes[0]!.recipe.video.route_id="../invalid";
 await expect(normalizer().normalizeExecutionRequest({kind:"series-production",input},authority)).rejects.toThrow();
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
