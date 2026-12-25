import {expect,it} from "vitest";
import {compileProductionCapabilityPlan} from "../src/creation/production-capability-plan.js";
const selection={provider_id:"wavespeed",profile_id:`provider_profile_${"a".repeat(26)}`,model_id:"wavespeed-ai/longcat-avatar-1.5/multi"};
const descriptor={schema_version:1,mapping_version:"production-routes-1",adapter:{id:"wavespeed-avatar",version:"1.0.0"},model_id:selection.model_id,model_version:"2026-11-05",capability:"video",routes:[{id:"first-frame-dual-driving-audio",subjects:["human"],inputs:[{role:"first_frame",min:1,max:1,media_types:["image/png"],max_bytes:20*1024*1024,streaming:false},...(["driving_audio_left","driving_audio_right"] as const).map(role=>({role,min:1,max:1,media_types:["audio/wav"],max_bytes:20*1024*1024,streaming:false}))],max_total_bytes:60*1024*1024,reference_derivation:false,lip_sync:"first-frame-dual-driving-audio",duration_parameter:"duration_seconds",duration_seconds:[1,2,3],dialogue_mapping:{schema_version:1,provider_order:"meanwhile",target:"reference-image-left-right",required_instances:2,max_simultaneous_speakers:1,official_subjects:["human"],native_fps:"unknown",quality:"not-assessed"}}]};
const node={id:"video_shared",purpose:"shot-video",selection,route_id:"first-frame-dual-driving-audio",subjects:["human"],reference_count:1,requires_reference_derivation:false,lip_sync:true,duration_seconds:3,driven_instances:[{slot:"left",instance_id:"alice",subject:"human"},{slot:"right",instance_id:"bob",subject:"human"}],media:[]};
const input=(requirement:unknown=node,capability:unknown=descriptor)=>({schema_version:1,work_kind:"short_drama",provider_snapshot_digest:"a".repeat(64),planning_cost_microunits:0,capabilities:[{selection,descriptor:capability}],requirements:[requirement]});
it("counts two actual target instances instead of deduplicated subject labels and never certifies quality",()=>{
 const plan=compileProductionCapabilityPlan(input());expect(plan.nodes[0]!.quality_assessed).toBe(false);expect(plan.nodes[0]!.requirement).toMatchObject({driven_instances:node.driven_instances});
 for(const driven_instances of [undefined,[],[node.driven_instances[0]],node.driven_instances.map(row=>({...row,instance_id:"alice"})),node.driven_instances.map(row=>({...row,slot:"left"}))])expect(()=>compileProductionCapabilityPlan(input({...node,driven_instances}))).toThrow("production_dialogue_target_mapping");
});
it("checks both required driving ports at dispatch and every media bound",()=>{
 const media=[{role:"first_frame",media_type:"image/png",byte_count:128},{role:"driving_audio_left",media_type:"audio/wav",byte_count:1024},{role:"driving_audio_right",media_type:"audio/wav",byte_count:1024}];
 expect(compileProductionCapabilityPlan(input({...node,input_phase:"dispatch",media})).nodes).toHaveLength(1);
 for(const index of [0,1,2])expect(()=>compileProductionCapabilityPlan(input({...node,input_phase:"dispatch",media:media.filter((_,i)=>i!==index)}))).toThrow("production_input_capacity");
 expect(()=>compileProductionCapabilityPlan(input({...node,input_phase:"dispatch",media:[]}))).toThrow("production_input_capacity");
 expect(()=>compileProductionCapabilityPlan(input({...node,input_phase:"dispatch",media:[...media,media[2]]}))).toThrow("production_input_capacity");
 const MiB = 1024 * 1024;
 // Probe one port at a time so a rejected first frame cannot mask either audio bound.
 for (const [index, consumer, transport] of [[0, 20, 30], [1, 16, 64], [2, 16, 64]] as const) {
  const dispatch = (byte_count: number) => compileProductionCapabilityPlan(input({
   ...node, input_phase: "dispatch", media: media.map((row, i) => i === index ? { ...row, byte_count } : row),
  }));
  expect(dispatch(consumer * MiB).nodes).toHaveLength(1);
  expect(() => dispatch(consumer * MiB + 1)).toThrow("asset_media_consumer_limit");
  expect(() => dispatch(transport * MiB + 1)).toThrow("asset_media_route_limit");
 }
});
it("allows an explicitly characterized animal candidate without coercion or effect certification",()=>{
 const animal=structuredClone(descriptor);animal.routes[0]!.subjects=["human","animal"];
 const actual={...node,subjects:["animal"],driven_instances:node.driven_instances.map(row=>({...row,subject:"animal"}))};
 expect(()=>compileProductionCapabilityPlan(input(actual))).toThrow("production_subject_unavailable");
 const plan=compileProductionCapabilityPlan(input(actual,animal));expect(plan.nodes[0]!.quality_assessed).toBe(false);expect(plan.nodes[0]!.descriptor.routes[0]!.dialogue_mapping).toMatchObject({official_subjects:["human"],quality:"not-assessed"});
 expect(()=>compileProductionCapabilityPlan(input({...node,driven_instances:[node.driven_instances[0],{...node.driven_instances[1],subject:"animal"}]}))).toThrow("production_dialogue_target_mapping");
});
it("rejects missing or misleading dual mapping metadata and forbids attaching it to single driving",()=>{
 const {dialogue_mapping:_mapping,...missingRoute}=descriptor.routes[0]!;const missing={...descriptor,routes:[missingRoute]};
 expect(()=>compileProductionCapabilityPlan(input(node,missing))).toThrow();
 const wrong={...descriptor,routes:[{...descriptor.routes[0]!,lip_sync:"first-frame-driving-audio"}]};
 expect(()=>compileProductionCapabilityPlan(input(node,wrong))).toThrow();
});
