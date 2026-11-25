import { createHash } from "node:crypto";
import { z } from "zod";
import { canonicalCreationValue, snapshotResourceAccessContext, snapshotResourceOwnerInput } from "@onepix/application";
import { artifactRecordSchema, artifactRefSchema, resourceRefSchema, resourceRevisionMetadataSchema, resourceRevisionRefSchema, sha256Schema, shotOverlaySchema, styleSourceBodySchema, resourceAttachmentRefSchema, type VideoCreationDocumentV2, type ResourceRef } from "@onepix/domain";
import { styleRenderBudgetSchema, type StyleRenderBudget } from "@onepix/library-management";
import { compositionInputsFit, compositionLimits, compositionSceneSchema, compositionTextEvidenceSchema, compositionTextIdentity, compositionTextRoleSchema, renderRequestSchema, type CompositionScene } from "@onepix/media";
import { type StyleImageLoader, prepareStyleScene, styleSceneInputSchema } from "@onepix/resources/node";
import { stylePlaneCaptureSchema, StylePlaneRenderService, taskStyleFontLoader, type AuthorizedStylePlane, type StylePlaneRenderServiceOptions, type StylePlaneRenderResult } from "./style-render-service.js";

const intentSchema = z.object({ budget_id: z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/u), shot_id: z.string().min(1).max(128) }).strict();
const workSchema = z.object({ id: z.string().min(1).max(128), revision: z.number().int().nonnegative(), digest: sha256Schema }).strict();
const timingSchema = z.object({ start_frame: z.number().int().nonnegative(), duration_frames: z.number().int().min(1).max(3600) }).strict();
const timingsSchema = z.object({ title: timingSchema.optional(), caption: timingSchema.optional() }).strict();
const textSchema = timingSchema.extend({
  role: compositionTextRoleSchema,
  utterance_id: z.string().min(1).max(128).optional(),
  content: z.string().min(1).max(20_000),
  overlay: shotOverlaySchema.optional(),
}).strict().refine(cue => cue.role === "title" || cue.role === "caption"
  ? cue.overlay === undefined && (cue.utterance_id === undefined || cue.role === "caption")
  : cue.overlay?.kind === cue.role && cue.utterance_id === undefined &&
    cue.start_frame === cue.overlay.start_frame && cue.duration_frames === cue.overlay.duration_frames,
"Style scene text does not bind its authored cue");
const manifestFields = {
  companion_policy:z.literal("brand-layout-companion-1").optional(), budget_id: intentSchema.shape.budget_id, work: workSchema, style: resourceRevisionRefSchema,
  media_source: artifactRefSchema, output: z.object({ width: z.number().int().positive(), height: z.number().int().positive() }).strict(),
  scene: compositionSceneSchema,
  images:z.array(z.object({file:resourceAttachmentRefSchema,record:artifactRecordSchema}).strict()).max(1).optional(),
  planes: z.array(z.object({ id: z.string().min(1).max(128), record: artifactRecordSchema, host_receipt_ref: resourceRefSchema, request_ref: resourceRefSchema }).strict()).max(15),
};
export const historicalStyleSceneManifestV1Schema = z.object({schema_version:z.literal(1),...manifestFields,planes:manifestFields.planes.max(2)}).strict();
const manifestSchema = z.object({schema_version:z.literal(2),...manifestFields}).strict();
export const styleSceneEvidenceManifestSchema = z.union([manifestSchema,historicalStyleSceneManifestV1Schema]);
export {manifestSchema as styleSceneManifestSchema};
export type StyleSceneIntent = z.infer<typeof intentSchema>;
export interface AuthorizedStyleScene extends Omit<AuthorizedStylePlane, "role" | "timing" | "presentation"> { readonly timings?: z.infer<typeof timingsSchema>; readonly text?: readonly z.infer<typeof textSchema>[] }
export interface StyleSceneRenderServiceOptions extends Omit<StylePlaneRenderServiceOptions, "authority"> {
  readonly images?:StyleImageLoader;
  readonly authority: { resolve(intent: StyleSceneIntent, signal: AbortSignal): Promise<AuthorizedStyleScene> };
}
export type StyleSceneRenderResult =
  | Extract<StylePlaneRenderResult, { status: "pending" }>
  | { readonly status: "ready"; readonly scene: CompositionScene; readonly manifest_ref: ResourceRef; readonly image_receipts?:readonly {id:string;record:z.infer<typeof artifactRecordSchema>}[]; readonly render_receipts: z.infer<typeof manifestSchema>["planes"] };
