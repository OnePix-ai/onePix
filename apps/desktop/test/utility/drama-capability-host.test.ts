import {productionCapabilitySchema,type ProductionCapabilityV1,type CapabilitySelection} from "@onepix/domain";
import {expect,it,vi} from "vitest";
import {shortDramaPipelineInputSchema} from "@onepix/application";
import {productionAuthoringFixture} from "../../../../packages/application/test/production-authoring-fixture.js";
import {openAiImageProductionCapability} from "../../../../packages/provider-adapters/src/openai-image/production-capability.js";
import {dashScopeProductionCapability} from "../../../../packages/provider-adapters/src/dashscope/production-capability.js";
import {resolveNativeDramaCapabilities} from "../../../../packages/node-engine/src/internal/utility/short-drama/capabilities.js";
import {createTaskResourceUsageProviderHost} from "../../src/utility/task-resource-usage.js";
function setup(){const raw=productionAuthoringFixture();raw.asset_preparation.image.route_id="reference-image";raw.storyboard.route_id="reference-image";raw.video.route_id="first-frame-driving-audio";const input=shortDramaPipelineInputSchema.parse(raw);for(const asset of input.asset_preparation.plan.assets)for(const node of asset.nodes)if(node.angle!==asset.recipe.required_views[0])node.depends_on=[asset.nodes[0]!.id];const video=dashScopeProductionCapability(input.video.selection.model_id,"2026-04-25")!,lease={snapshot:{original:"snapshot"},productionCapabilities:(selection:CapabilitySelection,capability:string):ProductionCapabilityV1=>capability==="image"?{...openAiImageProductionCapability,model_id:selection.model_id}:capability==="video"?video:productionCapabilitySchema.parse({schema_version:1,mapping_version:"production-routes-1",adapter:{id:"speech",version:"1.0.0"},model_id:selection.model_id,model_version:"1",capability:"speech",routes:[{id:"speech",subjects:["human"],inputs:[],max_total_bytes:1024,reference_derivation:false,lip_sync:"none",duration_seconds:[],custom_voice_ids:true}]})};return{input,lease};}
it("uses characterized silent and human dialogue routes from the original lease",()=>{const f=setup(),plan=resolveNativeDramaCapabilities(f.input,f.lease as never,f.input.screenplay.kind==="inline"?f.input.screenplay.value:undefined as never);expect(plan.nodes.filter(row=>row.requirement.id.startsWith("video_")).map(row=>[row.route_id,row.requirement.lip_sync])).toEqual([["first-frame",false],["first-frame-driving-audio",true],["first-frame-driving-audio",true]]);expect(plan.nodes.filter(row=>row.requirement.purpose==="storyboard").map(row=>row.requirement.reference_count)).toEqual([3,2,2]);});
it("scopes valid asset-local node names before compiling the whole production graph",()=>{
 const f=setup();for(const asset of f.input.asset_preparation.plan.assets){const node=asset.nodes.find(row=>row.kind==="generate")!;const old=node.id;node.id="front_view";for(const item of asset.nodes)item.depends_on=item.depends_on.map(id=>id===old?node.id:id);}
 const plan=resolveNativeDramaCapabilities(f.input,f.lease as never,f.input.screenplay.kind==="inline"?f.input.screenplay.value:undefined as never),nodes=plan.nodes.filter(row=>row.requirement.purpose==="asset-view");expect(new Set(nodes.map(row=>row.requirement.id)).size).toBe(nodes.length);expect(nodes.every(row=>row.requirement.id.startsWith("asset_"))).toBe(true);
});
it.each(["retainCurrent","retainAgentCurrent","restore","retain"] as const)("preserves retained production preflight through the accounted %s lease without dispatch or charge",async entry=>{
 const f=setup(),query=vi.fn(f.lease.productionCapabilities),account=vi.fn(),start=vi.fn();
 const original={...f.lease,productionCapabilities:query,retain:()=>original};
 const host=createTaskResourceUsageProviderHost({host:{retainCurrent:()=>original,retainAgentCurrent:()=>original,restore:async()=>original},accounting:{run:account},recorder:{startGeneration:start}} as never);
 const lease=entry==="restore"?await host.restore({} as never,"task_preflight"):entry==="retain"?host.retainCurrent().retain():host[entry]();
 expect(resolveNativeDramaCapabilities(f.input,lease,f.input.screenplay.kind==="inline"?f.input.screenplay.value:undefined as never)).toEqual(resolveNativeDramaCapabilities(f.input,f.lease as never,f.input.screenplay.kind==="inline"?f.input.screenplay.value:undefined as never));
 expect(query).toHaveBeenCalledWith(f.input.storyboard.selection,"image");
 expect(account).not.toHaveBeenCalled();expect(start).not.toHaveBeenCalled();
});
it("rejects a missing silent route, uncharacterized model or indistinguishable voices before generation",()=>{const f=setup(),original=f.lease.productionCapabilities;f.lease.productionCapabilities=(selection,capability)=>{const descriptor=original(selection,capability);return capability==="video"?{...descriptor,routes:descriptor.routes.filter(route=>route.lip_sync!=="none")}:descriptor;};expect(()=>resolveNativeDramaCapabilities(f.input,f.lease as never,f.input.screenplay.kind==="inline"?f.input.screenplay.value:undefined as never)).toThrow("drama_silent_route_unavailable");const same=setup();same.input.characters[1]!.voice={...same.input.characters[0]!.voice!};expect(()=>resolveNativeDramaCapabilities(same.input,same.lease as never,same.input.screenplay.kind==="inline"?same.input.screenplay.value:undefined as never)).toThrow("dialogue_voice_identity_conflict");expect(()=>resolveNativeDramaCapabilities(setup().input,{productionCapabilities:()=>undefined,snapshot:{}} as never,setup().input.screenplay.kind==="inline"?(setup().input.screenplay as any).value:undefined)).toThrow("production_capability_unavailable");});

