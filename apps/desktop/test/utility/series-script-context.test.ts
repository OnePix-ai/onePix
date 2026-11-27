import {expect,it} from "vitest";
import {NativeSeriesScriptOwner} from "../../../../packages/node-engine/src/internal/utility/series/script-owner.js";
import {seriesContextFixture} from "../../../../packages/application/test/series-context-fixture.js";
import {screenplaySchema} from "@onepix/domain";
import {productionValueDigest} from "@onepix/application";
it("actual_e2_model_body_excludes_future_gate_and_root_transcript",async()=>{
 const f=await seriesContextFixture(),bodies:string[]=[],retained:unknown[]=[],screenplay=screenplaySchema.parse({schema_version:1,id:"E2_script",revision:0,language:"zh",roles:[{role_id:"A",name:"甲"},{role_id:"B",name:"乙"}],scenes:[{scene_id:"window",heading:"窗边",action:"相约",utterances:[{utterance_id:"u_A",role_id:"A",text:"那就明天九点见。",emotion:"平静",locked:true}]}]});
 const owner=new NativeSeriesScriptOwner({authorize:async()=>{},model:{prepare:async input=>{bodies.push(input.body);return{screenplay,requires:[{kind:"fact",fact_id:"day",value:{status:"known",value:"明天"}}],changes:[]};}},retained:{read:async()=>undefined,save:async value=>{retained.push(value);}}});
 const result=await owner.prepare({schema_version:1,series_id:"series_A",episodes:[{context:f.input}],provider_snapshot_digest:"b".repeat(64)},new AbortController().signal);
 const actualE2ModelBody=bodies[0]!;expect(actualE2ModelBody).toContain("明天");expect(actualE2ModelBody).not.toContain("车站东门");expect(actualE2ModelBody).not.toContain("ROOT_TRANSCRIPT_SENTINEL");expect(result.episodes[0]!.commit.input_state_digest).toBe(f.state.digest);expect(result.episodes[0]!.commit.screenplay.digest).toBe(await productionValueDigest(screenplay));expect(retained).toHaveLength(1);
});
it("adopts a retained original screenplay without rewriting and rechecks cache bytes without another model call",async()=>{
 const f=await seriesContextFixture(),screenplay=screenplaySchema.parse({schema_version:1,id:"original_E2",revision:0,language:"zh",source_map:f.resource,roles:[{role_id:"A",name:"甲"},{role_id:"B",name:"乙"}],scenes:[{scene_id:"window",heading:"窗边",action:"坐着",utterances:[{utterance_id:"u_A",role_id:"A",text:"原稿锁定台词。",emotion:"平静",locked:true}]}]});let saved:unknown,calls=0,reads=0;
 const options={authorize:async()=>{},model:{prepare:async()=>{calls++;throw Error("retained script must not generate");}},scripts:{read:async()=>{reads++;return screenplay;}},retained:{read:async()=>saved,save:async(value:unknown)=>{saved=structuredClone(value);}}},input={schema_version:1 as const,series_id:"series_A",episodes:[{context:f.input,retained_screenplay:f.resource,requires:[],changes:[]}],provider_snapshot_digest:"b".repeat(64)},owner=()=>new NativeSeriesScriptOwner(options);
 const first=await owner().prepare(input,new AbortController().signal);expect(first.episodes[0]!.screenplay).toEqual(screenplay);expect(await owner().prepare(input,new AbortController().signal)).toEqual(first);expect(calls).toBe(0);expect(reads).toBe(2);(saved as any).episodes[0].context.body+="corrupt";await expect(owner().prepare(input,new AbortController().signal)).rejects.toThrow("series_script_retained_changed");
});
it("rejects a script that omits an admitted episode state outcome",async()=>{
 const f=await seriesContextFixture(),screenplay=screenplaySchema.parse({schema_version:1,id:"empty_E2",revision:0,language:"zh",roles:[],scenes:[{scene_id:"window",heading:"窗边",action:"没有确定约定",utterances:[]}]}),owner=new NativeSeriesScriptOwner({authorize:async()=>{},model:{prepare:async()=>({screenplay,requires:[],changes:[]})},retained:{read:async()=>undefined,save:async()=>{throw Error("missing outcome must not seal");}}});
 await expect(owner.prepare({schema_version:1,series_id:"series_A",episodes:[{context:{...f.input,outline:{...f.input.outline,expected_changes:[{kind:"fact",fact_id:"day",value:{status:"known",value:"后天"}}]}}}],provider_snapshot_digest:"b".repeat(64)},new AbortController().signal)).rejects.toThrow("series_script_expected_state");
});
it("prepares selected scripts serially from their actual predecessor checkpoints before returning a media-ready bundle",async()=>{
 const f=await seriesContextFixture(),{createStoryStateSnapshot}=await import("@onepix/application"),unknown={status:"unknown" as const},initial=await createStoryStateSnapshot({...f.state.content,facts:[{fact_id:"day",value:unknown},{fact_id:"time",value:unknown},{fact_id:"gate",value:unknown}],knowledge:[]}),contexts=["E1","E2","E3"].map((episode_id,index)=>({context:{...f.input,input_state:initial,selected_source_span_ids:[],outline:{...f.input.outline,episode_id,required_facts:index===0?[]:[index===1?"day":"time"],forbidden_reveals:index<2?["gate"]:[],expected_changes:[],input_state_digest:initial.digest,...(index?{predecessor_episode_id:`E${index}`}:{predecessor_episode_id:undefined})}},state_source:index?"predecessor" as const:"explicit" as const})),bodies:string[]=[];
 const owner=new NativeSeriesScriptOwner({authorize:async()=>{},model:{prepare:async input=>{bodies.push(input.body);const n=Number(input.episode_id.slice(1)),text=n===1?"明天见。":n===2?"九点见。":"东门见。",screenplay=screenplaySchema.parse({schema_version:1,id:`script_${n}`,revision:0,language:"zh",roles:[{role_id:"A",name:"甲"}],scenes:[{scene_id:"window",heading:"窗边",action:"相约",utterances:[{utterance_id:"line",role_id:"A",text,emotion:"平静",locked:true}]}]});return{screenplay,requires:[],changes:[{kind:"fact",fact_id:n===1?"day":n===2?"time":"gate",before:unknown,after:{status:"known",value:n===1?"明天":n===2?"09:00":"east"},evidence:{scene_id:"window",kind:"utterance",utterance_id:"line",start:0,end:text.length,quote:text}}]};}},retained:{read:async()=>undefined,save:async value=>{expect(value.episodes).toHaveLength(3);}}});
 const result=await owner.prepare({schema_version:1,series_id:"series_A",episodes:contexts,provider_snapshot_digest:"b".repeat(64)},new AbortController().signal);expect(bodies).toHaveLength(3);expect(bodies[1]).toContain("明天");expect(bodies[1]).not.toContain("east");expect(result.episodes[1]!.commit.input_state_digest).toBe(result.episodes[0]!.commit.output_state.digest);expect(result.episodes[2]!.commit.input_state_digest).toBe(result.episodes[1]!.commit.output_state.digest);expect(result.episodes[1]!.commit.output_state.content.facts.find(row=>row.fact_id==="gate")!.value).toEqual(unknown);
});
it("constrains generated role and utterance slots before media without rewriting a retained script",async()=>{
 const f=await seriesContextFixture(),screenplay=screenplaySchema.parse({schema_version:1,id:"script_slots",revision:0,language:"zh",roles:[{role_id:"A",name:"甲"}],scenes:[{scene_id:"window",heading:"窗边",action:"相约",utterances:[{utterance_id:"extra_line",role_id:"A",text:"明天见。",emotion:"平静",locked:false}]}]}),bodies:string[]=[];
 const owner=new NativeSeriesScriptOwner({authorize:async()=>{},model:{prepare:async input=>{bodies.push(input.body);return{screenplay,requires:[],changes:[]};}},retained:{read:async()=>undefined,save:async()=>{throw Error("invalid slots must not be retained");}}});
 await expect(owner.prepare({schema_version:1,series_id:"series_A",provider_snapshot_digest:"b".repeat(64),episodes:[{context:{...f.input,script_slots:{role_ids:["A","B"],utterances:[{utterance_id:"line_A",role_id:"A"},{utterance_id:"line_B",role_id:"B"}]}}}]} as never,new AbortController().signal)).rejects.toThrow("series_script_slots_mismatch");expect(bodies[0]).toContain('"utterance_id":"line_A"');
});

