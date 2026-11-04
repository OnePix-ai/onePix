import {expect,it} from "vitest";
import {waveSpeedModels} from "../src/wavespeed/catalog.js";
import {waveSpeedProductionCapability} from "../src/wavespeed/production-capability.js";
it("characterizes exact reviewed models with distinct dual ports and honest unknown effect metadata",()=>{
 const models=waveSpeedModels();
 for(const [i,model] of models.entries()){
  const descriptor=waveSpeedProductionCapability(model)!;expect(descriptor.model_id).toBe(model.model_id);
  const route=descriptor.routes[0]!;
  expect(route).toMatchObject({id:"first-frame-dual-driving-audio",subjects:["human"],lip_sync:"first-frame-dual-driving-audio",duration_parameter:"duration_seconds",dialogue_mapping:{required_instances:2,official_subjects:["human"],quality:"not-assessed",native_fps:"unknown"}});
  expect(route.inputs.map(row=>[row.role,row.min,row.max])).toEqual([["first_frame",1,1],["driving_audio_left",1,1],["driving_audio_right",1,1]]);
  expect(route.duration_seconds).toHaveLength(i===0?64:120);expect(route.output_sizes).toBeUndefined();
  expect(route.inputs.every(row=>row.max_bytes===20*1024*1024)).toBe(true);expect(route.max_total_bytes).toBe(60*1024*1024);
 }
});
it("does not characterize a name-only, altered, unverified or foreign model descriptor",()=>{
 const model=waveSpeedModels()[0]!;
 for(const invalid of [{...model,verified:false},{...model,version:"future"},{...model,provider_id:"other"},{...model,adapter:{...model.adapter,version:"2.0.0"}},{...model,parameter_schema:{}},{...model,input_modalities:["text" as const]}])expect(waveSpeedProductionCapability(invalid)).toBeUndefined();
});
