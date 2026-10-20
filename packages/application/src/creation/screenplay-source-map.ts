import {z} from "zod";
import {screenplaySchema,resourceRefSchema,productionIdSchema,type ScreenplayV1,type ResourceRef} from "@onepix/domain";
const offset=z.number().int().safe().nonnegative();
const sourceLocationSchema=z.object({start:offset,end:offset,page:z.number().int().positive().max(100000).optional(),paragraph:z.number().int().positive().max(100000).optional()}).strict();
const locatorSchema=z.object({resource:resourceRefSchema,basis:z.enum(["source-text","extracted-text"]),extraction_evidence:resourceRefSchema.optional(),start:offset,end:offset,page:z.number().int().min(1).max(100000).optional(),paragraph:z.number().int().min(1).max(100000).optional()}).strict().refine(value=>value.end>value.start,"screenplay_source_range_invalid");
export const screenplaySourceMapSchema=z.object({schema_version:z.literal(1),screenplay_id:productionIdSchema,screenplay_revision:offset,mode:z.enum(["import","adapt"]),anchors:z.array(z.object({kind:z.enum(["episode","scene","role"]),target_id:productionIdSchema,source:locatorSchema}).strict()).max(4096),unmapped_targets:z.array(z.object({kind:z.enum(["scene","role"]),target_id:productionIdSchema}).strict()).max(192),complete:z.boolean(),utterances:z.array(z.object({utterance_id:productionIdSchema,scene_id:productionIdSchema,role_id:productionIdSchema,locked:z.boolean(),source:locatorSchema}).strict()).max(1024)}).strict().refine(value=>new Set(value.utterances.map(line=>line.utterance_id)).size===value.utterances.length,"screenplay_source_duplicate_line");
export type ScreenplaySourceMapV1=z.infer<typeof screenplaySourceMapSchema>;
export interface ScreenplaySourceMapInputV1 {
 readonly schema_version:1;readonly mode:"import"|"adapt";readonly screenplay:ScreenplayV1;
 readonly sources:readonly {readonly id:string;readonly resource:ResourceRef;readonly text:string;readonly extraction?:{readonly evidence:ResourceRef;readonly locations:readonly {readonly start:number;readonly end:number;readonly page?:number;readonly paragraph?:number}[]}}[];
 readonly mappings:readonly {readonly utterance_id:string;readonly source_id:string;readonly start:number;readonly end:number;readonly page?:number;readonly paragraph?:number}[];
 readonly anchors?:readonly {readonly kind:"episode"|"scene"|"role";readonly target_id:string;readonly source_id:string;readonly start:number;readonly end:number;readonly page?:number;readonly paragraph?:number}[];
 readonly previous?:ScreenplaySourceMapV1;
}
const inputSchema=z.object({schema_version:z.literal(1),mode:z.enum(["import","adapt"]),screenplay:screenplaySchema,sources:z.array(z.object({id:productionIdSchema,resource:resourceRefSchema,text:z.string().max(2_000_000),extraction:z.object({evidence:resourceRefSchema,locations:z.array(sourceLocationSchema).min(1).max(2048)}).strict().optional()}).strict()).min(1).max(128),mappings:z.array(z.object({utterance_id:productionIdSchema,source_id:productionIdSchema,start:offset,end:offset,page:z.number().int().positive().max(100000).optional(),paragraph:z.number().int().positive().max(100000).optional()}).strict()).max(1024),anchors:z.array(z.object({kind:z.enum(["episode","scene","role"]),target_id:productionIdSchema,source_id:productionIdSchema,start:offset,end:offset,page:z.number().int().positive().max(100000).optional(),paragraph:z.number().int().positive().max(100000).optional()}).strict()).max(2048).optional(),previous:screenplaySourceMapSchema.optional()}).strict();
/** Consumes host-admitted extraction/text. The canonical screenplay remains the only dialogue text owner. */
export function mapScreenplaySources(raw:ScreenplaySourceMapInputV1):ScreenplaySourceMapV1 {
 const input=inputSchema.parse(raw),sources=new Map(input.sources.map(source=>[source.id,source]));
 if(input.sources.reduce((sum,source)=>sum+source.text.length,0)>4_000_000)throw Error("screenplay_source_text_limit");
 if(sources.size!==input.sources.length||new Set(input.mappings.map(row=>row.utterance_id)).size!==input.mappings.length)throw Error("screenplay_source_identity_conflict");
 const lines=input.screenplay.scenes.flatMap(scene=>scene.utterances.map(line=>({scene_id:scene.scene_id,line}))),byId=new Map(lines.map(row=>[row.line.utterance_id,row]));
 if(input.mappings.some(mapping=>!byId.has(mapping.utterance_id)))throw Error("screenplay_source_line_missing");
 const mappings=new Map(input.mappings.map(mapping=>[mapping.utterance_id,mapping]));
 const locate=(mapping:{source_id:string;start:number;end:number;page?:number|undefined;paragraph?:number|undefined})=>{
  const source=sources.get(mapping.source_id);
  if(!source||mapping.end<=mapping.start||mapping.end>source.text.length)throw Error("screenplay_source_range_invalid");
  for(const boundary of [mapping.start,mapping.end])if(boundary>0&&boundary<source.text.length&&/[\uD800-\uDBFF]/u.test(source.text[boundary-1]!)&&/[\uDC00-\uDFFF]/u.test(source.text[boundary]!))throw Error("screenplay_source_character_split");
  const locations=source.extraction?.locations??(()=>{const result:{start:number;end:number;paragraph:number}[]=[];let start=0;for(const [index,text]of source.text.split("\n").entries()){result.push({start,end:start+text.length,paragraph:index+1});start+=text.length+1;}return result;})();
  if(locations.some(location=>location.end<location.start||location.end>source.text.length)||(mapping.page!==undefined||mapping.paragraph!==undefined)&&!locations.some(location=>location.start<=mapping.start&&location.end>=mapping.end&&(mapping.page===undefined||"page"in location&&location.page===mapping.page)&&(mapping.paragraph===undefined||location.paragraph===mapping.paragraph)))throw Error("screenplay_source_location_invalid");
  return{source,locator:locatorSchema.parse({resource:source.resource,basis:source.extraction?"extracted-text":"source-text",...(source.extraction?{extraction_evidence:source.extraction.evidence}:{}),start:mapping.start,end:mapping.end,...(mapping.page?{page:mapping.page}:{}),...(mapping.paragraph?{paragraph:mapping.paragraph}:{})})};
 };
 const utterances=lines.map(({scene_id,line})=>{
  const mapping=mappings.get(line.utterance_id);if(!mapping)throw Error("screenplay_source_range_invalid");
  const {source,locator}=locate(mapping);
  const original=source.text.slice(mapping.start,mapping.end),before=input.previous?.utterances.find(row=>row.utterance_id===line.utterance_id);
  if((line.locked||before?.locked)&&(line.text!==original||before&&(before.scene_id!==scene_id||before.role_id!==line.role_id||before.source.resource.digest!==source.resource.digest||before.source.start!==mapping.start||before.source.end!==mapping.end||!line.locked)))throw Error("screenplay_locked_source_changed");
  if(input.mode==="import"&&line.text!==original)throw Error("screenplay_import_text_changed");
  return{utterance_id:line.utterance_id,scene_id,role_id:line.role_id,locked:line.locked,source:locator};
 });
 if(input.previous&&input.previous.screenplay_revision>input.screenplay.revision||input.previous?.screenplay_id&&input.previous.screenplay_id!==input.screenplay.id||input.previous?.utterances.some(row=>row.locked&&!utterances.some(line=>line.utterance_id===row.utterance_id)))throw Error("screenplay_locked_source_changed");
 const anchors:z.infer<typeof screenplaySourceMapSchema>["anchors"]=[];
 for(const source of input.sources)if(source.text.length)anchors.push({kind:"episode",target_id:input.screenplay.id,source:locate({source_id:source.id,start:0,end:source.text.length}).locator});
 for(const line of utterances){anchors.push({kind:"scene",target_id:line.scene_id,source:line.source},{kind:"role",target_id:line.role_id,source:line.source});}
 for(const anchor of input.anchors??[]){
  if(anchor.kind==="episode"?anchor.target_id!==input.screenplay.id:anchor.kind==="scene"?!input.screenplay.scenes.some(scene=>scene.scene_id===anchor.target_id):!input.screenplay.roles.some(role=>role.role_id===anchor.target_id))throw Error("screenplay_source_target_missing");
  anchors.push({kind:anchor.kind,target_id:anchor.target_id,source:locate(anchor).locator});
 }
 const unmapped_targets=[...input.screenplay.scenes.map(scene=>({kind:"scene" as const,target_id:scene.scene_id})),...input.screenplay.roles.map(role=>({kind:"role" as const,target_id:role.role_id}))].filter(target=>!anchors.some(anchor=>anchor.kind===target.kind&&anchor.target_id===target.target_id));
 return screenplaySourceMapSchema.parse({schema_version:1,screenplay_id:input.screenplay.id,screenplay_revision:input.screenplay.revision,mode:input.mode,utterances,anchors,unmapped_targets,complete:unmapped_targets.length===0});
}
