import {compositionPlanningLimits} from "./composition-capacity.js";
import { z } from "zod";
import { creationSourceAdoptionOriginSchema } from "./source-adoption.js";
import {creationFileReferenceOriginSchema} from "./file-reference.js";
import { artifactRecordSchema, artifactRefSchema, videoCreationDocumentSchema, creationArtifactRevisionRefSchema, historyJsonValueSchema, outputSpecSchema, pipelineCheckpointSchema, relativeArtifactPathSchema, resourceRevisionRefSchema, resourceScopeSchema, sha256Schema, taskIdSchema, taskSessionIdSchema, type CreationArtifactRevisionRef, type VideoCreationDocumentV2 } from "@onepix/domain";

const id = z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/u);
const revision = z.number().int().safe().nonnegative();
export const compositionStylePinSchema = z.object({ target_shot_id: id.optional(), ref: resourceRevisionRefSchema.refine(ref => ref.kind === "style"), selection: z.discriminatedUnion("kind", [z.object({ kind: z.literal("authored") }).strict(), z.object({ kind: z.literal("default"), purpose: z.string().regex(/^[a-z][a-z0-9._-]{0,127}$/u) }).strict()]) }).strict();
export const compositionVariantSchema = z.object({ id, revision, purpose: z.enum(["preview", "export"]), kind: z.literal("authored"), policy_version: z.literal("composition-v1"), title_policy: z.literal("first_visual_shot"), preview_prefix_frames: revision.min(1).optional() }).strict().refine(value =>
  value.id === "ready_prefix" ? value.purpose === "preview" && value.preview_prefix_frames !== undefined : value.preview_prefix_frames === undefined,
  "An adopted prefix may only be delivered as a preview");
