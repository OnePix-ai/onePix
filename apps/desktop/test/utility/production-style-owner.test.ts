import type {ResourceAccessContext} from "@onepix/application";
import {compileProductionStyle} from "@onepix/application";
import {requireVideoCreationDocument} from "@onepix/domain";
import type {ResourceRevisionRef} from "@onepix/domain";
import {expect,it} from "vitest";
import {creationAdmissionIdentity} from "@onepix/agent-contracts";
import {stylePlanInputFixture} from "../../../../packages/application/test/style-plan-fixture.js";
import {fixture} from "./creation-provider-recovery-fixture.js";
import {NativeProductionStyleOwner} from "../../../../packages/node-engine/src/internal/utility/short-drama/style-owner.js";
import {productionDigest} from "../../../../packages/node-engine/src/internal/utility/short-drama/files.js";
const signal=new AbortController().signal;
function setup(){const f=fixture(),style=stylePlanInputFixture();f.admission.document.resource_bindings=[{ref:style.root,dependencies:style.sources.slice(1).map(row=>row.metadata.ref)}];f.admission.document.style_selection=style.selection;f.admission.identity_digest=productionDigest(creationAdmissionIdentity(f.admission));let reads=0;const owner=new NativeProductionStyleOwner({originalAdmission:async()=>f.admission,neutral:async()=>style.neutral,styles:{readRevision:async(_context:ResourceAccessContext,ref:ResourceRevisionRef)=>{reads++;const row=style.sources.find(row=>productionDigest(row.metadata.ref)===productionDigest(ref));return{status:"ok",value:row};}} as never});return{f,style,owner,reads:()=>reads};}
it("resolves the actual selected art and layout revisions for generation and retains exact source identities",async()=>{const f=setup(),value=await f.owner.resolve(f.f.admission,undefined,signal);expect(value.composition_fields).toEqual(expect.arrayContaining(["layout"]));expect(value.value.art?.medium).toBe("watercolor");expect(value.value.art?.lighting).toBe("soft side light");expect(value.sources).toEqual(expect.arrayContaining(f.style.sources.map(row=>row.metadata.ref)));expect(f.reads()).toBeGreaterThan(0);});
it("rejects changed source bytes and an authoring override that conflicts with the selected exact component",async()=>{const f=setup(),resolved=await f.owner.resolve(f.f.admission,undefined,signal);await expect(f.owner.resolve(f.f.admission,{...resolved.value,art:{...resolved.value.art!,medium:"cinematic"}},signal)).rejects.toThrow("production_style_selected_component_conflict");const art=f.style.sources[2]!;if(art.body.schema_version!==2||art.body.style_type!=="art")throw Error("art fixture");art.body.spec.details="Changed without a new revision";await expect(f.owner.resolve(f.f.admission,undefined,signal)).rejects.toThrow("production_style_source_digest");});
it("does not require a style source for an unstyled asset and cannot switch the original admission",async()=>{const f=setup();f.f.admission.document.resource_bindings=[];delete f.f.admission.document.style_selection;f.f.admission.identity_digest=productionDigest(creationAdmissionIdentity(f.f.admission));expect((await f.owner.resolve(f.f.admission,undefined,signal)).sources).toEqual([]);await expect(f.owner.resolve({...f.f.admission,operation_id:"foreign"},undefined,signal)).rejects.toThrow("production_style_original_owner");});
it("rejects a project style under a global work before any repository read",async()=>{
 const f=setup(),source=f.style.sources[0]!;source.metadata.ref.scope={kind:"project",project_id:`project_${"a".repeat(26)}`};const {digest:_digest,...identity}=source.metadata.ref;source.metadata.ref.digest=productionDigest({metadata:{...source.metadata,ref:identity},body:source.body});f.f.admission.document.style_selection={schema_version:1,preset:{...source.metadata.ref,kind:"style"}};f.f.admission.identity_digest=productionDigest(creationAdmissionIdentity(f.f.admission));await expect(f.owner.resolve(f.f.admission,undefined,signal)).rejects.toThrow();expect(f.reads()).toBe(0);
});

