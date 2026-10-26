import { createHash } from "node:crypto";
import { z } from "zod";
import { canonicalCreationValue, snapshotResourceAccessContext, snapshotResourceOwnerInput } from "@onepix/application";
import { artifactRecordSchema, artifactRefSchema, resourceRefSchema, resourceRevisionMetadataSchema, resourceRevisionRefSchema, sha256Schema, styleSourceBodySchema, resourceAttachmentRefSchema, type ResourceRef } from "@onepix/domain";
import { styleRenderBudgetSchema } from "@onepix/library-management";
import { compositionSceneSchema, type CompositionScene } from "@onepix/media";
import { type StyleImageLoader, prepareStyleScene, styleSceneInputSchema } from "@onepix/resources/node";
import { StylePlaneRenderService, type AuthorizedStylePlane, type StylePlaneRenderServiceOptions, type StylePlaneRenderResult } from "./style-render-service.js";

const intentSchema = z.object({ budget_id: z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/u), shot_id: z.string().min(1).max(128) }).strict();
const workSchema = z.object({ id: z.string().min(1).max(128), revision: z.number().int().nonnegative(), digest: sha256Schema }).strict();
const timingSchema = z.object({ start_frame: z.number().int().nonnegative(), duration_frames: z.number().int().min(1).max(3600) }).strict();
const timingsSchema = z.object({ title: timingSchema.optional(), caption: timingSchema.optional() }).strict();
const manifestSchema = z.object({
  schema_version: z.literal(1),companion_policy:z.literal("brand-layout-companion-1").optional(), budget_id: intentSchema.shape.budget_id, work: workSchema, style: resourceRevisionRefSchema,
  media_source: artifactRefSchema, output: z.object({ width: z.number().int().positive(), height: z.number().int().positive() }).strict(),
  scene: compositionSceneSchema,
  images:z.array(z.object({file:resourceAttachmentRefSchema,record:artifactRecordSchema}).strict()).max(1).optional(),
  planes: z.array(z.object({ id: z.string().min(1).max(128), record: artifactRecordSchema, host_receipt_ref: resourceRefSchema, request_ref: resourceRefSchema }).strict()).max(2),
}).strict();
export {manifestSchema as styleSceneManifestSchema};
export type StyleSceneIntent = z.infer<typeof intentSchema>;
export interface AuthorizedStyleScene extends Omit<AuthorizedStylePlane, "role" | "timing"> { readonly timings: z.infer<typeof timingsSchema> }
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
      scene: snapshotResourceOwnerInput(raw.scene, styleSceneInputSchema), work: snapshotResourceOwnerInput(raw.work, workSchema), timings: snapshotResourceOwnerInput(raw.timings, timingsSchema),
    };
    if (value.budget.id !== intent.budget_id || value.scene.shot_id !== intent.shot_id || value.scene.task_id !== value.budget.task_id) throw new Error("Style scene authority belongs to another operation");
    for (const role of ["title", "caption"] as const) if ((value.scene[role] !== null) !== (value.timings[role] !== undefined)) throw new Error("Every scene text plane requires explicit visibility timing");
    signal.throwIfAborted();
    return value;
  }
  async #build(rawIntent: unknown, expected: ResourceRef | undefined, signal: AbortSignal): Promise<StyleSceneRenderResult> {
    const intent = snapshotResourceOwnerInput(rawIntent, intentSchema);
    const value = await this.#resolve(intent, signal);
    const prepared = await prepareStyleScene(value.context, value.profile, value.scene, this.#options.fonts, signal);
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
    const planes = prepared.text_planes.map(plane => {
      const id = `style_plane_${createHash("sha256").update(canonicalCreationValue({ intent, role: plane.role })).digest("hex")}`;
      const claimedPlane = claimed?.planes.find(candidate => candidate.id === id);
      if (claimed && !claimedPlane) throw new Error("Style scene manifest omits an original plane receipt");
      const originalPlane = claimed?.scene.layers.find(layer => layer.kind === "raster" && layer.id === id);
      if (claimed && originalPlane?.kind !== "raster") throw Error("Style scene manifest omits its original measured plane");
      return { plane, id, claimedPlane, originalPlane: originalPlane?.kind === "raster" ? originalPlane : undefined };
    });
    // At most two independently admitted planes; retain their original layer order and drain both.
    const results = await Promise.allSettled(planes.map(async ({ plane, id, claimedPlane, originalPlane }) => {
      const renderer = new StylePlaneRenderService({ ...this.#options, authority: { resolve: async (planeIntent, planeSignal) => {
        if (planeIntent.budget_id !== intent.budget_id || planeIntent.plane_id !== id) throw new Error("Style plane belongs to another scene");
        const current = await this.#resolve(intent, planeSignal);
        if (!same(current, value)) throw new Error("Style scene authority changed while rendering");
        return { ...current, role: plane.role, timing: current.timings[plane.role]! };
      } } });
      const planeIntent = { budget_id: intent.budget_id, plane_id: id };
      return claimedPlane ? renderer.verify(planeIntent, claimedPlane.host_receipt_ref, signal, originalPlane) : renderer.reconcile(planeIntent, signal);
    }));
    signal.throwIfAborted();
    for (const result of results) if (result.status === "rejected") throw result.reason;
    for (const [index, result] of results.entries()) {
      if (result.status !== "fulfilled") throw new Error("Style plane settlement is missing");
      if (result.value.status !== "ready") return result.value;
      rendered.set(planes[index]!.plane.role, result.value);
    }
    if (!same(await this.#resolve(intent, signal), value)) throw new Error("Style scene authority changed while rendering");
    const scene = compositionSceneSchema.parse({
      shot_id: value.scene.shot_id, background: prepared.background,
      media: { rect: prepared.media.rect, fit: prepared.media.fit, position: prepared.media.position, corner_radius_px: prepared.media.corner_radius_px },
      layers: prepared.layers.map(layer => layer.kind === "text" ? rendered.get(layer.role)!.plane : layer.kind==="logo"?imageLayers.get(layer.id):layer),
    });
    const manifest = manifestSchema.parse({
      schema_version: 1, budget_id: intent.budget_id, work: value.work, style: value.profile.metadata.ref, media_source: value.scene.media, output: value.scene.output, scene,...(prepared.companion_policy?{companion_policy:prepared.companion_policy}:{}),...(imageProofs.length?{images:imageProofs}:{}),
      planes: prepared.text_planes.map(plane => { const result = rendered.get(plane.role)!; return { id: result.plane.id, record: result.record, host_receipt_ref: result.host_receipt_ref, request_ref: result.request_ref }; }),
    });
    if (claimed && !same(claimed, manifest)) throw new Error("Style scene manifest differs from its original source or host receipts");
    const reference = expected ?? await this.#options.resources.putJson(value.budget.task_id, manifest, signal);
    signal.throwIfAborted();
    return { status: "ready", scene, manifest_ref: reference, render_receipts: manifest.planes,...(imageProofs.length?{image_receipts:scene.layers.flatMap(layer=>layer.kind==="image"?[{id:layer.id,record:imageProofs.find(proof=>proof.file.digest===layer.artifact.digest)!.record}]:[])}:{}) };
  }
}
