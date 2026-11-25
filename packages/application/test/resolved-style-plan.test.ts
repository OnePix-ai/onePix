import { expect, it } from "vitest";
import { type StyleSourceRevision } from "@onepix/domain";
import { stylePlanInputFixture as fixture, stylePlanDigest as digest } from "./style-plan-fixture.js";
import { buildResolvedStylePlan, compileStylePrompt } from "../src/creation/resolved-style-plan.js";


it("pins exact sources and compiles art into the actual media prompt without claiming visual quality", () => {
  const input = fixture(), plan = buildResolvedStylePlan(input, digest);
  const prompt = compileStylePrompt("Two people in a cafe.", plan, "shot-1");
  expect(prompt).toContain("watercolor");
  expect(prompt).toContain("soft side light");
  expect(compileStylePrompt(prompt, plan, "shot-1")).toBe(prompt);
  expect(plan.shots[0]?.effects[0]).toMatchObject({ execution: "pending", mechanism: "prompt-guidance", visual_assessment: "not-assessed" });
  expect(plan.digest).toHaveLength(64);
  input.sources[2]!.body.description = "changed later";
  expect(compileStylePrompt("Two people in a cafe.", plan, "shot-1")).toBe(prompt);
});
it("inherits the already resolved root for component-only selections and preserves explicit clearing",()=>{
 const input=fixture(),plan=buildResolvedStylePlan({...input,selection:{schema_version:1,components:{brand:null}}},digest);
 expect(plan.task_slots.layout.ref).toEqual(input.neutral);expect(plan.task_slots.art.ref).toEqual(input.sources[2]!.metadata.ref);
 const cleared=buildResolvedStylePlan({...input,selection:{schema_version:1,preset:null,components:{brand:null}}},digest);
 expect(cleared.task_slots.art.ref).toBeNull();
});
it("rejects required unsupported effects before any generation service is entered", () => {
  expect(() => buildResolvedStylePlan(fixture(true), digest)).toThrow(/required.*native-parameter/u);
});
it("does not redraw existing media or replace locked shot treatment", () => {
  const input = fixture(); input.shots[0]!.existing = true; input.shots[0]!.locked = true;
  const plan = buildResolvedStylePlan(input, digest);
  expect(compileStylePrompt("Original", plan, "shot-1")).toBe("Original");
  expect(plan.shots[0]?.effects.every(effect => effect.execution === "not-applicable")).toBe(true);
});
it("projects an accepted image camera move into the actual bounded motion contract", () => {
  const input = fixture(), camera = input.sources[2]!;
  camera.body = { schema_version: 2, style_type: "camera", description: "", spec: { schema_version: 1, framing: "close-up", angle: "eye-level", focal_intent: "", motion: "push-in", strength: 0.5, pacing: "unspecified", transition: "unspecified", applies_to: ["image"], policy: { importance: "preferred", mechanisms: ["prompt-guidance", "local-motion"] } } };
  const rehash = (source: StyleSourceRevision) => { const { digest: _, ...ref } = source.metadata.ref; source.metadata.ref.digest = digest({ metadata: { ...source.metadata, ref }, body: source.body }); };
  rehash(camera);
  const preset = input.sources[0]!;
  if (preset.body.schema_version !== 2 || preset.body.style_type !== "preset") throw Error("Missing preset");
  preset.body.spec.art = null; preset.body.spec.camera = { ...camera.metadata.ref, kind: "style" }; rehash(preset);
  input.root = preset.metadata.ref; input.selection.preset = { ...preset.metadata.ref, kind: "style" };
  const shot = buildResolvedStylePlan(input, digest).shots[0]!;
  expect(shot.visual_motion).toEqual({ kind: "image_pan_zoom", interpolation: "linear", from: { zoom: 1, center_x: 0.5, center_y: 0.5 }, to: { zoom: 1.075, center_x: 0.5, center_y: 0.5 } });
});

it("projects an accepted crossfade between unlocked still images without changing the authored clock",async()=>{
 const {creationFixture}=await import("./creation-fixture.js"),{applyResolvedStylePlan}=await import("../src/creation/resolved-style-plan.js");
 const input=fixture(),camera=input.sources[2]!;
 camera.body={schema_version:2,style_type:"camera",description:"",spec:{schema_version:1,framing:"unspecified",angle:"unspecified",focal_intent:"",motion:"unspecified",strength:0,pacing:"unspecified",transition:"crossfade",applies_to:["image","video"],policy:{importance:"required",mechanisms:["local-render"]}}};
 const rehash=(source:StyleSourceRevision)=>{const {digest:_,...ref}=source.metadata.ref;source.metadata.ref.digest=digest({metadata:{...source.metadata,ref},body:source.body});};rehash(camera);
 const preset=input.sources[0]!;if(preset.body.schema_version!==2||preset.body.style_type!=="preset")throw Error("preset");preset.body.spec.art=null;preset.body.spec.camera={...camera.metadata.ref,kind:"style"};rehash(preset);input.root=preset.metadata.ref;input.selection.preset={...preset.metadata.ref,kind:"style"};
 const document=creationFixture();document.resource_bindings=[];document.shots=document.shots.slice(0,2);document.timeline.clips=document.timeline.clips.slice(0,2);document.brief.output.duration_frames=400;
 const plan=buildResolvedStylePlan({...input,shots:document.shots.map(shot=>({id:shot.id,kind:"image",existing:false,locked:false}))},digest);
 const changed=applyResolvedStylePlan(document,plan);
 expect(changed.timeline.transitions?.[0]).toMatchObject({kind:"crossfade",left_clip_id:"clip_1",right_clip_id:"clip_2",duration_frames:6});
 expect(changed.timeline.clips).toEqual(document.timeline.clips);expect(changed.brief.output).toEqual(document.brief.output);
 const protectedWork={...document,timeline:{...document.timeline,transitions:[{id:"explicit",kind:"cut" as const,left_clip_id:"clip_1",right_clip_id:"clip_2",duration_frames:0 as const}]}};
 expect(applyResolvedStylePlan(protectedWork,plan).timeline.transitions).toEqual(protectedWork.timeline.transitions);
 expect(()=>buildResolvedStylePlan({...input,shots:[{id:"a",kind:"video",existing:false,locked:false},{id:"b",kind:"video",existing:false,locked:false}]},digest)).toThrow(/required/u);
});