it.each(["storyboard","shot-video"] as const)("includes exact scoped continuity in real %s style prompts while retaining selected source pins",async purpose=>{
 const f=setup(),document=requireVideoCreationDocument(f.f.admission.document),shot=document.shots[0]!;
 const text={character:"Keep the same two faces.",appearance:"Keep the navy coat and red scarf.",scene:"Keep the window table on the same side.",style:"Keep the soft watercolor texture in all scoped shots."};
 document.continuity={schema_version:1,visual_pins:[{id:"original",kind:"reference",artifact:{id:"image_a",revision:0},locked:true}],voice_pins:[],requirements:(["character","appearance","scene","style"] as const).map(kind=>({id:`scope_${kind}`,kind,shot_ids:[shot.id],invariants:text[kind],visual_inputs:kind==="style"?[]:[{pin_id:"original",role:"reference_image"}]}))};
 shot.continuity={visuals:[{pin_id:"original",role:"reference_image"}]};
 document.continuity.requirements!.push({id:"other_shot",kind:"style",shot_ids:["off_scope"],invariants:"UNRELATED_SHOT_GUIDANCE",visual_inputs:[]});
 f.f.admission.identity_digest=productionDigest(creationAdmissionIdentity(f.f.admission));
 const before=structuredClone(document),resolved=await f.owner.resolve(f.f.admission,undefined,signal,shot.id,purpose),projection=compileProductionStyle({...resolved.value,purpose});
 for(const value of Object.values(text))expect(projection.prompt).toContain(value);
 expect(projection.prompt).toContain("watercolor");expect(projection.prompt).not.toContain("UNRELATED_SHOT_GUIDANCE");
 expect(resolved.sources).toEqual(expect.arrayContaining(f.style.sources.map(row=>row.metadata.ref)));expect(document).toEqual(before);
 const unscoped=await f.owner.resolve(f.f.admission,undefined,signal);
 expect(productionDigest(resolved.value)).not.toBe(productionDigest(unscoped.value));
 const technical=await f.owner.resolve(f.f.admission,undefined,signal,shot.id,"asset-view");
 expect(technical.value.locked_invariants).toEqual([]);
});

it("keeps text-only style continuity in actual native prompts without requiring a style image or saved asset",async()=>{
 const f=setup(),document=requireVideoCreationDocument(f.f.admission.document),shot=document.shots[0]!;
 document.resource_bindings=[];delete document.style_selection;
 document.continuity={schema_version:1,visual_pins:[],voice_pins:[],requirements:[{id:"look",kind:"style",shot_ids:[shot.id],invariants:"Keep a consistent hand-drawn watercolor look.",visual_inputs:[]}]};
 f.f.admission.identity_digest=productionDigest(creationAdmissionIdentity(f.f.admission));
 const resolved=await f.owner.resolve(f.f.admission,undefined,signal,shot.id,"shot-video");
 expect(compileProductionStyle({...resolved.value,purpose:"shot-video"}).prompt).toContain("Keep a consistent hand-drawn watercolor look.");
 expect(resolved.sources).toEqual([]);expect(f.reads()).toBe(0);
});

it.each(["collision","capacity"] as const)("refuses scoped continuity %s without dropping required guidance",async mode=>{
 const f=setup(),document=requireVideoCreationDocument(f.f.admission.document),shot=document.shots[0]!;
 document.continuity={schema_version:1,visual_pins:[],voice_pins:[],requirements:[{id:"look",kind:"style",shot_ids:[shot.id],invariants:"Keep the exact shared watercolor treatment.",visual_inputs:[]}]};
 f.f.admission.identity_digest=productionDigest(creationAdmissionIdentity(f.f.admission));
 const locks=mode==="collision"?[{id:`continuity_${productionDigest(["look","style"]).slice(0,32)}`,kind:"other" as const,value:"A conflicting unlocked placeholder",locked:false}]:Array.from({length:64},(_,index)=>({id:`existing_${index}`,kind:"other" as const,value:`Existing original lock ${index}`,locked:true}));
 await expect(f.owner.resolve(f.f.admission,{schema_version:1,locked_invariants:locks},signal,shot.id,"storyboard")).rejects.toThrow(mode==="collision"?"production_continuity_invariant_conflict":undefined);
 expect(f.reads()).toBe(0);
});
