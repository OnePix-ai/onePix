import {expect,it} from "vitest";
import {dramaStoryboardHostFixture,generateContactSheetFixture} from "./drama-storyboard-host-fixture.js";
import {NativeDramaStoryboardOwner} from "../../../../packages/node-engine/src/internal/utility/short-drama/storyboard-production.js";
import {assertContinuityNativeProduction,shortDramaPipelineInputSchema} from "@onepix/application";
const signal=new AbortController().signal;
it("admits the controlled native cast graph before any generation",async()=>{
 const {f}=await dramaStoryboardHostFixture(),admission=f.f.f.f.admission;if("kind"in admission.request)throw Error("pipeline");
 expect(()=>assertContinuityNativeProduction(admission.document,shortDramaPipelineInputSchema.parse(admission.request.input))).not.toThrow();expect(f.f.f.submits()).toBe(0);expect(f.requests).toHaveLength(0);
});
it("generates three actual storyboards with the exact selected instance and scene references and replays without paid calls",async()=>{
 const {f,options,owner}=await dramaStoryboardHostFixture(),result=await owner.produce(f.f.f.f.admission,signal);expect(result.storyboards).toHaveLength(3);expect(result.references.map(row=>row.value.inputs.length)).toEqual([3,2,2]);expect(f.f.f.submits()).toBe(10);expect(f.requests).toHaveLength(2);const actual=f.f.f.requests.slice(7) as {inputs:unknown[];prompt:string}[];expect(actual.map(row=>row.inputs.length)).toEqual([3,2,2]);expect(actual[0]!.prompt).toContain("person_A");expect(actual[0]!.prompt).toContain("person_B");expect(actual[0]!.prompt).toContain("window_table");
 expect(actual.every(row=>row.prompt.startsWith("Generate exactly one full-frame still image"))).toBe(true);
 expect(actual.every(row=>!row.prompt.includes('"end_states"')&&!row.prompt.includes('"dialogue_cues"'))).toBe(true);
 expect(await new NativeDramaStoryboardOwner(options).produce(f.f.f.f.admission,signal)).toEqual(result);expect(f.f.f.submits()).toBe(10);expect(f.requests).toHaveLength(2);
 const record=f.options.manifest.resolve(result.storyboards[1]!.media)!;f.f.f.records.get(record.path)!.sha256="f".repeat(64);await expect(owner.produce(f.f.f.f.admission,signal)).rejects.toThrow();expect(f.f.f.submits()).toBe(10);
});

it("retains a rejected contact sheet and stops before spending on later storyboards", async () => {
  const { f, options } = await dramaStoryboardHostFixture();
  let calls = 0;
  const owner = new NativeDramaStoryboardOwner({
    ...options,
    images: { async generateImage(request) {
      calls++;
      return generateContactSheetFixture(options, request);
    } }
  });
  const admission = f.f.f.f.admission;
  for (let attempt = 0; attempt < 2; attempt++) {
    await expect(owner.produce(admission, signal)).rejects.toMatchObject({
      code: "PROVIDER_REJECTED", message: expect.stringContaining("contact sheet"), retryable: false
    });
  }
  expect(calls).toBe(1);
});

it.each(["video-camera","voice","storyboard-size"] as const)("preflights known %s incompatibility before the first paid media call",async mode=>{
 const {creationAdmissionIdentity}=await import("@onepix/agent-contracts"),{productionDigest}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/files.js"),{f,options}=await dramaStoryboardHostFixture(),admission=f.f.f.f.admission;if("kind"in admission.request)throw Error("pipeline");
 const raw=JSON.parse(JSON.stringify(admission.request.input));let expected:string;
 if(mode==="video-camera"){raw.style={schema_version:1,locked_invariants:[],camera:{schema_version:1,framing:"close-up",angle:"eye-level",focal_intent:"",motion:"push-in",strength:0.5,pacing:"slow",transition:"cut",applies_to:["video"],policy:{importance:"required",mechanisms:["native-parameter"]}}};expected="production_style_required_unavailable";}
 else if(mode==="voice"){options.lease={...options.lease,speechConfiguration:()=>({voice_ids:["different-voice"],custom_voice_id_allowed:false,speed:{min:0.5,max:2},reference_audio:false})};expected="drama_speech_configuration_unavailable";}
 else{raw.storyboard.selection.model_id="storyboard-special";options.lease={...options.lease,imageConfiguration:selected=>selected.model_id==="storyboard-special"?{schema_version:1,id:"impossible-canvas",version:"1",dimensions:{kind:"range",multiple:1024,min_edge:16,max_edge:512,min_pixels:256,max_pixels:262144,max_aspect_ratio:1}}:undefined};expected="image_generation_dimensions_unavailable";}
 admission.request.input=raw;admission.input_digest=productionDigest(admission.request);admission.identity_digest=productionDigest(creationAdmissionIdentity(admission));await expect(new NativeDramaStoryboardOwner(options).produce(admission,signal)).rejects.toThrow(expected);expect(f.f.f.submits()).toBe(0);expect(f.requests).toHaveLength(0);
});
it.each(["layout","brand"] as const)("rejects an unbound raw %s parameter before media instead of silently ignoring it at composition",async field=>{
 const {defaultStyleLayout,defaultStyleBrand}=await import("@onepix/domain"),{creationAdmissionIdentity}=await import("@onepix/agent-contracts"),{productionDigest}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/files.js"),{f,options}=await dramaStoryboardHostFixture(),admission=f.f.f.f.admission;if("kind"in admission.request)throw Error("pipeline");admission.request.input.style=JSON.parse(JSON.stringify({schema_version:1,locked_invariants:[],[field]:field==="layout"?defaultStyleLayout:defaultStyleBrand}));admission.input_digest=productionDigest(admission.request);admission.identity_digest=productionDigest(creationAdmissionIdentity(admission));
 await expect(new NativeDramaStoryboardOwner(options).preflight(admission,(await new (await import("../../../../packages/node-engine/src/internal/utility/short-drama/screenplay-owner.js")).NativeDramaScreenplayOwner(options).resolve(admission,signal)).value,signal)).rejects.toThrow("production_style_composition_binding_unavailable");expect(f.f.f.submits()).toBe(0);expect(f.requests).toHaveLength(0);
});
