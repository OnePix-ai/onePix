import { z } from "zod";
import { creationSourceAdoptionOriginSchema } from "./source-adoption.js";
import {creationFileReferenceOriginSchema} from "./file-reference.js";
import { artifactRecordSchema, artifactRefSchema, videoCreationDocumentSchema, creationArtifactRevisionRefSchema, historyJsonValueSchema, outputSpecSchema, pipelineCheckpointSchema, relativeArtifactPathSchema, resourceRevisionRefSchema, resourceScopeSchema, sha256Schema, taskIdSchema, taskSessionIdSchema, type CreationArtifactRevisionRef, type VideoCreationDocumentV2 } from "@onepix/domain";

const id = z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/u);
const revision = z.number().int().safe().nonnegative();
export const compositionStylePinSchema = z.object({ target_shot_id: id.optional(), ref: resourceRevisionRefSchema.refine(ref => ref.kind === "style"), selection: z.discriminatedUnion("kind", [z.object({ kind: z.literal("authored") }).strict(), z.object({ kind: z.literal("default"), purpose: z.string().regex(/^[a-z][a-z0-9._-]{0,127}$/u) }).strict()]) }).strict();
export const compositionVariantSchema = z.object({ id, revision, purpose: z.enum(["preview", "export"]), kind: z.literal("authored"), policy_version: z.literal("composition-v1"), title_policy: z.literal("first_visual_shot") }).strict();
export const compositionAssetAdoptionOriginSchema=z.object({id:z.string().min(1).max(128),entry_id:z.string().min(1).max(128),receipt_digest:sha256Schema}).strict();
const researchImport = z.object({ id: z.string().regex(/^import_[a-f0-9]{26}$/u), task_id: taskIdSchema, receipt_digest: sha256Schema }).strict();
export const compositionRequestSchema = z.object({
  schema_version: z.literal(1), id, parent_operation_id: id, expected_parent_digest: sha256Schema, task_session_id: taskSessionIdSchema,
  work: z.discriminatedUnion("kind", [z.object({ kind: z.literal("existing"), revision }).strict(), z.object({ kind: z.literal("generated_candidate"), document: videoCreationDocumentSchema, checkpoint_digest: sha256Schema }).strict()]),
  variant: compositionVariantSchema, styles: z.array(compositionStylePinSchema).max(65),
  origins: z.array(z.union([z.object({ artifact: creationArtifactRevisionRefSchema, producer_operation_id: id, checkpoint_digest: sha256Schema }).strict(), z.object({ artifact: creationArtifactRevisionRefSchema, research_import: researchImport }).strict(), z.object({ artifact: creationArtifactRevisionRefSchema, workspace_adoption: creationSourceAdoptionOriginSchema }).strict(), z.object({artifact:creationArtifactRevisionRefSchema,file_reference:creationFileReferenceOriginSchema}).strict(), z.object({artifact:creationArtifactRevisionRefSchema,asset_adoption:compositionAssetAdoptionOriginSchema}).strict()])).max(48),
}).strict();
const intended = z.object({ schema_version: z.literal(1), id: artifactRefSchema.shape.id, task_id: taskIdSchema, kind: z.enum(["image", "video", "audio"]), path: relativeArtifactPathSchema }).strict();
export const compositionSourcePinSchema = z.object({
  original: creationArtifactRevisionRefSchema.extend({ digest: sha256Schema }).strict(), source: artifactRefSchema, record: artifactRecordSchema,
  producer_operation_id: id.optional(), research_import: researchImport.optional(), workspace_adoption: creationSourceAdoptionOriginSchema.optional(), file_reference:creationFileReferenceOriginSchema.optional(),asset_adoption:compositionAssetAdoptionOriginSchema.optional(), intended: intended.extend({ digest: sha256Schema }).strict(),
}).strict().superRefine((pin, ctx) => {
  if ([pin.producer_operation_id, pin.research_import, pin.workspace_adoption,pin.file_reference, pin.asset_adoption].filter(Boolean).length !== 1) ctx.addIssue({ code: "custom", message: "composition_source_authority_required" });
  if (pin.source.digest !== pin.original.digest || pin.record.sha256 !== pin.source.digest || pin.record.task_id !== pin.source.task_id || pin.record.kind !== pin.source.kind || pin.intended.digest !== pin.source.digest || pin.intended.kind !== pin.source.kind) ctx.addIssue({ code: "custom", message: "composition_source_identity_mismatch" });
});
export const compositionAdmissionSchema = z.object({
  schema_version: z.literal(1), id, request: compositionRequestSchema, task_id: taskIdSchema, task_session_id: taskSessionIdSchema, scope: resourceScopeSchema,
  parent: z.object({ operation_id: id, admission_digest: sha256Schema, identity_digest: sha256Schema, input_digest: sha256Schema, document_revision: revision, run_created_at: z.iso.datetime(), pipeline_id: z.string().min(1).max(64), pipeline_version: z.string().min(1).max(32) }).strict(),
  document: videoCreationDocumentSchema, document_digest: sha256Schema, output: outputSpecSchema, variant: compositionVariantSchema, styles: z.array(compositionStylePinSchema).max(65),
  provenance: z.array(z.object({ operation_id: id, admission_digest: sha256Schema, checkpoint_digest: sha256Schema, checkpoint: pipelineCheckpointSchema }).strict()).max(48),
  sources: z.array(compositionSourcePinSchema).max(48), output_artifact: intended.refine(value => value.kind === "video"),
}).strict().superRefine((value, ctx) => {
  if (value.id !== value.request.id || value.task_session_id !== value.request.task_session_id || value.parent.operation_id !== value.request.parent_operation_id || value.parent.admission_digest !== value.request.expected_parent_digest) ctx.addIssue({ code: "custom", message: "composition_admission_identity_mismatch" });
  if (value.output_artifact.task_id !== value.task_id || value.sources.some(pin => pin.intended.task_id !== value.task_id)) ctx.addIssue({ code: "custom", message: "composition_target_task_mismatch" });
  if (new Set(value.sources.map(pin => JSON.stringify([pin.original.id, pin.original.revision]))).size !== value.sources.length || new Set(value.sources.map(pin => pin.intended.id)).size !== value.sources.length || new Set(value.sources.map(pin => pin.intended.path)).size !== value.sources.length) ctx.addIssue({ code: "custom", message: "composition_duplicate_source" });
});
export const compositionPublicationSchema = z.object({ schema_version: z.literal(1), admission_id: id, admission_digest: sha256Schema, source: creationArtifactRevisionRefSchema, artifact: artifactRefSchema, record: artifactRecordSchema }).strict();
/** Media-specific parsing belongs to the injected deterministic kernel port, avoiding an application/media dependency cycle. */
export const compositionProbeReceiptSchema = z.object({ schema_version: z.literal(1), admission_id: id, admission_digest: sha256Schema, source: creationArtifactRevisionRefSchema, publication_digest: sha256Schema, evidence: historyJsonValueSchema, evidence_digest: sha256Schema }).strict();
export type CompositionRequest = z.infer<typeof compositionRequestSchema>;
export type CreationCompositionAdmission = z.infer<typeof compositionAdmissionSchema>;
export type CreationCompositionSourcePin = z.infer<typeof compositionSourcePinSchema>;
export type CompositionPublication = z.infer<typeof compositionPublicationSchema>;
export type CompositionProbeReceipt = z.infer<typeof compositionProbeReceiptSchema>;
export type CompositionProbeValue = CompositionProbeReceipt["evidence"];
export interface CreationCompositionStore {
  get(id: string): Promise<CreationCompositionAdmission | undefined>;
  admit(value: CreationCompositionAdmission): Promise<CreationCompositionAdmission>;
  getPublication(id: string, source: CreationArtifactRevisionRef): Promise<CompositionPublication | undefined>;
  savePublication(value: CompositionPublication): Promise<CompositionPublication>;
  getProbe(id: string, source: CreationArtifactRevisionRef): Promise<CompositionProbeReceipt | undefined>;
  saveProbe(value: CompositionProbeReceipt): Promise<CompositionProbeReceipt>;
}
export interface CreationCompositionAuthority {
  prepare(request: CompositionRequest, signal: AbortSignal): Promise<CreationCompositionAdmission>;
  verify(admission: CreationCompositionAdmission, signal: AbortSignal): Promise<void>;
}
export interface CreationCompositionSourcePort<E> {
  materialize(admission: CreationCompositionAdmission, pin: CreationCompositionSourcePin, signal: AbortSignal): Promise<CompositionPublication>;
  restore(admission: CreationCompositionAdmission, publication: CompositionPublication, signal: AbortSignal): Promise<void>;
  probe(admission: CreationCompositionAdmission, publication: CompositionPublication, signal: AbortSignal): Promise<E>;
  parseEvidence(value: unknown): E;
}
export function selectedCompositionArtifacts(document: VideoCreationDocumentV2) {
  const selected = [...document.timeline.clips.map(clip => clip.artifact), ...document.audio_tracks.flatMap(track => track.clips.map(clip => clip.artifact))];
  const seen = new Set<string>();
  return selected.filter(ref => { const key = JSON.stringify([ref.id, ref.revision]); if (seen.has(key)) return false; seen.add(key); return true; }).map(ref => {
    const artifact = document.artifacts.find(artifact => artifact.id === ref.id && artifact.revision === ref.revision);
    if (!artifact || artifact.kind === "text") throw Error("composition_selected_source_missing");
    return artifact;
  });
}