it("preserves ordered script-slot role assignments when compiling the shared generation and cold-read request",async()=>{
 const {seriesProductionFixture}=await import("../../../../packages/application/test/series-production-fixture.js"),{buildSeriesScriptRequest}=await import("../../../../packages/node-engine/src/internal/utility/series/script-owner.js"),f=await seriesProductionFixture(["E1"]),slots={role_ids:["A","B"],utterances:[{utterance_id:"line_A",role_id:"B"},{utterance_id:"line_B",role_id:"A"}]};f.input.scripts[0]!.context.script_slots=slots;
 const request=buildSeriesScriptRequest(f.input,"b".repeat(64));expect(request.episodes[0]!.context.script_slots).toEqual(slots);expect(await productionValueDigest(request)).toBe(await productionValueDigest(buildSeriesScriptRequest(f.input,"b".repeat(64))));
 f.input.scripts[0]!.context.script_slots!.utterances.reverse();expect(()=>buildSeriesScriptRequest(f.input,"b".repeat(64))).toThrow("series_script_slots_mismatch");
});
it("keeps unassigned ordered cue identities as writing constraints without inventing canonical roles",async()=>{
 const {seriesProductionFixture}=await import("../../../../packages/application/test/series-production-fixture.js"),{buildSeriesScriptRequest}=await import("../../../../packages/node-engine/src/internal/utility/series/script-owner.js"),f=await seriesProductionFixture(["E1"]),request=buildSeriesScriptRequest(f.input,"b".repeat(64));expect(request.episodes[0]!.context.script_slots).toEqual({role_ids:["A","B"],utterances:[{utterance_id:"line_A"},{utterance_id:"line_B"}]});
});
it("replays the exact context compiled during series authoring admission",async()=>{
 const {seriesProductionFixture}=await import("../../../../packages/application/test/series-production-fixture.js"),{buildSeriesScriptRequest}=await import("../../../../packages/node-engine/src/internal/utility/series/script-owner.js"),{DeterministicAgentExecutionRequestNormalizer}=await import("@onepix/agent-planning"),{compileEpisodeContext}=await import("@onepix/application"),f=await seriesProductionFixture(["E1"]),template=f.input.episodes[0]!.recipe.template;
 const normalizer=new DeterministicAgentExecutionRequestNormalizer({listNativeTemplates:async()=>[template],resolveDefaultTemplate:async()=>template,resolveTemplateCategory:async()=>"image",resolveSpeechVoiceId:async(_selection,voice)=>voice});
 const result=await normalizer.normalizeExecutionRequest(JSON.parse(JSON.stringify({kind:"series-production",input:f.input})),{work:f.input.work,fresh:true,check:async()=>{}});if(result.kind!=="series-production")throw Error("series");
 const context=result.input.scripts[0]!.context,runtime=buildSeriesScriptRequest(result.input,"b".repeat(64));
 expect(context.script_slots).toEqual({role_ids:["A","B"],utterances:[{utterance_id:"line_A",role_id:"A"},{utterance_id:"line_B",role_id:"B"}]});
 expect(await compileEpisodeContext(runtime.episodes[0]!.context)).toEqual(await compileEpisodeContext(context));
});
it("requires canonical screenplay order in generated script slots, including retained reads",async()=>{
 const f=await seriesContextFixture(),screenplay=screenplaySchema.parse({schema_version:1,id:"script_order",revision:0,language:"zh",roles:[{role_id:"A",name:"甲"}],scenes:[{scene_id:"window",heading:"窗边",action:"相约",utterances:[{utterance_id:"u2",role_id:"A",text:"明天。",emotion:"平静",locked:false},{utterance_id:"u1",role_id:"A",text:"见。",emotion:"平静",locked:false}]}]}),owner=new NativeSeriesScriptOwner({authorize:async()=>{},model:{prepare:async()=>({screenplay,requires:[],changes:[]})},retained:{read:async()=>undefined,save:async()=>{throw Error("unordered slots must not retain");}}});
 await expect(owner.prepare({schema_version:1,series_id:"series_A",provider_snapshot_digest:"b".repeat(64),episodes:[{context:{...f.input,script_slots:{role_ids:["A"],utterances:[{utterance_id:"u1",role_id:"A"},{utterance_id:"u2",role_id:"A"}]}}}]},new AbortController().signal)).rejects.toThrow("series_script_slots_mismatch");
});

