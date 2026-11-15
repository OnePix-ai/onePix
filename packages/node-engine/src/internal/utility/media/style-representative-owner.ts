import { createHash } from "node:crypto";
import { z } from "zod";
import { canonicalCreationValue, readStyleDependencies, requireOwnerScope, snapshotResourceOwnerInput, unwrapResource, type ArtifactStore, type ResourceMutationContext, type ResourceOwnerRepository } from "@onepix/application";
import { authoredSceneText, findStyleComponent, isShortDramaCaptionStyle, shotOverlaysSchema, stylePreviewCaseSchema,type StylePreviewCase,artifactRefSchema, videoCreationDocumentSchema, isoDateTimeSchema, resourceOperationIdSchema, resourceRevisionRefSchema, resourceScopeSchema, type ArtifactRecord, type ResourceRef, type StyleSourceBody } from "@onepix/domain";
import { styleRenderBudgetSchema, type StylePreviewTaskAdmission } from "@onepix/library-management";
import { mediaLimits } from "@onepix/media";
import type { FileStylePreviewTaskOwner, TaskResourceStore } from "@onepix/persistence";
import { ContentAddressedBlobStore, styleSceneInputSchema } from "@onepix/resources/node";
import type { StyleSceneRenderServiceOptions } from "./style-scene-render-service.js";
import type { StylePlaneRenderServiceOptions } from "./style-render-service.js";

const contextSchema = z.object({ actor: z.enum(["user", "agent", "system"]), task_scope: resourceScopeSchema, allow_global: z.boolean(), allow_global_write: z.boolean().optional(), operation_id: resourceOperationIdSchema, timestamp: isoDateTimeSchema }).strict();
const sourcePolicy = Object.freeze({
  schema_version: 1, id: "style-representative-v2", width: 1080, height: 1920,
  fps: { numerator: 30, denominator: 1 }, duration_frames: 30,
  title: "山河 · 一素", caption: "光影之间，看见故事。",
  source: {
    digest: "c34fc8a9901724c047bcc0ca0eec67135a7c0280fb6784efc96a78d7c924d0d4", bytes: 89_278, media_type: "image/webp",
    // Packaged expectation, checked against fresh decoding by the media kernel.
    expectation: { kind: "image", width: 1280, height: 720, orientation: 1, pixel_digest: "5f2f1c6bf30316bce121cab8bd1a1f19f5ac23d6c9e41b4fda87afcc806feb0b" },
  },
  thumbnail: { frame: 0, width: 360, height: 640, fit: "contain" as const },
});
const humanSource = Object.freeze({
  digest: "000e1652c59a7e18d26b57c2c3150913e2aedc14513d3770b5565b0e1c0648f3", bytes: 71_304, media_type: "image/webp",
  expectation: { kind: "image", width: 960, height: 1200, orientation: 1, pixel_digest: "0a9b2090bf999309dfbb225281013ac243f83d554bdc1cf176bb1fb9a8611dce" },
});
const contentCases = {
  "short-drama-presentation": {
    title: "末班车来信", caption: "你也收到信了吗？", source: humanSource,
    overlays: shotOverlaysSchema.parse([
      { id: "opening", kind: "opening", series_title: "末班车来信", episode_number: 3, start_frame: 0, duration_frames: 50 },
      { id: "character_A", kind: "character", role_id: "A", name: "林雨", identity: "夜班站务员", background: "在追一封旧信", placement: "left", start_frame: 56, duration_frames: 60 },
      { id: "ending", kind: "ending", series_title: "末班车来信", episode_number: 3, start_frame: 126, duration_frames: 54 },
    ]),
  },
  "human-short": { title: "山河 · 一素", caption: "光影之间，看见故事。", source: humanSource },
  "scene-long-zh": {
    title: "桌边的一个决定",
    caption: "两个人在同一间房里交谈，窗外的光缓缓移动。镜头保持人物、服装与空间关系，较长的中文字幕用来检查断行、安全区和实际溢出。",
    source: {
      digest: "542672ea26a75fb82fad3808b471007c25114aa624a8e980199cf5a0b5469265", bytes: 108_170, media_type: "image/webp",
      expectation: { kind: "image", width: 1280, height: 720, orientation: 1, pixel_digest: "76e74ce309fba7ef2acf288da146e4fc0de83b706c34a2659f18035a16f13667" },
    },
  },
  "english-numeric": {
    title: "SCENE 03 · 24 FPS",
    caption: "Two people. One room. 2026 / 10 / 16 — A quiet decision changes the story. Check wrapping, numbers, punctuation and the original safe area.",
    source: sourcePolicy.source,
  },
};
export function stylePreviewSourcePolicy(sample?:StylePreviewCase){
 if(!sample)return structuredClone(sourcePolicy);
 const selected=stylePreviewCaseSchema.parse(sample),output=selected.aspect==="9:16"?{width:1080,height:1920}:selected.aspect==="16:9"?{width:1920,height:1080}:{width:1080,height:1080};
 const content=structuredClone(contentCases[selected.id]);
 const scale=Math.min(1,640/Math.max(output.width,output.height));
 return {...structuredClone(sourcePolicy),...content,...output,id:`style-case-1:${selected.id}:${selected.aspect}`,duration_frames:180,thumbnail:{frame:0,width:Math.max(1,Math.round(output.width*scale)),height:Math.max(1,Math.round(output.height*scale)),fit:"contain" as const}};
}
const same = (a: unknown,b: unknown) => canonicalCreationValue(a) === canonicalCreationValue(b);
const hashBytes = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const hash = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const budgetId = (context: ResourceMutationContext, ref: z.infer<typeof resourceRevisionRefSchema>) => `style_render_${hash({ scope: ref.scope, operation_id: context.operation_id })}`;

