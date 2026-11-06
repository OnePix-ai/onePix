import {expect,it} from "vitest";
import {dramaStoryboardHostFixture} from "./drama-storyboard-host-fixture.js";
import {resolveNativeDramaCapabilities} from "../../../../packages/node-engine/src/internal/utility/short-drama/capabilities.js";
const signal=new AbortController().signal;
it("retains exact production semantics for cold readonly evidence without constructing provider ports",async()=>{
 const {NativeDramaScreenplayOwner}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/screenplay-owner.js");const {retainDramaEnvironment,readDramaEnvironment}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/environment.js"),{f,options}=await dramaStoryboardHostFixture(),admission=f.f.f.f.admission;if("kind"in admission.request)throw Error("pipeline");
 const screenplay=(await new NativeDramaScreenplayOwner(options).resolve(admission,signal)).value;await retainDramaEnvironment(options,admission,options.lease,screenplay,signal);const restored=await readDramaEnvironment(options,admission,screenplay,signal);expect(restored.snapshot).toEqual(options.lease.snapshot);expect(resolveNativeDramaCapabilities(admission.request.input as never,restored,screenplay)).toEqual(resolveNativeDramaCapabilities(admission.request.input as never,options.lease,screenplay));expect(()=>restored.resolveImage({provider_id:"p",profile_id:"x",model_id:"y"})).toThrow("drama_evidence_readonly");expect(f.f.f.submits()).toBe(0);expect(f.requests).toHaveLength(0);
 const changed=structuredClone(screenplay);changed.scenes[0]!.utterances[1]!.text+="tampered";await expect(readDramaEnvironment(options,admission,changed,signal)).rejects.toThrow("drama_environment_screenplay_changed");
 const record=(await options.artifacts.list(admission.task_id)).find(row=>row.path==="production/stages/environment.json")!;f.f.f.records.get(record.path)!.sha256="f".repeat(64);await expect(readDramaEnvironment(options,admission,screenplay,signal)).rejects.toThrow();
});

it("uses the authenticated adopted screenplay when original retained JSON has a different byte digest",async()=>{
 const {creationAdmissionIdentity}=await import("@onepix/agent-contracts"),{productionDigest,productionBytesDigest}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/files.js"),{resourceRefSchema}=await import("@onepix/domain"),{NativeDramaScreenplayOwner}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/screenplay-owner.js"),{retainDramaEnvironment,readDramaEnvironment}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/environment.js"),{f,options}=await dramaStoryboardHostFixture(),admission=f.f.f.f.admission;if("kind"in admission.request)throw Error("pipeline");const input=admission.request.input as any,value=input.screenplay.value,bytes=new TextEncoder().encode(JSON.stringify(value,null,2)),digest=productionBytesDigest(bytes),original=resourceRefSchema.parse({schema_version:1,task_id:"task_original_script",id:`res_${digest.slice(0,26)}`,digest}),copy={...original,task_id:admission.task_id},reference=await options.resources.putJson(admission.task_id,value,signal);f.f.f.resources.set(copy.id,{bytes,mediaType:"application/json",reference:copy});input.screenplay={kind:"retained",reference:original};admission.input_digest=productionDigest(admission.request);admission.identity_digest=productionDigest(creationAdmissionIdentity(admission));const retained={adopt:async()=>({original:{reference:original,value,copy},adopted:{reference,value}})},owner=new NativeDramaScreenplayOwner({...options,retained}),adopted=await owner.resolve(admission,signal);expect(adopted.reference.digest).not.toBe(original.digest);await retainDramaEnvironment(options,admission,options.lease,adopted.value,signal);expect(await readDramaEnvironment(options,admission,(await owner.resolve(admission,signal)).value,signal)).toHaveProperty("snapshot",options.lease.snapshot);
});

it("refuses a missing original screenplay stage during cold evidence reads without repairing task state",async()=>{
 const {NativeDramaEvidenceReaders}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/evidence-readers.js"),{f,options}=await dramaStoryboardHostFixture(),admission=f.f.f.f.admission,before=await options.artifacts.list(admission.task_id),reader=new NativeDramaEvidenceReaders({...options,entry:()=>({originalAdmission:options.originalAdmission}),composition:()=>({sourceAuthority:options.authority})} as never);await expect(reader.preparation.read({task_id:admission.task_id} as never,signal)).rejects.toThrow("drama_evidence_screenplay_missing");expect(await options.artifacts.list(admission.task_id)).toEqual(before);
});

