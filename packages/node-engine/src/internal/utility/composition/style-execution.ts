import {z} from "zod";
import {createHash} from "node:crypto";
import {artifactRefSchema,artifactRecordSchema,sha256Schema,type ResourceRef,type ArtifactRef} from "@onepix/domain";
import { styleEffectSchema,type ResolvedStylePlanV1, capabilitySelectionSchema, compileStylePrompt, productionPlanSchema, resolvedStylePlanSchema } from "@onepix/application";
import { styleExecutionCapabilitiesSchema,imageGenerationRequestSchema, videoGenerationRequestSchema, workflowSubmitRequestSchema } from "@onepix/model-ports";
import {promptStyleExecutionCapabilities} from "@onepix/provider-adapters";
import type { FullPipelineCompositionPort } from "@onepix/pipelines";
import { standardProviderSnapshotTraceSchema } from "@onepix/pipelines";
import { compositionDigest, verifiedCompositionBytes } from "../media/creation-composition-authority.js";
import type { DesktopPipelineRunCompositionPortOptions } from "./full-pipeline-port.js";

const styleExecutionSchema=z.object({schema_version:z.literal(1),kind:z.literal("style-execution"),plan_digest:sha256Schema,task_id:z.string(),shot_id:z.string(),request_digest:sha256Schema,request:z.json(),request_kind:z.enum(["image","video","workflow"]),capabilities:styleExecutionCapabilitiesSchema,provider_snapshot:standardProviderSnapshotTraceSchema,artifact:artifactRefSchema,record:artifactRecordSchema,effects:z.array(styleEffectSchema).max(24),visual_assessment:z.literal("not-assessed")}).strict();
const submittedEffects=(shot:ResolvedStylePlanV1["shots"][number])=>shot.effects.map(effect=>({...effect,execution:effect.execution==="pending"&&effect.mechanism==="prompt-guidance"?"applied" as const:effect.execution}));
export async function readPipelineStyleExecution(options:DesktopPipelineRunCompositionPortOptions,ref:ResourceRef,plan:ResolvedStylePlanV1,shotId:string,artifact:ArtifactRef,signal:AbortSignal){
 if(ref.task_id!==plan.task_id)throw Error("Style generation receipt belongs to another task");
 const resolved=await options.resources.resolve(ref,signal);
 if(resolved.mediaType!=="application/json"||resolved.bytes.length>1048576||createHash("sha256").update(resolved.bytes).digest("hex")!==ref.digest)throw Error("Style generation receipt bytes differ");
 const receipt=styleExecutionSchema.parse(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(resolved.bytes))),shot=plan.shots.find(value=>value.shot_id===shotId);
 if(!shot||!shot.guidance||receipt.task_id!==plan.task_id||receipt.shot_id!==shotId||receipt.plan_digest!==plan.digest||compositionDigest(receipt.artifact)!==compositionDigest(artifact)||receipt.request_digest!==compositionDigest(receipt.request)||compositionDigest(receipt.effects)!==compositionDigest(submittedEffects(shot))||plan.provider_snapshot&&compositionDigest(plan.provider_snapshot)!==compositionDigest(receipt.provider_snapshot))throw Error("Style generation receipt differs from the original plan or selected media");
 const request=receipt.request_kind==="image"?imageGenerationRequestSchema.parse(receipt.request):receipt.request_kind==="video"?videoGenerationRequestSchema.parse(receipt.request):workflowSubmitRequestSchema.parse(receipt.request);
 const prompt="prompt" in request?request.prompt:request.parameters.prompt;
 if((artifact.kind!=="image"&&artifact.kind!=="video")||compositionDigest(receipt.capabilities)!==compositionDigest(promptStyleExecutionCapabilities(request.selection!,artifact.kind)))throw Error("Style generation receipt capability mapping differs");
 if(request.task_id!==plan.task_id||typeof prompt!=="string"||!prompt.includes(`\n\n[onePix style ${plan.digest}]\n`)||!prompt.endsWith(shot.guidance))throw Error("Style generation receipt dropped the original request guidance");
 await verifiedCompositionBytes(options.artifacts,artifact,receipt.record,signal);return receipt;
}
type Input = Parameters<NonNullable<FullPipelineCompositionPort["recordStyleExecution"]>>[0];
/** Called only after the actual media port returned a verified publication. UNKNOWN never reaches here. */
export async function recordPipelineStyleExecution(options: DesktopPipelineRunCompositionPortOptions, input: Input, signal: AbortSignal) {
  signal.throwIfAborted();
  const checkpoint = await options.checkpoints.load(input.task_id), run = await options.tasks.loadRun(input.task_id);
  if (!checkpoint?.original_request || !run || run.task_id !== input.task_id || checkpoint.task_id !== input.task_id || run.status !== "running" || checkpoint.next_stage !== "produce_assets" || checkpoint.request_sha256 !== compositionDigest(checkpoint.original_request)) throw Error("style_execution_original_checkpoint_required");
  const plan = resolvedStylePlanSchema.parse(checkpoint.context.resolved_style_plan), { digest, ...body } = plan;
  if (digest !== compositionDigest(body) || digest !== input.plan_digest || plan.request_digest !== checkpoint.request_sha256 || plan.task_id !== input.task_id) throw Error("style_execution_original_plan_mismatch");
  const provider_snapshot = standardProviderSnapshotTraceSchema.parse(checkpoint.context.provider_snapshot);
  if (plan.provider_snapshot && compositionDigest(plan.provider_snapshot) !== compositionDigest(provider_snapshot)) throw Error("style_execution_original_snapshot_mismatch");
  const index = plan.shots.findIndex(shot => shot.shot_id === input.shot_id), shot = plan.shots[index];
  if (!shot || !shot.guidance) throw Error("style_execution_original_shot_missing");
  const request = input.request_kind === "image" ? imageGenerationRequestSchema.parse(input.request) : input.request_kind === "video" ? videoGenerationRequestSchema.parse(input.request) : workflowSubmitRequestSchema.parse(input.request);
  if (input.request_kind !== "workflow" && input.artifact.kind !== input.request_kind) throw Error("style_execution_original_media_kind_mismatch");
  const prompt = "prompt" in request ? request.prompt : request.parameters.prompt;
  const production = productionPlanSchema.safeParse(checkpoint.context.production_plan);
  const storyboard = checkpoint.context.storyboard as { frames?: { image_prompt?: string | null }[] } | undefined;
  const assetScenes=checkpoint.context.scenes as {narrations?:string[]}[]|undefined;
  const fallback=checkpoint.original_request.pipeline_id==="asset-based"?assetScenes?.[index]?.narrations?.join(" "):undefined;
  const base = (production.success ? production.data.effective.shots.find(value => value.id === input.shot_id)?.visual_prompt ?? storyboard?.frames?.[index]?.image_prompt : storyboard?.frames?.[index]?.image_prompt)??fallback;
  if (typeof base !== "string" || request.task_id !== input.task_id || prompt !== compileStylePrompt(base, plan, input.shot_id) || input.artifact.task_id !== input.task_id) throw Error("style_execution_actual_request_mismatch");
  const inputValue = checkpoint.context.input as { authoring?: { shots?: { selection?: unknown;animation?:{selection?:unknown} }[] }; visual?: unknown;animation?:{selection?:unknown} };
  const selected = (checkpoint.original_request.pipeline_id==="asset-based"?inputValue.authoring?.shots?.[index]?.animation?.selection??inputValue.animation?.selection:inputValue.authoring?.shots?.[index]?.selection??inputValue.visual);
  const expected = capabilitySelectionSchema.safeParse(selected && typeof selected === "object" ? Object.fromEntries(Object.entries(selected).filter(([key]) => ["model_id", "profile_id", "provider_id", "workflow_id"].includes(key))) : selected);
  if (!expected.success || compositionDigest(expected.data) !== compositionDigest(request.selection)) throw Error("style_execution_original_model_mismatch");
  const records = await options.artifacts.list(input.task_id), matches = records.filter(record => record.task_id === input.task_id && record.kind === input.artifact.kind && record.sha256 === input.artifact.digest&&record.path===input.publication.path&&record.size===input.publication.size);
  if (matches.length !== 1) throw Error("style_execution_original_publication_missing");
  await verifiedCompositionBytes(options.artifacts, input.artifact, matches[0]!, signal);
  const effects = submittedEffects(shot);
  if(input.artifact.kind!=="image"&&input.artifact.kind!=="video")throw Error("style_execution_original_media_kind_mismatch");
  const capabilities=promptStyleExecutionCapabilities(request.selection!,input.artifact.kind);
  if (compositionDigest(await options.checkpoints.load(input.task_id)) !== compositionDigest(checkpoint)) throw Error("style_execution_original_owner_changed");
  return options.resources.putJson(input.task_id, { schema_version: 1, kind: "style-execution", plan_digest: digest, task_id: input.task_id, shot_id: input.shot_id,
    request_digest: compositionDigest(request), request, request_kind: input.request_kind, capabilities,provider_snapshot,
    artifact: input.artifact, record: matches[0]!, effects, visual_assessment: "not-assessed" }, signal);
}