export interface StyleRepresentativeSceneOwnerOptions {
  readonly styles: Pick<ResourceOwnerRepository<StyleSourceBody>, "readRevision">;
  readonly taskOwner: Pick<FileStylePreviewTaskOwner, "ensure">;
  readonly artifacts: ArtifactStore;
  readonly resources: Pick<TaskResourceStore, "putJson" | "resolve">;
  readonly blobs: ContentAddressedBlobStore;
}

/** Owns only the fixed representative scene; current project scenes use their creation admission. */
export class StyleRepresentativeSceneOwner {
  readonly #options: StyleRepresentativeSceneOwnerOptions;
  constructor(options: StyleRepresentativeSceneOwnerOptions,readonly sample?:StylePreviewCase) { this.#options = { ...options }; }
  forCase(sample:StylePreviewCase,taskOwner:StyleRepresentativeSceneOwnerOptions["taskOwner"]){return new StyleRepresentativeSceneOwner({...this.#options,taskOwner},stylePreviewCaseSchema.parse(sample));}

  async ensure(rawContext: ResourceMutationContext, rawRef: unknown, signal: AbortSignal) {
    signal.throwIfAborted();
    const sourcePolicy=stylePreviewSourcePolicy(this.sample);
    const context = snapshotResourceOwnerInput(rawContext, contextSchema);
    const ref = snapshotResourceOwnerInput(rawRef, resourceRevisionRefSchema);
    if (ref.kind !== "style") throw new Error("Representative scenes require a style source");
    requireOwnerScope(context, ref.scope);
    const profile = unwrapResource(await this.#options.styles.readRevision(context, ref));
    if (!profile) throw new Error("The exact saved style source is unavailable");
    const components = await readStyleDependencies(context, profile, this.#options.styles);
    const overlays = "overlays" in sourcePolicy ? sourcePolicy.overlays : undefined;
    const layoutRef = profile.body.schema_version === 2 && profile.body.style_type === "preset" ? profile.body.spec.layout : ref;
    const layoutBody = profile.body.schema_version === 2 && profile.body.style_type === "preset"
      ? findStyleComponent(layoutRef, "layout", components.map(component => ({ ref: component.metadata.ref, body: component.body })), ref)
      : profile.body;
    const stockShortDrama = layoutRef.scope.kind === "global" && isShortDramaCaptionStyle(layoutRef.id);
    const hidesTitle = layoutBody.schema_version === 2 && layoutBody.style_type === "layout" && layoutBody.spec.title_visible === false;
    const admission = unwrapResource(await this.#options.taskOwner.ensure(context, {
      schema_version: 1, purpose: "representative", style: ref,...(this.sample?{sample:this.sample}:{}),
      scene_digest: hash({ policy: sourcePolicy, style: ref }),
      budget: { max_render_attempts: 4, max_duration_ms: this.sample ? 4 * mediaLimits.maxRenderTimeoutMs : 60_000 },
      media_budget: {
        policy_version: 1,
        composition: { max_attempts: 1, max_input_bytes: 256 * 1024 * 1024, max_output_bytes: 512 * 1024 * 1024, max_duration_ms: 120_000 },
        thumbnail: { max_attempts: 1, max_input_bytes: 512 * 1024 * 1024, max_output_bytes: 24 * 1024 * 1024, max_duration_ms: 30_000 },
      },
    }));
    signal.throwIfAborted();
    const original = await this.#options.blobs.openVerified(sourcePolicy.source.digest, sourcePolicy.source.bytes, signal);
    let sourceRecord;
    try {
      sourceRecord = await this.#options.artifacts.put({
        task_id: admission.task_id, kind: "image", path: `style-preview/source-${sourcePolicy.source.digest}.webp`, bytes: original.bytes,
      });
    } finally { await original.close(); }
    const media = artifactRefSchema.parse({ schema_version: 1, id: `art_${hash({ task: admission.task_id, source: sourcePolicy.source }).slice(0, 26)}`, task_id: admission.task_id, kind: "image", digest: sourceRecord.sha256 });
    if (sourceRecord.sha256 !== sourcePolicy.source.digest || sourceRecord.size !== sourcePolicy.source.bytes) throw new Error("Representative source publication differs from the pinned media");
    const scene = styleSceneInputSchema.parse({
      schema_version: 1, task_id: admission.task_id, shot_id: "representative",
      output: { width: sourcePolicy.width, height: sourcePolicy.height }, media,
      title: overlays || (stockShortDrama && hidesTitle) ? null : sourcePolicy.title,
      caption: sourcePolicy.caption, layout: { kind: overlays || stockShortDrama ? "short-drama" : "automatic" },
      ...(components.length ? { style_sources: components } : {}),
    });
    const selected = { id: "representative_source", revision: 0 };
    const document = videoCreationDocumentSchema.parse({
      schema_version: 2, work_kind: "video", id: `style_preview_${admission.task_id}`, revision: 0,
      brief: { title: sourcePolicy.title, objective: "预览此样式在固定示例场景中的表现", language: "zh-CN", output: { schema_version: 1, ...scene.output, fps: sourcePolicy.fps, duration_frames: sourcePolicy.duration_frames, duration_tolerance_frames: 0 } },
      shots: [{ id: scene.shot_id, intent: "固定示例场景", duration_frames: sourcePolicy.duration_frames, caption: sourcePolicy.caption, ...(overlays ? { overlays } : {}), candidates: [selected], selected_visual: selected, locked: { visual: false, duration: false, caption: false } }],
      artifacts: [{ ...selected, kind: "image", digest: media.digest, dependencies: [], content: media }],
      timeline: { clips: [{ id: "representative_clip", shot_id: scene.shot_id, artifact: selected, start_frame: 0, duration_frames: sourcePolicy.duration_frames, source_in_frame: 0 }] },
      audio_tracks: [], resource_bindings: [{ ref, target_shot_id: scene.shot_id }],
    });
    const documentRef = await this.#options.resources.putJson(admission.task_id, document, signal);
    const budget = styleRenderBudgetSchema.parse({
      schema_version: 1, id: budgetId(context, ref), task_id: admission.task_id, scope: admission.scope,
      parent: { kind: "representative", id: admission.operation_id, digest: hash(admission) },
      policy_version: 1, created_at: admission.created_at, max_attempts: admission.request.budget.max_render_attempts,
      max_bytes: admission.request.budget.max_render_attempts * mediaLimits.maxPngBytes, max_duration_ms: admission.request.budget.max_duration_ms,
    });
    signal.throwIfAborted();
    return { admission, profile, scene, document, document_ref: documentRef, source_record: sourceRecord, source_policy: structuredClone(sourcePolicy), budget };
  }

  /** Recompute the admitted policy using only original evidence; publication ports refuse missing bytes. */
  async readOriginal(context: ResourceMutationContext, ref: unknown, admission: StylePreviewTaskAdmission, sourceRecord: ArtifactRecord, documentRef: ResourceRef, signal: AbortSignal) {
    const options = this.#options;
    const reader = new StyleRepresentativeSceneOwner({ ...options,
      taskOwner: { ensure: (actual, request) => Promise.resolve({status:"ok" as const, value: (() => {
        if (actual.operation_id !== admission.operation_id || actual.actor !== admission.actor || !same(actual.task_scope, admission.scope) || actual.timestamp !== admission.created_at || !same(request, admission.request)) throw Error("style_original_scene_admission_mismatch");
        return admission;
      })()}) },
      artifacts: { ...options.artifacts, get: options.artifacts.get.bind(options.artifacts), list: options.artifacts.list.bind(options.artifacts), put: async input => {
        const bytes = await options.artifacts.get(input.task_id,input.path);
        if (!bytes || input.task_id !== sourceRecord.task_id || input.kind !== sourceRecord.kind || input.path !== sourceRecord.path || hashBytes(bytes) !== sourceRecord.sha256 || bytes.length !== sourceRecord.size || hashBytes(input.bytes) !== sourceRecord.sha256) throw Error("style_original_source_missing");
        const records = await options.artifacts.list(input.task_id);
        if (records.filter(record => same(record,sourceRecord)).length !== 1) throw Error("style_original_source_record_missing");
        return sourceRecord;
      } },
      resources: { resolve: options.resources.resolve.bind(options.resources), putJson: async (taskId,document,readSignal) => {
        if (taskId !== documentRef.task_id) throw Error("style_original_work_task_mismatch");
        const value = await options.resources.resolve(documentRef,readSignal).then(value => { if(value.mediaType!=="application/json")throw Error("style_original_work_media_type"); return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(value.bytes)); });
        if (!same(value,document)) throw Error("style_original_work_mismatch");
        return documentRef;
      } },
    },admission.request.sample);
    return reader.ensure(context,ref,signal);
  }

  sceneAuthority(rawContext: ResourceMutationContext, rawRef: unknown): StyleSceneRenderServiceOptions["authority"] {
    const context = snapshotResourceOwnerInput(rawContext, contextSchema);
    const ref = snapshotResourceOwnerInput(rawRef, resourceRevisionRefSchema);
    return { resolve: async (intent, signal) => {
      if (intent.shot_id !== "representative") throw new Error("Representative scene is not part of the admitted policy");
      if (intent.budget_id !== budgetId(context, ref)) throw new Error("Representative budget belongs to another operation");
      const result = await this.ensure(context, ref, signal);
      return representativeSceneInput(result, context);
    } };
  }

  authority(rawContext: ResourceMutationContext, rawRef: unknown): StylePlaneRenderServiceOptions["authority"] {
    const context = snapshotResourceOwnerInput(rawContext, contextSchema);
    const ref = snapshotResourceOwnerInput(rawRef, resourceRevisionRefSchema);
    return { resolve: async (intent, signal) => {
      const role = intent.plane_id === "representative.title" ? "title" : intent.plane_id === "representative.caption" ? "caption" : undefined;
      if (!role) throw new Error("Representative plane is not part of the admitted scene");
      if (intent.budget_id !== budgetId(context, ref)) throw new Error("Representative budget belongs to another operation");
      const result = await this.ensure(context, ref, signal);
      return { budget: result.budget, context, profile: result.profile, scene: result.scene, work: { id: result.document.id, revision: result.document.revision, digest: result.document_ref.digest }, role, timing: { start_frame: 0, duration_frames: result.document.brief.output.duration_frames } };
    } };
  }
}

/** Keep new renders and original sample verification on the same timed cue projection. */
export function representativeSceneInput(result: Awaited<ReturnType<StyleRepresentativeSceneOwner["ensure"]>>, context: ResourceMutationContext) {
  const shot = result.document.shots[0]!;
  const timing = { start_frame: 0, duration_frames: shot.duration_frames };
  const { budget, profile, scene } = result;
  return {
    budget, context, profile, scene, work: { id: result.document.id, revision: result.document.revision, digest: result.document_ref.digest },
    ...(shot.overlays ? { text: authoredSceneText(shot) } : {
      timings: { ...(scene.title === null ? {} : { title: timing }), caption: timing },
    }),
  };
}