it.each(["exact","wrong language","paraphrase","unlocked"] as const)("enforces the admitted episode language and verbatim lines (%s)",async scenario=>{
 const fixture=await seriesContextFixture(),locked_text="明天九点见。";
 const language="zh-CN",script_slots={role_ids:["A"],utterances:[{utterance_id:"u_A",role_id:"A",locked_text}]};
 const screenplay=screenplaySchema.parse({schema_version:1,id:"bound_script",revision:0,language:scenario==="wrong language"?"en-US":language,
  roles:[{role_id:"A",name:"甲"}],scenes:[{scene_id:"window",heading:"窗边",action:"约定时间",utterances:[{
   utterance_id:"u_A",role_id:"A",text:scenario==="paraphrase"?"我们明天早上九点见。":locked_text,emotion:"平静",locked:scenario!=="unlocked",
  }]}]});
 const bodies:string[]=[],retained:unknown[]=[];
 const owner=new NativeSeriesScriptOwner({authorize:async()=>{},model:{prepare:async input=>{bodies.push(input.body);return{screenplay,requires:[],changes:[]};}},
  retained:{read:async()=>undefined,save:async value=>{retained.push(value);}}});
 const prepared=owner.prepare({schema_version:1,series_id:"series_A",provider_snapshot_digest:"b".repeat(64),episodes:[{
  context:{...fixture.input,language,script_slots},
 }]},new AbortController().signal);
 if(scenario==="exact"){
  await expect(prepared).resolves.toMatchObject({episodes:[{screenplay}]});
  expect(JSON.parse(bodies[0]!).output_schema.properties.screenplay.properties.language).toEqual({type:"string",const:language});
  expect(JSON.parse(bodies[0]!).script_slots.utterances[0].locked_text).toBe(locked_text);
  expect(retained).toHaveLength(1);
 }else{
  await expect(prepared).rejects.toThrow(scenario==="wrong language"?"series_script_language_mismatch":"series_script_locked_utterance_mismatch");
  expect(bodies).toHaveLength(1);
  expect(retained).toHaveLength(0);
 }
});

