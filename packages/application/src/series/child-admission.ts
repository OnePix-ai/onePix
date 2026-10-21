import {z} from "zod";
import {creationDocumentSchema,episodeInputSnapshotSchema,seriesExecutionPlanSchema,productionIdSchema,sha256Schema,type SeriesExecutionPlanV1} from "@onepix/domain";
import {assetPreparationPipelineInputSchema,shortDramaPipelineInputSchema} from "../creation/production-input.js";
import {productionValueDigest} from "../creation/production-references.js";
import {canonicalCreationValue} from "../creation/canonical-value.js";
export async function seriesChildIdentity(rootIdentity:string,nodeId:string){sha256Schema.parse(rootIdentity);productionIdSchema.parse(nodeId);const key=await productionValueDigest(["series-child-v1",rootIdentity,nodeId]);return{task_id:`task_${key.slice(0,26)}`,task_session_id:`task_session_${key.slice(0,26)}`,operation_id:`series_child_${key.slice(0,40)}`,work_id:`series_work_${key.slice(0,40)}`};}
export async function sealSeriesExecutionPlan(raw:unknown):Promise<SeriesExecutionPlanV1>{const value=z.object({...seriesExecutionPlanSchema.shape,digest:sha256Schema.optional()}).strict().parse(raw),{digest:prior,...body}=value,digest=await productionValueDigest(body);if(prior&&prior!==digest)throw Error("series_plan_digest");return seriesExecutionPlanSchema.parse({...body,digest});}
const schema=z.object({plan:seriesExecutionPlanSchema,node_id:productionIdSchema,request:z.unknown(),document:creationDocumentSchema,input_snapshot:episodeInputSnapshotSchema.optional()}).strict();
export type SeriesChildDerivationInputV1=z.input<typeof schema>;
/** A derivation is not a grant: native callers independently load the retained plan and original parent. */
export async function deriveSeriesChildRequest(raw:SeriesChildDerivationInputV1){
 const input=schema.parse(raw),plan=await sealSeriesExecutionPlan(input.plan),node=plan.nodes.find(row=>row.id===input.node_id);if(!node)throw Error("series_child_node_missing");
 const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b),identity=await seriesChildIdentity(plan.root.identity_digest,node.id),request=z.object({schema_version:z.literal(1),pipeline_id:z.enum(["asset-preparation","short-drama"]),pipeline_version:z.literal("1.0.0"),input:z.unknown()}).strict().parse(input.request);
 if(request.pipeline_id!==node.pipeline_id||node.request.digest!==await productionValueDigest(request,true)||node.document.digest!==await productionValueDigest(input.document,true)||input.document.id!==identity.work_id)throw Error("series_child_original_bytes");
 const parsed=request.pipeline_id==="asset-preparation"?assetPreparationPipelineInputSchema.parse(request.input):shortDramaPipelineInputSchema.parse(request.input);if(parsed.work.id!==input.document.id||parsed.work.revision!==input.document.revision||parsed.work.digest!==await productionValueDigest(input.document))throw Error("series_child_work_binding");
 if(request.pipeline_id==="asset-preparation"){if(input.document.work_kind!=="asset_preparation"||!same(input.document.preparation,(parsed as z.infer<typeof assetPreparationPipelineInputSchema>).plan))throw Error("series_child_work_binding");}
 else{
  const snapshot=input.input_snapshot,drama=shortDramaPipelineInputSchema.parse(parsed);if(input.document.work_kind!=="video"||!node.input_snapshot||!snapshot||node.input_snapshot.digest!==await productionValueDigest(snapshot,true)||snapshot.series_id!==plan.series_id||snapshot.episode_id!==node.episode_id||snapshot.provider_snapshot_digest!==plan.root.provider_snapshot_digest||drama.screenplay.kind!=="retained"||!same(drama.screenplay.reference,snapshot.screenplay_reference)||!same(drama.characters.filter(row=>row.voice).map(row=>({role_id:row.role_id,voice:row.voice})),snapshot.voices))throw Error("series_child_episode_input");
  const {digest,...value}=snapshot;if(digest!==await productionValueDigest(value))throw Error("series_child_episode_input");
 }
 return{schema_version:1 as const,...identity,node_id:node.id,...(node.episode_id?{episode_id:node.episode_id}:{}),request:{...request,input:parsed},document:input.document,provider_snapshot_digest:plan.root.provider_snapshot_digest,allowance_owner_id:plan.root.allowance_owner_id,plan_digest:plan.digest};
}
export type SeriesChildRequestV1=Awaited<ReturnType<typeof deriveSeriesChildRequest>>;
export interface SeriesChildProofInputV1 {readonly expected:SeriesChildDerivationInputV1;readonly actual:SeriesChildRequestV1;}
export async function verifySeriesChildProof(input:SeriesChildProofInputV1):Promise<void>{const expected=await deriveSeriesChildRequest(input.expected);if(canonicalCreationValue(expected)!==canonicalCreationValue(input.actual))throw Error("series_child_proof_mismatch");}