it("summarizes executed mechanisms for the existing task status without claiming visual matching",async()=>{
 const {summarizeStyleExecution}=await import("../src/creation/resolved-style-plan.js"),plan=buildResolvedStylePlan(fixture(),digest);
 const effect=(path:string,mechanism:"local-render"|"prompt-guidance",execution:"applied"|"skipped")=>({path,mechanism,execution,importance:"preferred" as const,reason:"",visual_assessment:"not-assessed" as const});
 const result=summarizeStyleExecution({schema_version:1,kind:"style-local-execution",root:plan.root,task_id:plan.task_id,plan_digest:plan.digest,composition_receipt:{schema_version:1,id:`res_${"a".repeat(26)}`,task_id:plan.task_id,digest:"a".repeat(64)},output:{schema_version:1,id:`art_${"a".repeat(26)}`,task_id:plan.task_id,kind:"video",digest:"b".repeat(64)},shots:[{shot_id:"a",effects:[effect("layout","local-render","applied"),effect("art.medium","prompt-guidance","applied"),effect("art.reference_images.0","prompt-guidance","skipped")]}],visual_assessment:"not-assessed"});
 expect(result).toMatchObject({layout_shots:1,prompt_guidance_shots:1,skipped_effects:1,visual_assessment:"not-assessed",root:plan.root});
 expect(JSON.stringify(result)).not.toContain("watercolor");
});
it("retains guidance when a content prompt includes only the style marker",()=>{
 const plan=buildResolvedStylePlan(fixture(),digest),base=`Scene text\n\n[onePix style ${plan.digest}]\n`;
 expect(compileStylePrompt(base,plan,"shot-1")).toContain("watercolor");
});

it("can resolve a retained V1 selection again without inventing new component overrides",async()=>{
 const {source}=await import("../../resources/test/style-profile-fixture.js"),{pinnedStyleSelection}=await import("../src/creation/resolved-style-plan.js");
 const legacy=source(),original=fixture(),input={...original,root:legacy.metadata.ref,neutral:legacy.metadata.ref,sources:[legacy],selection:{schema_version:1 as const,preset:{...legacy.metadata.ref,kind:"style" as const},title_font:"smiley-sans" as const}};
 const plan=buildResolvedStylePlan(input,digest),retained=pinnedStyleSelection(plan);
 expect(()=>buildResolvedStylePlan({...input,selection:retained},digest)).not.toThrow();
 expect(retained.components).toBeUndefined();expect(retained.shots).toBeUndefined();
 expect(retained.title_font).toBe("smiley-sans");
});

it("retains exact role font pins and typography when resolving a V1 style",async()=>{
 const {source}=await import("../../resources/test/style-profile-fixture.js"),{pinnedStyleSelection}=await import("../src/creation/resolved-style-plan.js");
 const legacy=source(),original=fixture();
 const typography={title_font_pin:{kind:"system" as const,name:"Songti SC",resource:{schema_version:1 as const,task_id:original.task_id,id:`res_${"a".repeat(26)}`,digest:"b".repeat(64)}},title_typography:{size_px:48},subtitle_typography:{italic:true}};
 const input={...original,root:legacy.metadata.ref,neutral:legacy.metadata.ref,sources:[legacy],selection:{schema_version:1 as const,preset:{...legacy.metadata.ref,kind:"style" as const},...typography}};
 expect(pinnedStyleSelection(buildResolvedStylePlan(input,digest))).toMatchObject(typography);
});

it("recompiles a pinned V1 source when the shared editor submits an empty component selection",async()=>{
 const {source}=await import("../../resources/test/style-profile-fixture.js"),{pinnedStyleSelection}=await import("../src/creation/resolved-style-plan.js");
 const legacy=source(),original=fixture();
 const plan=buildResolvedStylePlan({...original,root:legacy.metadata.ref,neutral:legacy.metadata.ref,sources:[legacy],selection:{schema_version:1,components:{},shots:[]}},digest);
 expect(plan.root).toEqual(legacy.metadata.ref);
 expect(plan.task_slots).toEqual({layout:{ref:legacy.metadata.ref,origin:"preset"},brand:{ref:null,origin:"preset"},art:{ref:null,origin:"preset"},camera:{ref:null,origin:"preset"}});
 expect(plan.shots[0]!.slots.layout.ref).toEqual(legacy.metadata.ref);
 expect(pinnedStyleSelection(plan)).toEqual({schema_version:1,preset:{...legacy.metadata.ref,kind:"style"}});
});

it.each(["reference","clear"] as const)("still refuses a meaningful %s component override on a pinned V1 source",async kind=>{
 const {source}=await import("../../resources/test/style-profile-fixture.js");
 const legacy=source(),original=fixture();
 expect(()=>buildResolvedStylePlan({...original,root:legacy.metadata.ref,neutral:legacy.metadata.ref,sources:[legacy],selection:{schema_version:1,components:{layout:kind==="reference"?{...legacy.metadata.ref,kind:"style"}:null}}},digest)).toThrow("Upgrade the preserved V1 source before composing new style components");
});
