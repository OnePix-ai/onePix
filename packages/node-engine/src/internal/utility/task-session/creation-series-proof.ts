import {nativeSeriesChildPolicy} from "../series/child-entry.js";
import {z} from "zod";
import {creationAdmissionSchema,creationAdmissionIdentity,creationAdmissionAuthorization,type CreationAdmissionV2} from "@onepix/agent-contracts";
import {resourceRefSchema,creationDocumentSchema,episodeInputSnapshotSchema,type ResourceRef,type SeriesExecutionPlanV1} from "@onepix/domain";
import {productionValueDigest,deriveSeriesChildRequest,sealSeriesExecutionPlan,canonicalCreationValue} from "@onepix/application";
import {productionDigest} from "../short-drama/files.js";
interface Options {originalAdmission(taskId:string):Promise<CreationAdmissionV2|undefined>;readPlan(root:CreationAdmissionV2,nodeId:string,signal:AbortSignal,reference?:ResourceRef):Promise<{reference:ResourceRef;value:SeriesExecutionPlanV1}>;readJson(reference:ResourceRef,signal:AbortSignal):Promise<unknown>;}
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
/** Independent original admissions and native prepared-plan records authorize a child, never its claimed parent pointer. */
export class NativeSeriesChildAuthority {
 private readonly options:Options;
 constructor(options:Options){this.options=options;}
 async resolve(raw:CreationAdmissionV2,signal:AbortSignal):Promise<CreationAdmissionV2>{
  const child=creationAdmissionSchema.parse(raw),proof=child.series_parent;signal.throwIfAborted();if(!proof||child.batch_parent||child.batch_budget_owner||proof.task_id===child.task_id)throw Error("series_child_original_parent");
  const original=await this.options.originalAdmission(child.task_id),parent=await this.options.originalAdmission(proof.task_id);if(!same(original??null,child)||!parent)throw Error("series_child_original_admission");const root=creationAdmissionSchema.parse(parent);
  if(root.series_parent||root.batch_parent||root.batch_budget_owner||root.document.work_kind!=="series"||root.scope!=="project"||!root.project_id||"kind"in root.request||root.request.pipeline_id!=="series-production"||root.task_id!==proof.task_id||root.operation_id!==proof.operation_id||root.identity_digest!==proof.identity_digest||root.identity_digest!==productionDigest(creationAdmissionIdentity(root))||root.input_digest!==productionDigest(root.request)||child.identity_digest!==productionDigest(creationAdmissionIdentity(child))||child.input_digest!==productionDigest(child.request))throw Error("series_child_original_parent");
  const retained=await this.options.readPlan(root,proof.node_id,signal,proof.plan),reference=resourceRefSchema.parse(retained.reference),plan=await sealSeriesExecutionPlan(retained.value),allowance=creationAdmissionAuthorization(root).parent_allowance;
  if(!same(reference,proof.plan)||reference.task_id!==root.task_id||!same(plan.root,{task_id:root.task_id,operation_id:root.operation_id,identity_digest:root.identity_digest,admission_digest:productionDigest(root),provider_snapshot_digest:root.provider_snapshot?.digest,allowance_owner_id:allowance.owner_id})||plan.project_id!==root.project_id)throw Error("series_child_original_plan");
  // The approved root request is immutable; preparation fills a separate, native-owned plan record.
  const scope=z.object({series_id:z.string(),requested_episode_ids:z.array(z.string()).min(1).max(12),max_input_bytes:z.number().int(),repair_limits:z.object({local:z.literal(2),paid_rounds:z.union([z.literal(0),z.literal(1)]),media_nodes:z.literal(3)}).strict()}).passthrough().parse(root.request.input);
  if(scope.series_id!==plan.series_id||!same(scope.requested_episode_ids,plan.requested_episode_ids)||scope.max_input_bytes!==plan.max_input_bytes||!same(scope.repair_limits,plan.repair_limits))throw Error("series_child_root_scope");
  const node=plan.nodes.find(row=>row.id===proof.node_id);if(!node)throw Error("series_child_node_missing");const request=await this.options.readJson(node.request,signal),document=creationDocumentSchema.parse(await this.options.readJson(node.document,signal)),snapshot=node.input_snapshot?episodeInputSnapshotSchema.parse(await this.options.readJson(node.input_snapshot,signal)):undefined,expected=await deriveSeriesChildRequest({plan,node_id:node.id,request,document,...(snapshot?{input_snapshot:snapshot}:{})});
  if(child.source.kind!=="series_child"||!same(child.source.execution_policy,nativeSeriesChildPolicy(root,expected.document.revision))||reference.digest!==await productionValueDigest(plan,true)||child.task_id!==expected.task_id||child.task_session_id!==expected.task_session_id||child.operation_id!==expected.operation_id||!same(child.document,expected.document)||!same(child.request,expected.request)||child.scope!==root.scope||child.project_id!==root.project_id||!same(child.provider_snapshot,root.provider_snapshot)||!same(child.resources,root.resources)||!same(child.models,root.models)||!same(child.budget,root.budget)||!same(child.parent_allowance,allowance)||!same(child.local_tool_policy??null,root.local_tool_policy??null)||
    child.input_revision!==expected.document.revision||child.resource_catalog_revision!==root.resource_catalog_revision||!same(child.estimated_cost,root.estimated_cost))throw Error("series_child_derived_admission");
  signal.throwIfAborted();return root;
 }
}