it.each(["voiceover","narration"] as const)("retains and reopens all-%s shots using a distinct silent selection without unused primary nodes",async mode=>{
 const {creationAdmissionIdentity}=await import("@onepix/agent-contracts"),{productionDigest}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/files.js"),{shortDramaPipelineInputSchema}=await import("@onepix/application"),{NativeDramaScreenplayOwner}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/screenplay-owner.js"),{retainDramaEnvironment,readDramaEnvironment}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/environment.js"),{f,options}=await dramaStoryboardHostFixture(),admission=f.f.f.f.admission;if("kind"in admission.request)throw Error("pipeline");const input=shortDramaPipelineInputSchema.parse(admission.request.input),primary=input.video.selection,silent={...primary,model_id:"ordinary-silent"},original=options.lease.productionCapabilities!;input.video.silent={selection:silent,route_id:"first-frame"};if(mode==="voiceover")input.video.dialogue_route="voiceover";else for(const shot of input.shots){shot.speaker_targets=[];for(const cue of shot.dialogue_cues)cue.delivery="narration";}admission.request.input=JSON.parse(JSON.stringify(input));admission.input_digest=productionDigest(admission.request);admission.identity_digest=productionDigest(creationAdmissionIdentity(admission));
 const lease={...options.lease,productionCapabilities:(selection:typeof primary,kind:"image"|"video"|"speech")=>selection.model_id===silent.model_id?{...original(primary,"video")!,model_id:silent.model_id}:original(selection,kind)},screenplay=(await new NativeDramaScreenplayOwner(options).resolve(admission,signal)).value,plan=resolveNativeDramaCapabilities(input,lease,screenplay);expect(plan.nodes.filter(row=>row.descriptor.capability==="video").map(row=>row.requirement.selection)).toEqual([silent,silent,silent]);await retainDramaEnvironment(options,admission,lease,screenplay,signal);const restored=await readDramaEnvironment(options,admission,screenplay,signal);expect(restored.productionCapabilities?.(primary,"video")).toBeUndefined();expect(resolveNativeDramaCapabilities(input,restored,screenplay)).toEqual(plan);expect(f.f.f.submits()).toBe(0);expect(f.requests).toHaveLength(0);
});

it("keeps retained execution facts when the registry adds unused routes", async () => {
  const { NativeDramaScreenplayOwner } = await import("../../../../packages/node-engine/src/internal/utility/short-drama/screenplay-owner.js");
  const { retainDramaEnvironment, readDramaEnvironment } = await import("../../../../packages/node-engine/src/internal/utility/short-drama/environment.js");
  const { f, options } = await dramaStoryboardHostFixture();
  const admission = f.f.f.f.admission;
  if ("kind" in admission.request) throw Error("pipeline");
  const screenplay = (await new NativeDramaScreenplayOwner(options).resolve(admission, signal)).value;
  const initial = resolveNativeDramaCapabilities(admission.request.input as never, options.lease, screenplay);
  await retainDramaEnvironment(options, admission, options.lease, screenplay, signal);
  const updatedLease = { ...options.lease, productionCapabilities: (...args: Parameters<NonNullable<typeof options.lease.productionCapabilities>>) => {
    const descriptor = options.lease.productionCapabilities?.(...args);
    if (descriptor?.capability !== "video") return descriptor;
    const silent = descriptor.routes.find(route => route.lip_sync === "none")!;
    return { ...descriptor, routes: [...descriptor.routes,
      { ...silent, id: "same-size" },
      { ...silent, id: "new-size", output_sizes: [{ width: 720, height: 1280 }] },
    ] };
  } };
  const { NativeDramaStoryboardOwner } = await import("../../../../packages/node-engine/src/internal/utility/short-drama/storyboard-production.js");
  const storyboards = new NativeDramaStoryboardOwner({ ...options, lease: updatedLease });
  expect(await storyboards.preflight(admission, screenplay, signal)).toEqual(initial);
  await retainDramaEnvironment(options, admission, updatedLease, screenplay, signal);
  const restored = await readDramaEnvironment(options, admission, screenplay, signal);
  expect(resolveNativeDramaCapabilities(admission.request.input as never, restored, screenplay)).toEqual(initial);
  expect(f.requests).toHaveLength(0);
});
