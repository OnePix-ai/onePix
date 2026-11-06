import {expect,it} from "vitest";
import {AssetPreparationService,assetPreparationCapabilityId} from "../src/creation/asset-preparation.js";
import {assetFixture,preparationPorts,hash} from "./asset-preparation-fixture.js";
const signal=new AbortController().signal;
it("preserves global style locks alongside local asset locks in every technical view and its consumed proof",async()=>{
 const input=assetFixture(),f=preparationPorts(),global={id:"style_2d",kind:"other" as const,value:"Keep the entire scene and every subject in flat 2D cartoon style",locked:true};input.style={...input.style,locked_invariants:[global,...input.asset.definition.invariants]};const before=hash(input);
 await new AssetPreparationService(f.ports).prepare(input,signal);
 expect(f.generated).toHaveLength(2);for(const view of f.generated){expect(view.prompt).toContain(global.value);expect(view.prompt).toContain("original material");expect(view.style.consumed_projection.locks).toEqual([global,...input.asset.definition.invariants]);}
 expect(hash(input)).toBe(before);
});
it.each(["conflict","capacity"] as const)("rejects global/local lock %s before normalization or generation",async defect=>{
 const input=assetFixture(),f=preparationPorts();input.style={...input.style,locked_invariants:defect==="conflict"?[{...input.asset.definition.invariants[0]!,value:"conflicting original material"}]:Array.from({length:64},(_,index)=>({id:`global_${index}`,kind:"other" as const,value:`Preserve rule ${index}`,locked:true}))};
 await expect(new AssetPreparationService(f.ports).prepare(input,signal)).rejects.toThrow();expect(f.normalized).toHaveLength(0);expect(f.generated).toHaveLength(0);
});
it.each(["human","object"] as const)("prepares %s through the same service and derives only missing views from the selected main image",async category=>{
 const f=preparationPorts(),service=new AssetPreparationService(f.ports),input=assetFixture(category,category==="human"?["front","left","back"]:undefined),before=hash(input.asset.sources[0]);
 const result=await service.prepare(input,signal);expect(f.generated).toHaveLength(2);expect(f.generated.map(view=>view.angle)).toEqual(category==="human"?["left","back"]:["left","top"]);expect(f.generated.every(view=>view.reference!==undefined)).toBe(true);expect(hash(input.asset.sources[0])).toBe(before);expect(result.view_set.main_view_id).toBeDefined();expect(result.view_set.views).toHaveLength(3);
 await service.prepare(input,signal);expect(f.generated).toHaveLength(2);
});
it.each([{sources:["front","left","top"]},{sources:["front","left"]}])("adopts all real photographs and generates exactly the missing angles: $sources",async ({sources})=>{
 const f=preparationPorts(),result=await new AssetPreparationService(f.ports).prepare({...assetFixture("object",undefined,sources),...(sources.length===3?{capability_plan:undefined}:{})},signal);expect(f.generated).toHaveLength(3-sources.length);expect(result.sources).toHaveLength(sources.length);
});
it("rejects unresolved multi-subject sources and unknown angle before generation",async()=>{
 for(const failure of ["subject","angle"]){const input=assetFixture(),f=preparationPorts();if(failure==="subject")input.asset.sources[0]!.subject={kind:"unresolved"};else delete input.asset.sources[0]!.known_view;await expect(new AssetPreparationService(f.ports).prepare(input,signal)).rejects.toThrow();expect(f.generated).toHaveLength(0);}
});
it("retains a late completed node and stops before another paid generation after cancellation",async()=>{
 const input=assetFixture(),f=preparationPorts(),abort=new AbortController(),generate=f.ports.generate;f.ports.generate=async request=>{const result=await generate(request);abort.abort();return result;};await expect(new AssetPreparationService(f.ports).prepare(input,abort.signal)).rejects.toThrow();expect(f.generated).toHaveLength(1);expect([...f.nodes.values()].some(view=>view.origin.kind==="generation")).toBe(true);
});
it("rejects cyclic preparation dependencies before effects",async()=>{
 const input=assetFixture(),f=preparationPorts();input.asset.nodes[0]!.depends_on=[input.asset.nodes[1]!.id];await expect(new AssetPreparationService(f.ports).prepare(input,signal)).rejects.toThrow("asset_preparation_cycle");expect(f.normalized).toHaveLength(0);expect(f.generated).toHaveLength(0);
});
it("validates custom angle parameters before effects and forwards explicit yaw and pitch",async()=>{
 const incomplete=assetFixture("object",["front","custom"]),first=preparationPorts();await expect(new AssetPreparationService(first.ports).prepare(incomplete,signal)).rejects.toThrow();expect(first.generated).toHaveLength(0);
 const input=assetFixture("object",["front","custom"]),custom_angle={yaw_degrees:35,pitch_degrees:15},node=input.asset.nodes[1]!,oldId=assetPreparationCapabilityId(input.asset.definition,node,hash);Object.assign(node,{custom_angle});input.capability_plan.nodes.find(row=>row.requirement.id===oldId)!.requirement.id=assetPreparationCapabilityId(input.asset.definition,{...node,custom_angle},hash);const f=preparationPorts(),generate=f.ports.generate;f.ports.generate=async request=>({...await generate(request),...(request.angle==="custom"?{custom_angle}: {})});
 const result=await new AssetPreparationService(f.ports).prepare(input,signal);expect(f.generated[0]!.prompt).toContain("35");expect(f.generated[0]!.prompt).toContain("15");expect(result.view_set.views[1]!.custom_angle).toEqual(custom_angle);
});
it("honors an explicit redraw and the declared parent view rather than silently adopting or substituting a reference",async()=>{
 const input=assetFixture(),f=preparationPorts();f.allowRedraw();input.asset.nodes[0]!.kind="generate";input.asset.nodes[2]!.depends_on=[input.asset.nodes[1]!.id];
 const result=await new AssetPreparationService(f.ports).prepare(input,signal);expect(f.generated).toHaveLength(3);expect(f.generated[0]!.reference).toEqual(input.asset.sources[0]!.source);expect(f.generated[2]!.reference).toEqual(result.view_set.views[1]!.media);
});
it("can derive an unrepresented required angle from an explicitly selected source angle",async()=>{
 const input=assetFixture("object",["left"],["front"]),f=preparationPorts();input.asset.nodes[0]!.depends_on=[];input.asset.nodes[0]!.source_binding_id="source_front";
 const result=await new AssetPreparationService(f.ports).prepare(input,signal);expect(f.generated).toHaveLength(1);expect(f.generated[0]!.reference).toEqual(input.asset.sources[0]!.source);expect(result.view_set.views[0]!.angle).toBe("left");
});
it("uses a projected work image only as a generated view's conditioning input", async () => {
 const input=assetFixture("object",["front"],[]),f=preparationPorts(),original=assetFixture().asset.sources[0]!.source;
 const projected={...original,id:`art_${"e".repeat(26)}`};
 Object.assign(input.asset.nodes[0]!,{reference_artifact:original});
 const service=new AssetPreparationService({...f.ports,conditioningReference:async()=>projected});
 const result=await service.prepare(input,signal);
 expect(f.generated[0]!.references).toEqual([projected]);
 expect(result.sources).toEqual([]);
 expect(result.view_set.views[0]!.origin.kind).toBe("generation");
});
it("requires actual normalization evidence for a region or EXIF-oriented source before generation",async()=>{const input=assetFixture(),f=preparationPorts();input.asset.sources[0]!.subject={kind:"region",authority:"user",region:{coordinate_system:"oriented-normalized",x:0,y:0,width:0.5,height:1}};await expect(new AssetPreparationService(f.ports).prepare(input,signal)).rejects.toThrow("asset_source_normalization_required");expect(f.generated).toHaveLength(0);});
it("retains real opaque operation identities including separators",async()=>{const input=assetFixture(),f=preparationPorts();input.operation_id="asset:prepare.1";await expect(new AssetPreparationService(f.ports).prepare(input,signal)).resolves.toBeDefined();});
it("requires original user redraw authority before replacing an already selected source view",async()=>{const input=assetFixture(),f=preparationPorts();input.asset.nodes[0]!.kind="generate";await expect(new AssetPreparationService(f.ports).prepare(input,signal)).rejects.toThrow("asset_redraw_not_authorized");expect(f.generated).toHaveLength(0);});
it("preserves adopted photographs when a required generation style has no mechanism and records the reason",async()=>{
 const input=assetFixture("object",undefined,["front","left","top"]),f=preparationPorts();const art={schema_version:1,medium:"photographic",palette:"",texture:"",lighting:"",details:"",reference_images:[],native_preset:"unsupported",policy:{importance:"required",mechanisms:["native-parameter"]}};
 const result=await new AssetPreparationService(f.ports).prepare({...input,capability_plan:undefined,style:{...input.style,art}},signal);expect(f.generated).toHaveLength(0);const report=result.evidence.map(ref=>f.json.get(ref.id)).find(value=>value&&typeof value==="object"&&"kind"in value&&value.kind==="asset-style-consumption");expect(JSON.stringify(report)).toContain("not-applicable");
});
it("rejects independently imagined secondary views before any image generation",async()=>{
 const input=assetFixture("human",["front","left","back"],[]),f=preparationPorts();input.asset.nodes.forEach(node=>{node.depends_on=[];});await expect(new AssetPreparationService(f.ports).prepare(input,new AbortController().signal)).rejects.toThrow("asset_secondary_view_reference_required");expect(f.generated).toHaveLength(0);
});