it("rejects a recipe exceeding the existing composition source ceiling before any media can be dispatched",()=>{
 const f=setup(),silent=f.input.shots[0]!;for(let index=0;index<45;index++)f.input.shots.push({...structuredClone(silent),shot_id:`silent_${index}`,duration_frames:1});expect(()=>resolveNativeDramaCapabilities(f.input,f.lease as never,f.input.screenplay.kind==="inline"?f.input.screenplay.value:undefined as never)).toThrow("production_composition_capacity_unavailable");
});

it.each(["human","animal"] as const)("compiles co-visible %s voiceover with real speech subjects and no driving or lip nodes",category=>{
 const f=setup(),raw=structuredClone(f.input);raw.video={...raw.video,dialogue_route:"voiceover",route_id:"first-frame"};
 for(const row of raw.asset_preparation.plan.assets)if(row.definition.category!=="scene")row.definition.category=category;
 for(const shot of raw.shots.slice(1)){shot.visible_instance_ids=structuredClone(raw.shots[0]!.visible_instance_ids);shot.views=structuredClone(raw.shots[0]!.views);shot.start_states=structuredClone(raw.shots[0]!.start_states);shot.end_states=structuredClone(raw.shots[0]!.end_states);}
 const original=f.lease.productionCapabilities;f.lease.productionCapabilities=(selection,kind)=>{const descriptor=original(selection,kind);return kind==="speech"?{...descriptor,routes:descriptor.routes.map(route=>({...route,subjects:["human","animal"]}))}:descriptor;};
 const plan=resolveNativeDramaCapabilities(raw,f.lease as never,raw.screenplay.kind==="inline"?raw.screenplay.value:undefined as never);
 expect(plan.nodes.filter(row=>row.requirement.purpose==="shot-video").map(row=>[row.route_id,row.requirement.lip_sync])).toEqual([["first-frame",false],["first-frame",false],["first-frame",false]]);
 expect(plan.nodes.filter(row=>row.requirement.purpose==="speech").map(row=>row.requirement.subjects)).toEqual([[category],[category]]);
 expect(plan.nodes.some(row=>row.requirement.id.startsWith("lip_"))).toBe(false);
 raw.video.postprocess={selection:raw.video.selection,route_id:"first-frame-driving-audio"};
 for(const mode of ["native","postprocess"] as const){raw.video.dialogue_route=mode;raw.video.route_id="first-frame-driving-audio";expect(()=>resolveNativeDramaCapabilities(raw,f.lease as never,raw.screenplay.kind==="inline"?raw.screenplay.value:undefined as never)).toThrow("drama_single_visible_human_speaker_required");}
});

