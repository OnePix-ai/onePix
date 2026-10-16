import {defaultStyleBrand,defaultStyleLayout,sameResourceRevision,styleAssetBodySchema,styleProfileBodySchema,type ResourceRevisionRef,type StyleAssetBodyV2,type StyleProfileBody} from "@onepix/domain";
import {ResourceOwnerError,unwrapResource,type ResourceDigestPort,type ResourceMutationContext,type ResourceMutationOutcome} from "@onepix/application";
import type {StyleResourceOwner} from "./style-owner.js";
function split(body:StyleProfileBody){
 const palette:string[]=[];
 const role=(color:string)=>{
  const base=(["surface","ink","muted","accent"] as const).find(role=>body.rules.colors[role]===color);if(base)return base;
  const index=palette.indexOf(color);if(index>=0)return `palette-${index}`;
  if(palette.length>=8)throw new ResourceOwnerError("validation_failed","Preserved colors exceed the bounded brand palette");
  palette.push(color);return `palette-${palette.length-1}`;
 };
 const caption={...body.rules.caption,background:body.rules.caption.background===null?null:role(body.rules.caption.background),text_color:role(body.rules.caption.text_color)};
 const authored=body.layout_recipes.find(recipe=>recipe.id==="onepix.authored-layout-v1");
 const layout=styleAssetBodySchema.parse({schema_version:2,style_type:"layout",description:body.description,spec:{...defaultStyleLayout,mode:authored?"fixed":"flow",composition:body.rules.composition,media:body.rules.media,typography:body.rules.typography,caption,layout_recipes:authored?[authored,...body.layout_recipes.filter(recipe=>recipe!==authored)]:body.layout_recipes,decorations:[],locked:body.locked_rules.filter(group=>group!=="colors"&&group!=="fonts")}});
 const brand=styleAssetBodySchema.parse({schema_version:2,style_type:"brand",description:body.description,spec:{...defaultStyleBrand,colors:body.rules.colors,palette,fonts:body.rules.fonts,locked:body.locked_rules.filter(group=>group==="colors"||group==="fonts")}});
 if(layout.style_type!=="layout"||brand.style_type!=="brand")throw Error("Invalid converted component types");
 return {layout,brand};
}
/** Every write uses the existing owner and an exact replayable child operation. Nothing is deleted. */
export async function upgradeStyleSource(options:{owner:StyleResourceOwner;context:ResourceMutationContext;ref:ResourceRevisionRef;digests:ResourceDigestPort;isSystemId:(kind:"style",id:string)=>boolean;check:()=>Promise<void>}):Promise<ResourceMutationOutcome>{
 const {owner,check}=options,context=structuredClone(options.context),ref=structuredClone(options.ref);
 if(ref.kind!=="style"||options.isSystemId("style",ref.id))throw new ResourceOwnerError("protected_resource","Clone a protected source before upgrading it");
 await check();const original=unwrapResource(await owner.readRevision(context,ref));await check();
 if(!original||!sameResourceRevision(original.metadata.ref,ref))throw new ResourceOwnerError("not_found","Exact preserved style source is unavailable");
 const body=styleProfileBodySchema.parse(original.body),parts=split(body),seed=await options.digests.digest({context,source:ref,policy:"style-upgrade-1"});
 const identity={kind:"style" as const,id:ref.id,scope:ref.scope},brandId={...identity,id:`style-upgrade-${seed.slice(0,32)}-brand`},layoutId={...identity,id:`style-upgrade-${seed.slice(0,32)}-layout`};
 const fields={name:original.metadata.name,summary:original.metadata.summary,applicability:original.metadata.applicability};
 const mutate=async(step:string,intent:unknown)=>{await check();const result=unwrapResource(await owner.mutate({...context,operation_id:`resource_operation_upgrade_${seed}_${step}`},intent));await check();return result;};
 const exact=async(result:ResourceMutationOutcome)=>{const ref=result.receipt.resource_ref;if(!ref)throw Error("Upgrade child receipt has no exact source");const source=unwrapResource(await owner.readRevision(context,ref));await check();if(!source||!sameResourceRevision(source.metadata.ref,ref))throw Error("Upgrade child source differs from its original receipt");return source;};
 const validate=async(step:string,result:ResourceMutationOutcome)=>{
  const ref=result.receipt.resource_ref!;
  const checked=await mutate(step,{schema_version:1,action:"validate",identity:{kind:"style",id:ref.id,scope:ref.scope},expected_revision:ref.revision,expected_state_revision:result.receipt.state_revision,reason:"Validate exact converted source before switching the preset"});
  const receipt=checked.completion_receipt??checked.receipt;
  if(checked.settlement==="pending"||!("validation" in receipt.result)||receipt.result.validation!=="passed")throw new ResourceOwnerError("validation_failed","Converted style source validation did not pass; all sources were retained");
 };
 // Clone first so controlled font files and old reference bytes retain their real ownership provenance.
 const clone=await mutate("brand_clone",{schema_version:1,action:"clone",identity:brandId,source:ref,reason:"Preserve the original source and copy its controlled files"});
 const copied=styleProfileBodySchema.parse((await exact(clone)).body);
 const brand=styleAssetBodySchema.parse({...parts.brand,spec:{...parts.brand.spec,fonts:copied.rules.fonts}}) as Extract<StyleAssetBodyV2,{style_type:"brand"}>;
 const savedBrand=await mutate("brand",{schema_version:1,action:"update",identity:brandId,expected_revision:clone.receipt.resource_ref!.revision,fields:{...fields,name:`${fields.name.slice(0,120)} · 品牌`},body:brand,reason:"Separate reusable brand tokens and owned fonts"});
 const savedLayout=await mutate("layout",{schema_version:1,action:"create",identity:layoutId,fields:{...fields,name:`${fields.name.slice(0,120)} · 排版`},body:parts.layout,reason:"Separate reusable layout geometry and typography"});
 await validate("brand_validate",savedBrand);await validate("layout_validate",savedLayout);
 const layoutRef={...(await exact(savedLayout)).metadata.ref,kind:"style" as const},brandRef={...(await exact(savedBrand)).metadata.ref,kind:"style" as const};
 const preset:StyleAssetBodyV2={schema_version:2,style_type:"preset",description:body.description,spec:{schema_version:1,layout:layoutRef,brand:brandRef,art:null,camera:null}};
 const updated=await mutate("preset",{schema_version:1,action:"update",identity,expected_revision:ref.revision,fields,body:preset,reason:"Upgrade to exact components while preserving the original revision and media"});
 await validate("preset_validate",updated);
 return updated;
}