export const compositionAssetAdoptionOriginSchema=z.object({id:z.string().min(1).max(128),entry_id:z.string().min(1).max(128),receipt_digest:sha256Schema}).strict();
const recoveredMedia = z.object({operation_id:id,call_id:id,receipt_digest:sha256Schema}).strict();
const researchImport = z.object({ id: z.string().regex(/^import_[a-f0-9]{26}$/u), task_id: taskIdSchema, receipt_digest: sha256Schema }).strict();
export const compositionRequestSchema = z.object({
  schema_version: z.literal(1), id, parent_operation_id: id, expected_parent_digest: sha256Schema, task_session_id: taskSessionIdSchema,
  work: z.discriminatedUnion("kind", [z.object({ kind: z.literal("existing"), revision }).strict(), z.object({ kind: z.literal("generated_candidate"), document: videoCreationDocumentSchema, checkpoint_digest: sha256Schema }).strict()]),
  variant: compositionVariantSchema, styles: z.array(compositionStylePinSchema).max(65),
  origins: z.array(z.union([z.object({artifact:creationArtifactRevisionRefSchema,recovered_media:recoveredMedia}).strict(), z.object({ artifact: creationArtifactRevisionRefSchema, producer_operation_id: id, checkpoint_digest: sha256Schema }).strict(), z.object({ artifact: creationArtifactRevisionRefSchema, research_import: researchImport }).strict(), z.object({ artifact: creationArtifactRevisionRefSchema, workspace_adoption: creationSourceAdoptionOriginSchema }).strict(), z.object({artifact:creationArtifactRevisionRefSchema,file_reference:creationFileReferenceOriginSchema}).strict(), z.object({artifact:creationArtifactRevisionRefSchema,asset_adoption:compositionAssetAdoptionOriginSchema}).strict()])).max(compositionPlanningLimits.maxSources),
}).strict();
const intended = z.object({ schema_version: z.literal(1), id: artifactRefSchema.shape.id, task_id: taskIdSchema, kind: z.enum(["image", "video", "audio"]), path: relativeArtifactPathSchema }).strict();
export const compositionSourcePinSchema = z.object({
  original: creationArtifactRevisionRefSchema.extend({ digest: sha256Schema }).strict(), source: artifactRefSchema, record: artifactRecordSchema,
  recovered_media: recoveredMedia.optional(), producer_operation_id: id.optional(), research_import: researchImport.optional(), workspace_adoption: creationSourceAdoptionOriginSchema.optional(), file_reference:creationFileReferenceOriginSchema.optional(),asset_adoption:compositionAssetAdoptionOriginSchema.optional(), intended: intended.extend({ digest: sha256Schema }).strict(),
}).strict().superRefine((pin, ctx) => {
  if ([pin.recovered_media, pin.producer_operation_id, pin.research_import, pin.workspace_adoption,pin.file_reference, pin.asset_adoption].filter(Boolean).length !== 1) ctx.addIssue({ code: "custom", message: "composition_source_authority_required" });
  if (pin.source.digest !== pin.original.digest || pin.record.sha256 !== pin.source.digest || pin.record.task_id !== pin.source.task_id || pin.record.kind !== pin.source.kind || pin.intended.digest !== pin.source.digest || pin.intended.kind !== pin.source.kind) ctx.addIssue({ code: "custom", message: "composition_source_identity_mismatch" });
});
export const compositionAdmissionSchema = z.object({
  schema_version: z.literal(1), id, request: compositionRequestSchema, task_id: taskIdSchema, task_session_id: taskSessionIdSchema, scope: resourceScopeSchema,
  parent: z.object({ operation_id: id, admission_digest: sha256Schema, identity_digest: sha256Schema, input_digest: sha256Schema, document_revision: revision, run_created_at: z.iso.datetime(), pipeline_id: z.string().min(1).max(64), pipeline_version: z.string().min(1).max(32) }).strict(),
  document: videoCreationDocumentSchema, document_digest: sha256Schema, output: outputSpecSchema, variant: compositionVariantSchema, styles: z.array(compositionStylePinSchema).max(65),
  provenance: z.array(z.object({ operation_id: id, admission_digest: sha256Schema, checkpoint_digest: sha256Schema, checkpoint: pipelineCheckpointSchema }).strict()).max(compositionPlanningLimits.maxSources),
  sources: z.array(compositionSourcePinSchema).max(compositionPlanningLimits.maxSources), output_artifact: intended.refine(value => value.kind === "video"),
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

function coversVisualTimeline(clips: VideoCreationDocumentV2["timeline"]["clips"], end: number): boolean {
  let boundary = 0;
  for (const clip of clips) {
    if (clip.start_frame !== boundary) return false;
    boundary += clip.duration_frames;
  }
  return clips.length > 0 && boundary === end;
}

/** A preview-only derivative of immutable authored work. Source trims and complete
 * shots retain their exact clocks, and the excluded tail is never selected. */
export function compositionDocumentForVariant(document: VideoCreationDocumentV2, rawVariant: CompositionRequest["variant"]): VideoCreationDocumentV2 {
  const { preview_prefix_frames: end, purpose } = compositionVariantSchema.parse(rawVariant);
  if (end === undefined) {
    if (purpose === "export") {
      const clips = document.timeline.clips;
      const shotIds = new Set(clips.map(clip => clip.shot_id));
      if (document.shots.some(shot => !shotIds.has(shot.id)) || !coversVisualTimeline(clips, document.brief.output.duration_frames)) {
        throw Error("composition_final_incomplete_coverage_denied");
      }
    }
    return document;
  }
  const clips = document.timeline.clips.filter(clip => clip.start_frame < end);
  const clipIds = new Set(clips.map(clip => clip.id));
  const shotIds = new Set(clips.map(clip => clip.shot_id));
  const shots = document.shots.slice(0, shotIds.size);
  const authoredDuration = shots.reduce((duration, shot) => duration + shot.duration_frames, 0);
  if (end > document.brief.output.duration_frames || authoredDuration !== end || shots.some(shot => !shotIds.has(shot.id)) ||
      !coversVisualTimeline(clips, end)) {
    throw Error("composition_ready_prefix_boundary_mismatch");
  }
  const audio_tracks = document.audio_tracks.map(track => {
    const audioClips = track.clips.filter(clip => clip.start_frame < end).map(clip => {
      if (clip.start_frame + clip.duration_frames <= end) return clip;
      const duration_frames = end - clip.start_frame;
      // A crossing envelope or sample-exact dialogue cannot be shortened by
      // moving its authored ramp or changing its original voiced sample count.
      if (clip.sample_timing || clip.gain_envelope || (clip.fade_in_frames ?? 0) > duration_frames ||
          (clip.fade_out_frames ?? 0) > clip.duration_frames - duration_frames) throw Error("composition_ready_prefix_audio_boundary");
      const { fade_out_frames: _removedFade, ...rest } = clip;
      return { ...rest, duration_frames };
    });
    const { ducking, ...base } = track;
    const ranges = ducking?.ranges.filter(range => range.start_frame < end);
    if (ranges?.some(range => range.start_frame + range.duration_frames > end)) throw Error("composition_ready_prefix_audio_boundary");
    return { ...base, clips: audioClips, ...(ducking && ranges?.length ? { ducking: { ...ducking, ranges } } : {}) };
  });
  const continuity = document.continuity;
  const requirements = continuity?.requirements?.flatMap(requirement => {
    const shot_ids = requirement.shot_ids.filter(id => shotIds.has(id));
    return shot_ids.length ? [{...requirement, shot_ids}] : [];
  });
  const preview = videoCreationDocumentSchema.parse({ ...document, shots, audio_tracks,
    brief: { ...document.brief, output: { ...document.brief.output, duration_frames: end, duration_tolerance_frames: 0 } },
    timeline: { clips, ...(document.timeline.transitions ? { transitions: document.timeline.transitions.filter(transition => clipIds.has(transition.left_clip_id) && clipIds.has(transition.right_clip_id)) } : {}) },
    resource_bindings: document.resource_bindings.filter(binding => !binding.target_shot_id || shotIds.has(binding.target_shot_id)),
    ...(continuity && requirements ? { continuity: { ...continuity, requirements } } : {}),
    ...(document.style_selection?.shots ? { style_selection: { ...document.style_selection, shots: document.style_selection.shots.filter(style => shotIds.has(style.shot_id)) } } : {}),
  });
  if (selectedCompositionArtifacts(preview).some(artifact => "placeholder" in artifact && artifact.placeholder)) throw Error("composition_ready_prefix_placeholder");
  return preview;
}
