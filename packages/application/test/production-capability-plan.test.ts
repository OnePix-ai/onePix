import {expect,it} from "vitest";
import {compileProductionCapabilityPlan} from "../src/creation/production-capability-plan.js";
const selection={provider_id:"image",profile_id:`provider_profile_${"a".repeat(26)}`,model_id:"image"};
export const imageRoute={schema_version:1,mapping_version:"production-routes-1",adapter:{id:"fixture",version:"1.0.0"},model_id:"image",model_version:"1",capability:"image",routes:[{id:"reference-image",subjects:["human","animal","object","scene","other"],inputs:[{role:"reference_image",min:0,max:16,media_types:["image/png","image/jpeg","image/webp"],max_bytes:16777216,streaming:false}],max_total_bytes:67108864,reference_derivation:true,lip_sync:"none",duration_seconds:[]}]};
const req=(id="views")=>({id,purpose:"asset-view",selection,route_id:"reference-image",subjects:["object"],reference_count:1,requires_reference_derivation:true,lip_sync:false,media:[]});
it("requires the characterized output canvas before a production video can be dispatched",()=>{
 const descriptor={...imageRoute,capability:"video",routes:[{...imageRoute.routes[0]!,id:"first-frame",inputs:[{role:"first_frame",min:1,max:1,media_types:["image/png"],max_bytes:16777216,streaming:false}],duration_parameter:"duration",duration_seconds:[3,5],output_sizes:[{width:1080,height:1920}]}]},node={...req(),purpose:"shot-video",route_id:"first-frame",requires_reference_derivation:false,output_size:{width:1080,height:1920}},input={schema_version:1,work_kind:"short_drama",provider_snapshot_digest:"a".repeat(64),planning_cost_microunits:0,capabilities:[{selection,descriptor}],requirements:[node]};
 expect(compileProductionCapabilityPlan(input).nodes[0]!.requirement).toMatchObject({output_size:node.output_size});
 expect(()=>compileProductionCapabilityPlan({...input,requirements:[{...node,output_size:{width:1024,height:1024}}]})).toThrow("production_output_size_unavailable");
 const {output_size:_size,...missing}=node;expect(()=>compileProductionCapabilityPlan({...input,requirements:[missing]})).toThrow("production_output_size_unavailable");
});
it("rejects an incomplete recipe before any paid node and preserves planning costs",()=>{
 const input={schema_version:1,work_kind:"short_drama",provider_snapshot_digest:"a".repeat(64),planning_cost_microunits:42,capabilities:[{selection,descriptor:imageRoute}],requirements:[{...req("establish"),purpose:"storyboard",subjects:["human","scene"],reference_count:3}]};
 expect(compileProductionCapabilityPlan(input).planning_cost_microunits).toBe(42);
 const limited=structuredClone(input);limited.capabilities[0]!.descriptor.routes[0]!.inputs[0]!.max=2;expect(()=>compileProductionCapabilityPlan(limited)).toThrow("production_reference_capacity");
 const missing=structuredClone(input);missing.requirements.push({...req("dialogue"),purpose:"speech",voice_id:"voice-b"} as typeof input.requirements[number]);expect(()=>compileProductionCapabilityPlan(missing)).toThrow();
 const unsupported=structuredClone(input);unsupported.capabilities[0]!.descriptor.routes[0]!.reference_derivation=false;unsupported.requirements[0]!.requires_reference_derivation=true;expect(()=>compileProductionCapabilityPlan(unsupported)).toThrow("production_reference_derivation");
});
it("asset preparation has no implicit speech, face or video requirement",()=>{
 const plan=compileProductionCapabilityPlan({schema_version:1,work_kind:"asset_preparation",provider_snapshot_digest:"a".repeat(64),planning_cost_microunits:0,capabilities:[{selection,descriptor:imageRoute}],requirements:[req()]});expect(plan.nodes).toHaveLength(1);
});
it("checks every requested voice and rejects an object through a human lip-sync route",()=>{
 const speech={...imageRoute,capability:"speech",routes:[{...imageRoute.routes[0]!,id:"speech",inputs:[],reference_derivation:false,voices:["voice-a"],custom_voice_ids:false}]};
 const input={schema_version:1,work_kind:"short_drama",provider_snapshot_digest:"a".repeat(64),planning_cost_microunits:0,capabilities:[{selection,descriptor:speech}],requirements:[{...req("line-a"),purpose:"speech",route_id:"speech",reference_count:0,requires_reference_derivation:false,voice_id:"voice-a"},{...req("line-b"),purpose:"speech",route_id:"speech",reference_count:0,requires_reference_derivation:false,voice_id:"voice-b"}]};expect(()=>compileProductionCapabilityPlan(input)).toThrow("production_voice_unavailable");
 const video={...imageRoute,capability:"video",routes:[{...imageRoute.routes[0]!,id:"talking",subjects:["human"],lip_sync:"first-frame-driving-audio",duration_seconds:[2,3,4,5]}]};expect(()=>compileProductionCapabilityPlan({...input,capabilities:[{selection,descriptor:video}],requirements:[{...req("cup"),purpose:"shot-video",route_id:"talking",lip_sync:true,duration_seconds:3}]})).toThrow("production_subject_unavailable");
});
it("rejects mismatched known input counts and applies the actual media consumer limits",()=>{
 const base={schema_version:1,work_kind:"asset_preparation",provider_snapshot_digest:"a".repeat(64),planning_cost_microunits:0,capabilities:[{selection,descriptor:imageRoute}],requirements:[{...req(),media:[{role:"reference_image",media_type:"image/png",byte_count:1024},{role:"reference_image",media_type:"image/png",byte_count:1024}]}]};
 expect(()=>compileProductionCapabilityPlan(base)).toThrow("production_reference_count_mismatch");
 const checkImage = (byte_count: number, descriptor = imageRoute) => compileProductionCapabilityPlan({
  ...base, capabilities: [{ selection, descriptor }],
  requirements: [{ ...req(), media: [{ role: "reference_image", media_type: "image/png", byte_count }] }],
 });
 const MiB = 1024 * 1024;
 expect(checkImage(16 * MiB).nodes).toHaveLength(1);
 expect(() => checkImage(16 * MiB + 1)).toThrow("asset_media_consumer_limit");
 // A larger provider allowance still cannot override the image transport cap.
 const larger = structuredClone(imageRoute);
 larger.routes[0]!.inputs[0]!.max_bytes = 32 * MiB;
 expect(checkImage(30 * MiB, larger).nodes).toHaveLength(1);
 expect(() => checkImage(30 * MiB + 1, larger)).toThrow("asset_media_route_limit");
});
