import {canonicalCreationValue,deriveLocalCompositionRepair,compositionExecutionBindingSchema,type LocalCompositionRepairV1,type CompositionExecutionBinding,type CompositionExecutionJournal,type PipelineRunCompositionRecord} from "@onepix/application";
import {compositionSceneSchema,compositionSourceEvidenceSchema,planComposition} from "@onepix/media";
import {compositionDigest as digest} from "../media/creation-composition-authority.js";
import type {AuthorizedCompositionExecution} from "../media/composition-execution-service.js";
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
export function assertLocalRepairParent(record:LocalCompositionRepairV1,owner:PipelineRunCompositionRecord,parent:CompositionExecutionJournal){
 const attempt=parent.attempts.composition;if(!attempt||record.parent_journal_digest!==digest(parent)||!same(record,deriveLocalCompositionRepair({owner,binding:parent.binding,attempt},digest)))throw Error("local_repair_original_evidence_changed");
}
export function assertLocalRepairOriginalBinding(owner:PipelineRunCompositionRecord,binding:CompositionExecutionBinding,authorized:AuthorizedCompositionExecution){
 const job=planComposition({document:authorized.document,sources:authorized.sources,scenes:authorized.scenes,output:authorized.output}),inputs=[...job.sources.map(source=>source.artifact),...job.scenes.flatMap(scene=>scene.layers.flatMap(layer=>layer.kind==="image"?[layer.artifact]:layer.kind==="raster"?[layer.artifact,...(layer.text?[layer.text.measurement_ref]:[])]:[]))],unique=[...new Map(inputs.map(ref=>[canonicalCreationValue(ref),ref])).values()];
 const expected={...binding,owner_digest:digest(owner),task_id:authorized.task_id,scope:authorized.scope,document:job.document,document_digest:authorized.document_digest,work_ref:authorized.work_ref,variant:authorized.variant,sources:job.sources,source_receipts:authorized.source_receipts,scenes:job.scenes,scene_receipts:authorized.scene_receipts,styles:authorized.styles,inputs:unique,output:job.output,thumbnail:authorized.thumbnail,budget:authorized.budget,job_digest:digest(job),output_path:`media/${job.output.id}.mp4`,thumbnail_path:`media/${authorized.thumbnail.output.id}.png`};
 if(!same(expected,binding))throw Error("local_repair_original_binding_changed");return job;
}
export function localRepairAuthorized(record:LocalCompositionRepairV1,original:AuthorizedCompositionExecution):AuthorizedCompositionExecution{
 return {...original,owner:{kind:"pipeline-run",id:record.id,digest:digest(record)},output:record.output,thumbnail:record.thumbnail,budget:record.budget};
}
/** Allowed differences are entirely derived: execution owner, finite allowance and new output identities. */
export function assertLocalRepairBinding(record:LocalCompositionRepairV1,parent:CompositionExecutionBinding,raw:CompositionExecutionBinding,originalPolicy?:Parameters<typeof planComposition>[1]){
 const binding=compositionExecutionBindingSchema.parse(raw),job=planComposition({document:parent.document,sources:parent.sources.map(value=>{const source=value as Record<string,unknown>;return {original:source.original,artifact:source.artifact,evidence:compositionSourceEvidenceSchema.parse(source.evidence)};}) as never,scenes:parent.scenes.map(value=>compositionSceneSchema.parse(value)),output:record.output},originalPolicy);
 const expected={...parent,intent:record.child_intent,owner_digest:digest(record),output:record.output,thumbnail:record.thumbnail,budget:record.budget,output_path:`media/${record.output.id}.mp4`,thumbnail_path:`media/${record.thumbnail.output.id}.png`,job_ref:binding.job_ref,job_digest:digest(job)};
 if(!same(expected,binding))throw Error("local_repair_child_binding_changed");return binding;
}
export function localRepairLink(record:LocalCompositionRepairV1,binding:CompositionExecutionBinding){return {schema_version:1 as const,repair_id:record.id,repair_digest:digest(record),execution_id:record.child_intent.execution_id,binding_digest:digest(binding)};}