const same = (a: unknown, b: unknown) => canonicalCreationValue(a) === canonicalCreationValue(b);

/** A scene manifest proves source/ordered text-plane bindings; the media kernel still composes its pixels. */
export class StyleSceneRenderService {
  readonly #options: StyleSceneRenderServiceOptions;
  constructor(options: StyleSceneRenderServiceOptions) { this.#options = { ...options }; }
  reconcile(rawIntent: unknown, signal: AbortSignal): Promise<StyleSceneRenderResult> { return this.#build(rawIntent, undefined, signal); }
  async verify(rawIntent: unknown, rawManifest: unknown, signal: AbortSignal): Promise<Extract<StyleSceneRenderResult, { status: "ready" }>> {
    const result = await this.#build(rawIntent, resourceRefSchema.parse(snapshotResourceOwnerInput(rawManifest, resourceRefSchema)), signal);
    if (result.status !== "ready") throw new Error("Style scene manifest has pending render evidence");
    return result;
  }
  async #resolve(intent: StyleSceneIntent, signal: AbortSignal): Promise<AuthorizedStyleScene> {
    signal.throwIfAborted();
    const raw = await this.#options.authority.resolve(structuredClone(intent), signal);
    const value: AuthorizedStyleScene = {
      budget: snapshotResourceOwnerInput(raw.budget, styleRenderBudgetSchema), context: snapshotResourceAccessContext(raw.context),
      profile: snapshotResourceOwnerInput(raw.profile, z.object({ metadata: resourceRevisionMetadataSchema, body: styleSourceBodySchema }).strict()),
      scene: snapshotResourceOwnerInput(raw.scene, styleSceneInputSchema), work: snapshotResourceOwnerInput(raw.work, workSchema),
      ...(raw.text === undefined ? {timings:snapshotResourceOwnerInput(raw.timings, timingsSchema)} : {text:snapshotResourceOwnerInput(raw.text,z.array(textSchema).max(65))}),
    };
    if (value.budget.id !== intent.budget_id || value.scene.shot_id !== intent.shot_id || value.scene.task_id !== value.budget.task_id) throw new Error("Style scene authority belongs to another operation");
    if (!value.text) for (const role of ["title", "caption"] as const) if ((value.scene[role] !== null) !== (value.timings?.[role] !== undefined)) throw new Error("Every scene text plane requires explicit visibility timing");
    const text = this.#text(value), identities = text.map(compositionTextIdentity);
    if(new Set(identities).size!==identities.length)throw Error("Style scene text identity differs");
    for(const role of ["title","caption"] as const) if(value.scene[role] !== (text.filter(cue=>cue.role===role).at(0)?.content??null))throw Error("Style scene prototype differs from its authored text");
    signal.throwIfAborted();
    return value;
  }
  #text(value:AuthorizedStyleScene):z.infer<typeof textSchema>[] {
    return value.text ? [...value.text] : (["title","caption"] as const).flatMap(role=>value.scene[role]===null?[]:[textSchema.parse({role,content:value.scene[role],...value.timings?.[role]})]);
  }
  async #layout(intent:StyleSceneIntent,signal:AbortSignal){
    const value = await this.#resolve(intent, signal);
    const loadTaskFont = taskStyleFontLoader(this.#options.resources);
    const prepared = await prepareStyleScene(value.context, value.profile, value.scene, this.#options.fonts, signal, undefined, loadTaskFont);
    // Automatic layouts may deliberately hide the supplied title. Recipe titles
    // and dialogue captions still require their authorized text templates.
    const showsTitle=prepared.text_planes.some(plane=>plane.role==="title");
    const texts=this.#text(value).filter(cue=>cue.role!=="title"||value.scene.layout.kind!=="automatic"||showsTitle);
    const preparedTexts=await Promise.all(texts.map(async cue=>{
      if (cue.overlay) return { cue, input: value.scene, presentation: { overlay: cue.overlay, content: cue.content } };
      if (cue.role !== "title" && cue.role !== "caption") throw Error("Style presentation cue is missing");
      const input = { ...value.scene, [cue.role]: cue.content };
      const current = value.scene[cue.role] === cue.content ? prepared
        : await prepareStyleScene(value.context, value.profile, input, this.#options.fonts, signal, undefined, loadTaskFont);
      const shared=(scene:typeof prepared)=>({background:scene.background,media:scene.media,layers:scene.layers,geometry:scene.text_planes.map(plane=>({role:plane.role,region:plane.region,safe_area:plane.safe_area,max_lines:plane.max_lines,font_digests:plane.font_digests}))});
      if(!same(shared(current),shared(prepared)))throw Error("Style cue templates disagree on shared scene geometry");
      const matching=current.text_planes.filter(plane=>plane.role===cue.role);
      if(matching.length!==1)throw Error("Style authored cue has no exact text template");
      return { cue, input, presentation: undefined };
    }));
    if(prepared.layers.filter(layer=>layer.kind!=="text").length+preparedTexts.length>16 || preparedTexts.length>value.budget.max_attempts)throw Error("Style scene exceeds finite layer or render budget capacity");
    return {value,prepared,preparedTexts};
  }
  /** Resolves the complete actual scene inventory before any capture or logo publication. */
  async preflight(rawIntents:readonly StyleSceneIntent[],document:VideoCreationDocumentV2,signal:AbortSignal):Promise<void>{
    const intents=rawIntents.map(value=>snapshotResourceOwnerInput(value,intentSchema));
    if(new Set(intents.map(intent=>intent.shot_id)).size!==intents.length)throw Error("Style preflight scene inventory differs");
    let rasters=0;
    for(const intent of intents){
      const {value,prepared,preparedTexts}=await this.#layout(intent,signal);
      if(value.work.id!==document.id||value.work.revision!==document.revision||!document.shots.some(shot=>shot.id===intent.shot_id)||value.scene.output.width!==document.brief.output.width||value.scene.output.height!==document.brief.output.height)throw Error("Style preflight work differs");
      rasters+=preparedTexts.length+prepared.layers.filter(layer=>layer.kind==="logo").length;
    }
    const visual=new Set(document.timeline.clips.map(clip=>`${clip.artifact.id}@${clip.artifact.revision}`)),audio=new Set(document.audio_tracks.flatMap(track=>track.clips.map(clip=>`${clip.artifact.id}@${clip.artifact.revision}`)));
    if(rasters>compositionLimits.maxRasterPlanes||!compositionInputsFit(visual.size,audio.size,rasters))throw Error("Style scene aggregate exceeds finite composition capacity");
    signal.throwIfAborted();
  }
  async #build(rawIntent: unknown, expected: ResourceRef | undefined, signal: AbortSignal): Promise<StyleSceneRenderResult> {
    const intent = snapshotResourceOwnerInput(rawIntent, intentSchema);
    const {value,prepared,preparedTexts}=await this.#layout(intent,signal);
    let claimed: z.infer<typeof manifestSchema> | undefined;
    if (expected) {
      if (expected.task_id !== value.budget.task_id) throw new Error("Style manifest belongs to another task");
      const resource = await this.#options.resources.resolve(expected, signal);
      if (resource.mediaType !== "application/json") throw new Error("Style manifest must be original JSON");
      claimed = manifestSchema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(resource.bytes)));
    }
    const imageLayers=new Map<string,unknown>(),imageProofs:NonNullable<z.infer<typeof manifestSchema>["images"]>=[];
    for(const layer of prepared.layers){
      if(layer.kind!=="logo")continue;
      if(!this.#options.images)throw new Error("Style image byte loader is unavailable");
      const loaded=await this.#options.images.load(value.context,layer.file.owner,layer.file,signal);
      const path=`style-images/${layer.file.digest}.${layer.file.media_type==="image/png"?"png":layer.file.media_type==="image/jpeg"?"jpg":"webp"}`;
      let record:z.infer<typeof artifactRecordSchema>|undefined;
      if(claimed){
        record=claimed.images?.find(image=>same(image.file,layer.file))?.record;
        const expectedRecord=record;
        const bytes=record&&await this.#options.artifacts.get(value.budget.task_id,record.path);
        if(!record||record.path!==path||record.kind!=="image"||record.size!==loaded.bytes.length||record.sha256!==layer.file.digest||!bytes||createHash("sha256").update(bytes).digest("hex")!==layer.file.digest||!(await this.#options.artifacts.list(value.budget.task_id)).some(actual=>same(actual,expectedRecord)))throw Error("Original style image publication is unavailable");
      }else record=await this.#options.artifacts.put({task_id:value.budget.task_id,kind:"image",path,bytes:loaded.bytes});
      if(record.sha256!==layer.file.digest||record.size!==layer.file.byte_length)throw Error("Style image publication differs from the pinned attachment");
      imageProofs.push({file:layer.file,record});
      const {file:_file,kind:_kind,...geometry}=layer;
      imageLayers.set(layer.id,{...geometry,kind:"image",artifact:{schema_version:1,id:`art_${layer.file.digest.slice(0,26)}`,task_id:value.budget.task_id,kind:"image",digest:layer.file.digest}});
    }
    const rendered = new Map<string, Extract<StylePlaneRenderResult, { status: "ready" }>>();
    const planes = preparedTexts.map(({cue,input,presentation}) => {
      const id = `style_plane_${createHash("sha256").update(canonicalCreationValue({ intent, role: cue.role, utterance_id: cue.utterance_id??null, ...(presentation ? { overlay_id: presentation.overlay.id } : {}) })).digest("hex")}`;
      const claimedPlane = claimed?.planes.find(candidate => candidate.id === id);
      if (claimed && !claimedPlane) throw new Error("Style scene manifest omits an original plane receipt");
      const originalPlane = claimed?.scene.layers.find(layer => layer.kind === "raster" && layer.id === id);
      if (claimed && originalPlane?.kind !== "raster") throw Error("Style scene manifest omits its original measured plane");
      return { cue,input,presentation, id, claimedPlane, originalPlane: originalPlane?.kind === "raster" ? originalPlane : undefined };
    });
    const renderPlane = async ({ cue,input,presentation,id,claimedPlane,originalPlane }: (typeof planes)[number]) => {
      const renderer = new StylePlaneRenderService({ ...this.#options, authority: { resolve: async (planeIntent, planeSignal) => {
        if (planeIntent.budget_id !== intent.budget_id || planeIntent.plane_id !== id) throw new Error("Style plane belongs to another scene");
        const current = await this.#resolve(intent, planeSignal);
        if (!same(current, value)) throw new Error("Style scene authority changed while rendering");
        return { ...current, scene:input, role:cue.role, ...(cue.utterance_id===undefined?{}:{utterance_id:cue.utterance_id}), ...(presentation ? { presentation } : {}), timing:{start_frame:cue.start_frame,duration_frames:cue.duration_frames} };
      } } });
      const planeIntent = { budget_id: intent.budget_id, plane_id: id };
      return claimedPlane ? renderer.verify(planeIntent, claimedPlane.host_receipt_ref, signal, originalPlane) : renderer.reconcile(planeIntent, signal);
    };
    if (!claimed && value.budget.parent.kind === "representative") {
      // The local host counts queue wait against each capture's deadline.
      // Previews dispatch only when the previous plane has settled.
      for (const plane of planes) {
        const result = await renderPlane(plane);
        signal.throwIfAborted();
        if (result.status !== "ready") return result;
        rendered.set(plane.id, result);
      }
    } else {
      // Independently admitted work cues all settle before scene publication.
      const results = await Promise.allSettled(planes.map(renderPlane));
      signal.throwIfAborted();
      for (const result of results) if (result.status === "rejected") throw result.reason;
      for (const [index, result] of results.entries()) {
        if (result.status !== "fulfilled") throw new Error("Style plane settlement is missing");
        if (result.value.status !== "ready") return result.value;
        rendered.set(planes[index]!.id, result.value);
      }
    }
    if (!same(await this.#resolve(intent, signal), value)) throw new Error("Style scene authority changed while rendering");
    const scene = compositionSceneSchema.parse({
      shot_id: value.scene.shot_id, background: prepared.background,
      media: { rect: prepared.media.rect, fit: prepared.media.fit, position: prepared.media.position, corner_radius_px: prepared.media.corner_radius_px },
      layers: [
        ...prepared.layers.flatMap(layer => layer.kind === "text" ? planes.filter(plane=>plane.cue.role===layer.role).map(plane=>rendered.get(plane.id)!.plane) : [layer.kind==="logo"?imageLayers.get(layer.id):layer]),
        ...planes.filter(plane => plane.presentation !== undefined).map(plane => rendered.get(plane.id)!.plane),
      ],
    });
    const manifest = manifestSchema.parse({
      schema_version: 2, budget_id: intent.budget_id, work: value.work, style: value.profile.metadata.ref, media_source: value.scene.media, output: value.scene.output, scene,...(prepared.companion_policy?{companion_policy:prepared.companion_policy}:{}),...(imageProofs.length?{images:imageProofs}:{}),
      planes: planes.map(plane => { const result = rendered.get(plane.id)!; return { id: result.plane.id, record: result.record, host_receipt_ref: result.host_receipt_ref, request_ref: result.request_ref }; }),
    });
    if (claimed && !same(claimed, manifest)) throw new Error("Style scene manifest differs from its original source or host receipts");
    const reference = expected ?? await this.#options.resources.putJson(value.budget.task_id, manifest, signal);
    signal.throwIfAborted();
    return { status: "ready", scene, manifest_ref: reference, render_receipts: manifest.planes,...(imageProofs.length?{image_receipts:scene.layers.flatMap(layer=>layer.kind==="image"?[{id:layer.id,record:imageProofs.find(proof=>proof.file.digest===layer.artifact.digest)!.record}]:[])}:{}) };
  }
}


/** Read-only original host proof authentication. Source PNGs and current Style/fonts are not needed. */
export async function verifyOriginalStyleSceneEvidence(raw:unknown,budget:StyleRenderBudget,ports:{resources:Pick<StyleSceneRenderServiceOptions["resources"],"resolve">;attempts?:Pick<StyleSceneRenderServiceOptions["attempts"],"lookup">},signal:AbortSignal):Promise<void>{
 const manifest=styleSceneEvidenceManifestSchema.parse(raw);
 if(manifest.budget_id!==budget.id)throw Error("Original style scene budget differs");
 const json=async(ref:ResourceRef)=>{
  if(ref.task_id!==budget.task_id)throw Error("Original style evidence task differs");
  const value=await ports.resources.resolve(ref,signal);signal.throwIfAborted();
  if(!same(value.reference,ref)||value.mediaType!=="application/json"||value.size!==value.bytes.length||createHash("sha256").update(value.bytes).digest("hex")!==ref.digest)throw Error("Original style JSON byte identity differs");
  return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(value.bytes)) as unknown;
 };
 const rasters=manifest.scene.layers.filter(layer=>layer.kind==="raster");
 if(rasters.length!==manifest.planes.length||new Set(manifest.planes.map(plane=>plane.id)).size!==manifest.planes.length)throw Error("Original style plane inventory differs");
 for(const plane of rasters){
  const proof=manifest.planes.find(proof=>proof.id===plane.id);if(!proof||!plane.text)throw Error("Original style text proof missing");
  const m=compositionTextEvidenceSchema.parse(await json(plane.text.measurement_ref)),request=renderRequestSchema.parse(await json(proof.request_ref)),capture=stylePlaneCaptureSchema.parse(await json(proof.host_receipt_ref));
  if(!same(m,plane.text.measurement)||!same(m.work,{id:manifest.work.id,revision:manifest.work.revision})||m.shot_id!==manifest.scene.shot_id||!same(m.style,manifest.style)||m.raster_digest!==plane.artifact.digest||m.width!==manifest.output.width||m.height!==manifest.output.height)throw Error("Original style measurement differs");
  if(!ports.attempts)throw Error("Original protected style render store required");
  const attempt=await ports.attempts.lookup(budget,plane.id,capture.binding_digest);signal.throwIfAborted();
  if(!attempt?.terminal||!same(attempt.terminal,proof.host_receipt_ref)||!same(attempt.request,proof.request_ref)||attempt.request_id!==request.request_id||attempt.correlation_id!==request.correlation_id||attempt.max_bytes!==request.max_png_bytes||attempt.max_duration_ms!==request.timeout_ms)throw Error("Original protected style attempt differs");
  if(!same(capture.request_ref,proof.request_ref)||capture.host.task_id!==budget.task_id||request.task_id!==budget.task_id||plane.artifact.task_id!==budget.task_id||capture.host.request_id!==request.request_id||capture.host.correlation_id!==request.correlation_id||!same(capture.host.bundle,request.bundle)||capture.host.png_sha256!==plane.artifact.digest||!same(capture.raster,plane.artifact)||capture.path!==proof.record.path||capture.width!==manifest.output.width||capture.height!==manifest.output.height||!same(request.expected_canvas,manifest.output)||!same(request.parameters,{[m.role]:m.content})||!same(request.measure_text,[m.role])||request.purpose!=="frame"||Object.keys(request.resource_grants).length!==0)throw Error("Original style request or host capture differs");
  if(m.id!==`style_measurement_${capture.binding_digest}`||m.revision!==0||m.renderer_id!==capture.host.renderer_id||m.renderer_version!==capture.host.renderer_version||proof.record.task_id!==budget.task_id||proof.record.kind!=="image"||proof.record.sha256!==plane.artifact.digest)throw Error("Original style publication identity differs");
  const layouts=capture.text_measurements.filter(value=>value.field===m.role),layout=layouts[0];
  if(layouts.length!==1||!layout||layout.content!==m.content||!layout.visible||layout.overflow||!layout.font.ready||!same(layout.bounds,m.bounds))throw Error("Original style measured layout differs");
 }
}
