import {createHash} from "node:crypto";
import {expect,it} from "vitest";
import {canonicalCreationValue,compositionExecutionBudgetSchema} from "@onepix/application";
import {defaultStyleBrand,defaultStyleLayout,styleSourceBodySchema,styleSourceRevisionSchema,videoCreationDocumentSchema,type ResourceRevisionRef,type ResourceScope,type StylePreviewCase,type StyleSourceBody} from "@onepix/domain";
import {stylePreviewTaskAdmissionSchema} from "@onepix/library-management";
import {compositionRasterPlaneSchema,compositionSceneSchema,planComposition} from "@onepix/media";
import {resourceContentDigest} from "../../../packages/persistence/src/resource-owner-store.js";
import {source as legacyStyle} from "../../../packages/resources/test/style-profile-fixture.js";
import {representativeCompositionPresentation} from "../src/utility/media/composition-execution-service.js";
import {stylePreviewSourcePolicy} from "../src/utility/media/style-representative-owner.js";
const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
function owned(id:string,body:StyleSourceBody,dependencies:ResourceRevisionRef[]=[],scope:ResourceScope={kind:"global"}){
 const metadata=legacyStyle().metadata;
 const value=styleSourceRevisionSchema.parse({metadata:{...metadata,ref:{...metadata.ref,id,scope,digest:"0".repeat(64)},dependencies},body});
 value.metadata.ref.digest=resourceContentDigest(value);return value;
}
function fixture(titleVisible:boolean|undefined,layoutScope:ResourceScope={kind:"global"},rootKind:"preset"|"layout"="preset",sampleId:StylePreviewCase["id"]="scene-long-zh"){
 const layout=owned("preview.layout",styleSourceBodySchema.parse({schema_version:2,style_type:"layout",description:"Exact local layout",spec:{...defaultStyleLayout,...(titleVisible===undefined?{}:{title_visible:titleVisible})}}),[],layoutScope);
 const brand=owned("preview.brand",styleSourceBodySchema.parse({schema_version:2,style_type:"brand",description:"Exact local brand",spec:defaultStyleBrand}));
 const source=rootKind==="layout"?layout:owned("preview.preset",{schema_version:2,style_type:"preset",description:"Exact preset",spec:{schema_version:1,layout:{...layout.metadata.ref,kind:"style"},brand:{...brand.metadata.ref,kind:"style"},art:null,camera:null}},[layout.metadata.ref,brand.metadata.ref]);
 const sample={schema_version:1 as const,id:sampleId,aspect:"9:16" as const},policy=stylePreviewSourcePolicy(sample),task_id=`task_${"a".repeat(26)}`;
 const media={schema_version:1 as const,id:`art_${"s".repeat(26)}`,task_id,kind:"image" as const,digest:policy.source.digest};
 const selected={id:"representative_source",revision:0};
 const document=videoCreationDocumentSchema.parse({schema_version:2,work_kind:"video",id:`style_preview_${task_id}`,revision:0,brief:{title:policy.title,objective:"Local fixed-sample preview",language:"zh-CN",output:{schema_version:1,width:1080,height:1920,fps:{numerator:30,denominator:1},duration_frames:180,duration_tolerance_frames:0}},shots:[{id:"representative",intent:"Fixed sample",duration_frames:180,caption:policy.caption,...("overlays" in policy?{overlays:policy.overlays}:{}),candidates:[selected],selected_visual:selected,locked:{visual:false,duration:false,caption:false}}],artifacts:[{...selected,kind:"image",digest:media.digest,dependencies:[],content:media}],timeline:{clips:[{id:"representative_clip",shot_id:"representative",artifact:selected,start_frame:0,duration_frames:180,source_in_frame:0}]},audio_tracks:[],resource_bindings:[{ref:source.metadata.ref,target_shot_id:"representative"}]});
 const admission=stylePreviewTaskAdmissionSchema.parse({schema_version:1,actor:"user",operation_id:"resource_operation_presentation",task_id,scope:{kind:"global"},created_at:"2026-11-02T00:00:00Z",request:{schema_version:1,purpose:"representative",style:source.metadata.ref,sample,scene_digest:hash({policy,style:source.metadata.ref}),budget:{max_render_attempts:4,max_duration_ms:60000},media_budget:{policy_version:1,composition:{max_attempts:1,max_input_bytes:268435456,max_output_bytes:536870912,max_duration_ms:120000},thumbnail:{max_attempts:1,max_input_bytes:536870912,max_output_bytes:25165824,max_duration_ms:30000}}}});
 const budget=admission.request.media_budget;
 const owner={owner:{kind:"representative" as const,id:admission.operation_id,digest:hash(admission)},task_id,scope:admission.scope,document,document_digest:hash(document),variant:{id:"representative",revision:0,purpose:"preview" as const,policy_version:policy.id},budget:compositionExecutionBudgetSchema.parse({schema_version:1,id:`style_media_${hash(admission)}`,parent:{id:admission.operation_id,digest:hash(admission)},policy_version:`${policy.id}:media-${budget.policy_version}`,composition:budget.composition,thumbnail:budget.thumbnail}),representative_style:{source,components:rootKind==="layout"?[]:[layout,brand]}};
 const raster=(role:"title"|"caption")=>{
  const id=role==="title"?"t":"c",digest=(role==="title"?"a":"b").repeat(64);
  return compositionRasterPlaneSchema.parse({kind:"raster",id:`plane_${role}`,artifact:{schema_version:1,id:`art_${id.repeat(26)}`,task_id,kind:"image",digest},revision:0,start_frame:0,duration_frames:180,coordinate_space:"scene",text:{measurement_ref:{schema_version:1,id:`res_${id.repeat(26)}`,task_id,digest:"d".repeat(64)},measurement:{schema_version:1,id:`measurement_${role}`,revision:0,renderer_id:"controlled.renderer",renderer_version:"1",work:{id:document.id,revision:0},shot_id:"representative",role,content:role==="title"?policy.title:policy.caption,style:source.metadata.ref,font_digests:["f".repeat(64)],width:1080,height:1920,bounds:[{x:10,y:10,width:500,height:40}],safe_area:{x:0,y:0,width:1080,height:1920},raster_digest:digest}}});
 };
 const input={document,sources:[{original:{...selected,digest:media.digest},artifact:media,evidence:policy.source.expectation}],scenes:[compositionSceneSchema.parse({shot_id:"representative",background:"#000000",media:{rect:{x:0,y:0,width:1080,height:1920},fit:"cover",position:"center",corner_radius_px:0},layers:[{kind:"media"},raster("caption")]})],output:{schema_version:1,id:`art_${"v".repeat(26)}`,task_id,kind:"video"}};
 return {owner,admission,input,raster};
}
it.each(["preset","layout"] as const)("composes an exact hidden-title %s with its measured caption and still refuses a missing caption",kind=>{
 const f=fixture(false,{kind:"global"},kind),presentation=representativeCompositionPresentation(f.owner,f.admission);
 expect(presentation).toEqual({});expect(planComposition(f.input,presentation).kind).toBe("composition");
 f.input.scenes[0]!.layers=[{kind:"media"}];
 expect(()=>planComposition(f.input,presentation)).toThrow("Every authored cue needs one exact measured raster");
});
it.each(["preset","layout"] as const)("requires the fixed sample title raster when its exact %s explicitly shows titles",kind=>{
 const f=fixture(true,{kind:"global"},kind),presentation=representativeCompositionPresentation(f.owner,f.admission);
 expect(presentation).toEqual({explicitPresentationTitles:[{shot_id:"representative",title:"桌边的一个决定"}]});
 expect(()=>planComposition(f.input,presentation)).toThrow("Every authored cue needs one exact measured raster");
 f.input.scenes[0]!.layers.push(f.raster("title"));expect(planComposition(f.input,presentation).kind).toBe("composition");
});
it.each(["absent","V1","default"] as const)("keeps the measured title requirement for %s source proof",kind=>{
 const f=fixture(kind==="default"?undefined:false);
 if(kind==="absent")Reflect.deleteProperty(f.owner,"representative_style");
 if(kind==="V1"){
  f.owner.representative_style={source:legacyStyle(),components:[]};f.admission.request.style=f.owner.representative_style.source.metadata.ref;
  f.owner.document.resource_bindings[0]!.ref=f.admission.request.style;f.owner.document_digest=hash(f.owner.document);
  f.admission.request.scene_digest=hash({policy:stylePreviewSourcePolicy(f.admission.request.sample),style:f.admission.request.style});f.owner.owner.digest=hash(f.admission);
  f.owner.budget={...f.owner.budget,id:`style_media_${hash(f.admission)}`,parent:{id:f.admission.operation_id,digest:hash(f.admission)}};
 }
 expect(representativeCompositionPresentation(f.owner,f.admission)).toEqual({explicitPresentationTitles:[{shot_id:"representative",title:"桌边的一个决定"}]});
});
it.each(["root body","layout body","foreign root","missing layout","wrong layout pin","duplicate component","extra component"] as const)("rejects %s instead of treating a missing title raster as hidden",kind=>{
 const f=fixture(false),proof=f.owner.representative_style;
 if(kind==="root body")proof.source.body.description="Changed source bytes";
 if(kind==="layout body"){const body=proof.components[0]!.body;if(body.schema_version!==2||body.style_type!=="layout")throw Error("Expected layout");body.spec.title_visible=true;}
 if(kind==="foreign root")proof.source.metadata.ref.id="foreign.preset";
 if(kind==="missing layout")proof.components.shift();
 if(kind==="wrong layout pin"){const original=proof.components[0]!;proof.components[0]=owned("foreign.layout",original.body);}
 if(kind==="duplicate component")proof.components.push(structuredClone(proof.components[0]!));
 if(kind==="extra component")proof.components.push(owned("unselected.layout",proof.components[0]!.body));
 expect(()=>representativeCompositionPresentation(f.owner,f.admission)).toThrow();
});
it("rejects an exactly hashed component outside its preset's scope",()=>{
 const f=fixture(false,{kind:"project",project_id:`project_${"p".repeat(26)}`});
 expect(()=>representativeCompositionPresentation(f.owner,f.admission)).toThrow();
});

it("uses authored presentation cues instead of an ordinary title for the fixed short-drama sample", () => {
 const f = fixture(true, {kind:"global"}, "preset", "short-drama-presentation");
 expect(representativeCompositionPresentation(f.owner, f.admission)).toEqual({});
 expect(f.owner.document.shots[0]!.overlays?.map(({ kind, start_frame, duration_frames }) => ({ kind, start_frame, duration_frames }))).toEqual([
  { kind: "opening", start_frame: 0, duration_frames: 50 },
  { kind: "character", start_frame: 56, duration_frames: 60 },
  { kind: "ending", start_frame: 126, duration_frames: 54 },
 ]);
 f.owner.document.shots[0]!.overlays![0]!.duration_frames--;
 f.owner.document_digest = hash(f.owner.document);
 expect(() => representativeCompositionPresentation(f.owner, f.admission)).toThrow("Representative explicit presentation differs from its fixed source policy");
});