it("prepares a silent episode without inventing a character or a dialogue slot",async()=>{
 const {input}=await seriesContextFixture();
 const screenplay=screenplaySchema.parse({schema_version:1,id:"silent_scene",revision:0,language:"zh-CN",roles:[],
  scenes:[{scene_id:"window",heading:"窗边",action:"空房间的窗帘随风摆动。",utterances:[]}]});
 const bodies:string[]=[];
 const owner=new NativeSeriesScriptOwner({authorize:async()=>{},model:{prepare:async request=>{bodies.push(request.body);return{screenplay,requires:[],changes:[]};}},
  retained:{read:async()=>undefined,save:async()=>{}}});
 const script_slots={role_ids:[],utterances:[]};
 const result=await owner.prepare({schema_version:1,series_id:"series_A",provider_snapshot_digest:"b".repeat(64),episodes:[{
  context:{...input,script_slots},
 }]},new AbortController().signal);
 expect(result.episodes[0]!.screenplay).toEqual(screenplay);
 const projection=JSON.parse(bodies[0]!);
 expect(projection.script_slots).toEqual(script_slots);
 expect(projection.output_schema.properties.screenplay.properties.roles).toMatchObject({maxItems:0,items:{properties:{role_id:{type:"string"}}}});
 expect(projection.output_schema.properties.screenplay.properties.roles.items.properties.role_id).not.toHaveProperty("enum");
});