it("preflights characterized video canvas sizes before any media generation",()=>{
 const f=setup(),original=f.lease.productionCapabilities;f.input.video.dialogue_route="voiceover";f.input.video.route_id="first-frame";
 f.lease.productionCapabilities=(selection,kind)=>{const descriptor=original(selection,kind);return kind==="video"?productionCapabilitySchema.parse({...descriptor,routes:[...descriptor.routes.map(route=>({...route,output_sizes:[{width:1080,height:1920}]})),{...descriptor.routes.find(route=>route.id==="first-frame")!,id:"square",output_sizes:[{width:1024,height:1024}]}]}):descriptor;};
 expect(resolveNativeDramaCapabilities(f.input,f.lease as never,f.input.screenplay.kind==="inline"?f.input.screenplay.value:undefined as never).nodes.find(row=>row.requirement.id==="video_S2")?.requirement).toMatchObject({output_size:{width:1080,height:1920}});
 f.input.output.width=1024;f.input.output.height=1024;expect(()=>resolveNativeDramaCapabilities(f.input,f.lease as never,f.input.screenplay.kind==="inline"?f.input.screenplay.value:undefined as never)).toThrow("production_output_size_unavailable");
});
it("rejects a known shot length beyond the selected video duration mapping before media calls",()=>{
 const f=setup(),original=f.lease.productionCapabilities;f.input.video.dialogue_route="voiceover";f.input.video.route_id="first-frame";
 f.lease.productionCapabilities=(selection,kind)=>{const descriptor=original(selection,kind);return kind==="video"?{...descriptor,routes:descriptor.routes.map(route=>({...route,duration_seconds:Array.from({length:29},(_,i)=>i+2)}))}:descriptor;};
 f.input.shots[0]!.duration_frames=930;expect(()=>resolveNativeDramaCapabilities(f.input,f.lease as never,f.input.screenplay.kind==="inline"?f.input.screenplay.value:undefined as never)).toThrow("drama_video_duration_mapping_unavailable");
 f.input.shots[0]!.duration_frames=900;expect(()=>resolveNativeDramaCapabilities(f.input,f.lease as never,f.input.screenplay.kind==="inline"?f.input.screenplay.value:undefined as never)).not.toThrow();
});

it("preflights a characterized source-video lip workflow without generator duration parameters",()=>{
 const f=setup(),original=f.lease.productionCapabilities,selection={provider_id:"lips",profile_id:`provider_profile_${"l".repeat(26)}`,model_id:"lip-runtime",workflow_id:"characterized-lip"},descriptor=productionCapabilitySchema.parse({schema_version:1,mapping_version:"production-routes-1",adapter:{id:"fixture-workflow",version:"1.0.0"},model_id:"lip-runtime",model_version:"1",capability:"video",workflow_binding:{workflow_id:"characterized-lip",workflow_digest:"d".repeat(64),inputs:[{role:"source_video",parameter:"video",source:"resource"},{role:"driving_audio",parameter:"audio",source:"resource"}]},routes:[{id:"postprocess-lip-sync",subjects:["human"],inputs:[{role:"source_video",min:1,max:1,media_types:["video/mp4"],max_bytes:536870912,streaming:false},{role:"driving_audio",min:1,max:1,media_types:["audio/wav"],max_bytes:16777216,streaming:false}],max_total_bytes:553648128,reference_derivation:false,lip_sync:"video-driving-audio",duration_seconds:[]}]});
 f.input.video.dialogue_route="postprocess";f.input.video.postprocess={selection,route_id:"postprocess-lip-sync"};f.lease.productionCapabilities=(selected,kind)=>selected.model_id===selection.model_id?descriptor:original(selected,kind);
 const screenplay=f.input.screenplay.kind==="inline"?f.input.screenplay.value:undefined as never,plan=resolveNativeDramaCapabilities(f.input,f.lease as never,screenplay);expect(plan.nodes.filter(row=>row.requirement.id.startsWith("video_")).map(row=>row.route_id)).toEqual(["first-frame","first-frame","first-frame"]);expect(plan.nodes.filter(row=>row.requirement.id.startsWith("lip_")).map(row=>row.route_id)).toEqual(["postprocess-lip-sync","postprocess-lip-sync"]);
});
