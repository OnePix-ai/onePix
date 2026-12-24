import { createHash } from "node:crypto";
import { z } from "zod";
import { requireOwnerScope, snapshotResourceAccessContext, snapshotResourceOwnerInput, type ArtifactStore, type ResourceAccessContext, type ResourceOwnedRevision } from "@onepix/application";
import { artifactRefSchema, relativeArtifactPathSchema, resourceRefSchema, resourceRevisionMetadataSchema, sha256Schema, shotOverlaySchema, styleSourceBodySchema, templateBundleRefSchema, type ArtifactRecord, type ResourceRef, type StyleSourceBody } from "@onepix/domain";
import { styleRenderAttemptAdmissionSchema, styleRenderBudgetSchema, type StyleRenderAttempt, type StyleRenderBudget } from "@onepix/library-management";
import { compositionRasterPlaneSchema, compositionTextMeasurementSchema, compositionTextRoleSchema, mediaLimits, renderRequestSchema, renderTextMeasurementsSchema, type CompositionRasterPlane, type RenderRequest } from "@onepix/media";
import { inspectPng } from "@onepix/media/node";
import type { FileStyleRenderAttemptStore, TaskResourceStore } from "@onepix/persistence";
import { prepareStyleScene, styleSceneInputSchema, type LoadTaskStyleFont, type PreparedStyleTextPlane, type StyleFontLoader, type StylePlanePublisher, type StyleSceneInput } from "@onepix/resources/node";
import { TemplateRenderService, type VerifiedTemplateRender } from "./template-render-service.js";
import { validateStyleTextMeasurement } from "./style-text-validation.js";

const intentSchema = z.object({ budget_id: z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/u), plane_id: z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/u) }).strict();
const workSchema = z.object({ id: z.string().min(1).max(128), revision: z.number().int().nonnegative(), digest: sha256Schema }).strict();
const timingSchema = z.object({ start_frame: z.number().int().nonnegative(), duration_frames: z.number().int().positive().max(3600) }).strict();
const presentationSchema = z.object({ overlay: shotOverlaySchema, content: z.string().min(1).max(20_000) }).strict();
const profileSchema = z.object({ metadata: resourceRevisionMetadataSchema, body: styleSourceBodySchema }).strict();
const hostReceiptSchema = z.object({
  request_id: z.string(), correlation_id: z.string(), task_id: z.string(), bundle: templateBundleRefSchema,
  png_sha256: sha256Schema, renderer_id: z.enum(["onepix.native-canvas", "onepix.render-window"]), renderer_version: z.literal("1"),
}).strict();
const captureSchema = z.object({
  schema_version: z.literal(1), binding_digest: sha256Schema, request_ref: resourceRefSchema,
  host: hostReceiptSchema, raster: artifactRefSchema.refine(value => value.kind === "image"), path: relativeArtifactPathSchema,
  width: z.number().int().positive(), height: z.number().int().positive(), has_alpha: z.boolean(),
  text_measurements: renderTextMeasurementsSchema,
}).strict();

export {captureSchema as stylePlaneCaptureSchema};
export type StylePlaneIntent = z.infer<typeof intentSchema>;
/** Resolved by the actual representative or creation admission owner, never supplied through IPC. */
export interface AuthorizedStylePlane {
  readonly budget: StyleRenderBudget;
  readonly context: ResourceAccessContext;
  readonly profile: ResourceOwnedRevision<StyleSourceBody>;
  readonly scene: StyleSceneInput;
  readonly work: z.infer<typeof workSchema>;
  readonly role: PreparedStyleTextPlane["role"];
  readonly utterance_id?: string;
  readonly presentation?: z.infer<typeof presentationSchema>;
  readonly timing: z.infer<typeof timingSchema>;
}
export interface StylePlaneRenderServiceOptions {
  readonly authority: { resolve(intent: StylePlaneIntent, signal: AbortSignal): Promise<AuthorizedStylePlane> };
  readonly fonts: StyleFontLoader;
  readonly publisher: StylePlanePublisher;
  readonly render: TemplateRenderService;
  readonly attempts: Pick<FileStyleRenderAttemptStore, "admit" | "lookup" | "reserve" | "complete">;
  readonly resources: Pick<TaskResourceStore, "putJson" | "resolve">;
  readonly artifacts: ArtifactStore;
}
export type StylePlaneRenderResult =
  | { readonly status: "pending"; readonly reason: "renderer_outcome_unknown" | "raster_publication_incomplete"; readonly request_id: string }
  | { readonly status: "ready"; readonly plane: CompositionRasterPlane; readonly record: ArtifactRecord; readonly host_receipt_ref: ResourceRef; readonly request_ref: ResourceRef };

type Prepared = { intent: StylePlaneIntent; authority: AuthorizedStylePlane; plane: PreparedStyleTextPlane; binding: string };
const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
class ExistingAttempt extends Error {}

export function taskStyleFontLoader(resources: Pick<TaskResourceStore, "resolve">): LoadTaskStyleFont {
  return async (pin, signal) => {
    const resolved = await resources.resolve(pin.resource, signal);
    if (resolved.mediaType !== "font/woff" || resolved.displayName !== pin.name || !same(resolved.reference, pin.resource)) {
      throw new Error("Stored system font identity differs from the admitted work");
    }
    return resolved.bytes;
  };
}

/** Reconciles real host captures; a matching model-written measurement is not an attestation. */
export class StylePlaneRenderService {
  readonly #options: StylePlaneRenderServiceOptions;
  constructor(options: StylePlaneRenderServiceOptions) { this.#options = { ...options }; }

  async reconcile(rawIntent: unknown, signal: AbortSignal): Promise<StylePlaneRenderResult> {
    const prepared = await this.#prepare(rawIntent, signal);
    const { authority, intent, plane, binding } = prepared;
    await this.#options.attempts.admit(authority.budget);
    const previous = await this.#options.attempts.lookup(authority.budget, intent.plane_id, binding);
    if (previous) return this.#restore(prepared, previous, signal);
    const bundle = await this.#options.publisher.publish(plane, signal);
    const timeoutMs = authority.budget.parent.kind === "representative"
      ? Math.min(mediaLimits.maxRenderTimeoutMs, Math.floor(authority.budget.max_duration_ms / authority.budget.max_attempts))
      : mediaLimits.renderTimeoutMs;
    let original: z.infer<typeof styleRenderAttemptAdmissionSchema> | undefined;
    try {
      await this.#options.render.execute({
        budget: { max_bytes: mediaLimits.maxPngBytes, max_duration_ms: timeoutMs, timeout_ms: timeoutMs },
        bundle, expected_canvas: authority.scene.output, parameters: { [plane.role]: plane.content }, measure_text: [plane.role],
        purpose: "frame", resource_grants: {}, task_id: authority.budget.task_id,
      }, signal, false, {
        beforeDispatch: async (request, requestSignal) => {
          const requestRef = await this.#options.resources.putJson(authority.budget.task_id, request, requestSignal);
          original = styleRenderAttemptAdmissionSchema.parse({ schema_version: 1, plane_id: intent.plane_id, binding_digest: binding, request: requestRef, request_id: request.request_id, correlation_id: request.correlation_id, max_bytes: request.max_png_bytes, max_duration_ms: request.timeout_ms });
          try {
            const reservation = await this.#options.attempts.reserve(authority.budget, original);
            if (reservation.status !== "reserved") throw new ExistingAttempt();
          } catch (error) {
            // Another caller may have admitted this exact scene while we prepared its bundle.
            // Its original request owns dispatch; the losing request must never reach the bridge.
            const winner = await this.#options.attempts.lookup(authority.budget, intent.plane_id, binding);
            if (winner) throw new ExistingAttempt();
            throw error;
          }
        },
        afterVerified: async (request, result, requestSignal) => {
          if (!original) throw new Error("Original style render request is missing");
          const capture = this.#capture(prepared, request, result, original.request);
          // Save host authority before publishing dependent PNG/measurement artifacts.
          // If bytes have not been published at a crash, restore stays pending; it never rerenders an unknown request.
          const captureRef = await this.#options.resources.putJson(authority.budget.task_id, capture, requestSignal);
          await this.#options.attempts.complete(authority.budget, original, captureRef);
          requestSignal.throwIfAborted();
          await this.#options.artifacts.put({ task_id: authority.budget.task_id, kind: "image", path: capture.path, bytes: result.bytes });
        },
      });
    } catch (error) { if (!(error instanceof ExistingAttempt)) throw error; }
    const attempt = await this.#options.attempts.lookup(authority.budget, intent.plane_id, binding);
    if (!attempt) throw new Error("Style render attempt receipt is missing");
    return this.#restore(prepared, attempt, signal);
  }

  async verify(rawIntent: unknown, rawReceipt: unknown, signal: AbortSignal, rawPlane?: CompositionRasterPlane): Promise<Extract<StylePlaneRenderResult, { status: "ready" }>> {
    const receipt = snapshotResourceOwnerInput(rawReceipt, resourceRefSchema);
    const originalPlane = rawPlane === undefined ? undefined : snapshotResourceOwnerInput(rawPlane, compositionRasterPlaneSchema);
    const prepared = await this.#prepare(rawIntent, signal);
    const attempt = await this.#options.attempts.lookup(prepared.authority.budget, prepared.intent.plane_id, prepared.binding);
    if (!attempt?.terminal || !same(attempt.terminal, receipt)) throw new Error("Style measurement has no matching original host receipt");
    const result = await this.#restore(prepared, attempt, signal, originalPlane);
    if (result.status !== "ready") throw new Error("Style receipt has incomplete raster publication");
    return result;
  }

  async #prepare(rawIntent: unknown, signal: AbortSignal): Promise<Prepared> {
    signal.throwIfAborted();
    const intent = snapshotResourceOwnerInput(rawIntent, intentSchema);
    const resolved = await this.#options.authority.resolve(structuredClone(intent), signal);
    const authority: AuthorizedStylePlane = {
      budget: snapshotResourceOwnerInput(resolved.budget, styleRenderBudgetSchema), context: snapshotResourceAccessContext(resolved.context),
      profile: snapshotResourceOwnerInput(resolved.profile, profileSchema), scene: snapshotResourceOwnerInput(resolved.scene, styleSceneInputSchema),
      ...(resolved.utterance_id === undefined ? {} : {utterance_id: z.string().min(1).max(128).parse(resolved.utterance_id)}),
      ...(resolved.presentation === undefined ? {} : { presentation: snapshotResourceOwnerInput(resolved.presentation, presentationSchema) }),
      work: snapshotResourceOwnerInput(resolved.work, workSchema), role: compositionTextRoleSchema.parse(resolved.role), timing: snapshotResourceOwnerInput(resolved.timing, timingSchema),
    };
    requireOwnerScope(authority.context, authority.budget.scope);
    if (authority.budget.id !== intent.budget_id || authority.scene.task_id !== authority.budget.task_id) throw new Error("Style renderer authority belongs to another task or budget");
    const overlay = authority.presentation?.overlay;
    if (overlay && (overlay.kind !== authority.role || overlay.start_frame !== authority.timing.start_frame ||
        overlay.duration_frames !== authority.timing.duration_frames || authority.utterance_id !== undefined)) {
      throw new Error("Style plane does not match its presentation cue");
    }
    const scene = await prepareStyleScene(authority.context, authority.profile, authority.scene, this.#options.fonts, signal, authority.presentation, taskStyleFontLoader(this.#options.resources));
    const plane = scene.text_planes.filter(value => value.role === authority.role).at(0);
    if (!plane) throw new Error("The authorized scene does not contain the requested text plane");
    const binding = hash(JSON.stringify({ schema_version: 1, intent, budget: authority.budget, work: authority.work, profile: scene.profile, scene: scene.input, role: plane.role, ...(authority.utterance_id === undefined ? {} : {utterance_id: authority.utterance_id}), ...(overlay === undefined ? {} : { overlay_id: overlay.id }), timing: authority.timing, bundle: { id: plane.manifest.id, version: plane.manifest.version, digest: plane.manifest.digest } }));
    signal.throwIfAborted();
    return { intent, authority, plane, binding };
  }

  #capture(prepared: Prepared, request: RenderRequest, result: VerifiedTemplateRender, requestRef: ResourceRef) {
    if (!result.render_receipt || !result.text_measurements) throw new Error("Measured render has no original host receipt");
    const capture = captureSchema.parse({
      schema_version: 1, binding_digest: prepared.binding, request_ref: requestRef, host: result.render_receipt,
      raster: { schema_version: 1, id: `art_${prepared.binding.slice(0, 26)}`, task_id: prepared.authority.budget.task_id, kind: "image", digest: result.digest },
      path: `style-renders/${prepared.binding}.png`, width: result.width, height: result.height, has_alpha: result.has_alpha, text_measurements: result.text_measurements,
    });
    this.#checkCapture(prepared, request, capture);
    return capture;
  }

  #checkCapture(prepared: Prepared, request: RenderRequest, capture: z.infer<typeof captureSchema>) {
    const { authority, plane, binding } = prepared;
    const expectedBundle = templateBundleRefSchema.parse({ id: plane.manifest.id, version: plane.manifest.version, digest: plane.manifest.digest });
    if (capture.binding_digest !== binding || request.task_id !== authority.budget.task_id || capture.host.task_id !== request.task_id || capture.raster.task_id !== request.task_id || capture.request_ref.task_id !== request.task_id ||
        capture.host.request_id !== request.request_id || capture.host.correlation_id !== request.correlation_id || !same(capture.host.bundle, request.bundle) || !same(request.bundle, expectedBundle) ||
        request.expected_canvas.width !== authority.scene.output.width || request.expected_canvas.height !== authority.scene.output.height || capture.width !== request.expected_canvas.width || capture.height !== request.expected_canvas.height ||
        !same(request.parameters, { [plane.role]: plane.content }) || !same(request.measure_text, [plane.role]) || Object.keys(request.resource_grants).length !== 0 || request.purpose !== "frame" ||
        capture.raster.digest !== capture.host.png_sha256 || capture.raster.id !== `art_${binding.slice(0, 26)}` || capture.path !== `style-renders/${binding}.png`) throw new Error("Original style capture does not match its authorized request");
  }

  async #restore(prepared: Prepared, attempt: StyleRenderAttempt, signal: AbortSignal, originalPlane?: CompositionRasterPlane): Promise<StylePlaneRenderResult> {
    signal.throwIfAborted();
    const request = renderRequestSchema.parse(await this.#json(attempt.request, signal));
    if (request.request_id !== attempt.request_id || request.correlation_id !== attempt.correlation_id || request.max_png_bytes !== attempt.max_bytes || request.timeout_ms !== attempt.max_duration_ms) throw new Error("Original render admission does not match its request bytes");
    if (!attempt.terminal) return { status: "pending", reason: "renderer_outcome_unknown", request_id: attempt.request_id };
    const capture = captureSchema.parse(await this.#json(attempt.terminal, signal));
    if (!same(capture.request_ref, attempt.request)) throw new Error("Original capture references another render request");
    this.#checkCapture(prepared, request, capture);
    const bytes = await this.#options.artifacts.get(capture.raster.task_id, capture.path);
    if (!bytes) return { status: "pending", reason: "raster_publication_incomplete", request_id: attempt.request_id };
    const inspection = inspectPng(bytes, { width: capture.width, height: capture.height, maxBytes: attempt.max_bytes });
    if (hash(bytes) !== capture.raster.digest || inspection.hasAlpha !== capture.has_alpha) throw new Error("Original style raster bytes changed");
    const records = (await this.#options.artifacts.list(capture.raster.task_id)).filter(record => record.path === capture.path && record.sha256 === capture.raster.digest && record.kind === "image" && record.size === bytes.length);
    if (records.length !== 1) throw new Error("Style raster has no exact publication record");
    const measured = capture.text_measurements.find(value => value.field === prepared.plane.role);
    const layout = validateStyleTextMeasurement(prepared.plane, measured);
    const measurement = compositionTextMeasurementSchema.parse({
      schema_version: 2, id: `style_measurement_${prepared.binding}`, revision: 0, renderer_id: capture.host.renderer_id, renderer_version: capture.host.renderer_version,
      work: { id: prepared.authority.work.id, revision: prepared.authority.work.revision }, shot_id: prepared.authority.scene.shot_id,
      ...(prepared.authority.utterance_id === undefined ? {} : {utterance_id: prepared.authority.utterance_id}), ...(prepared.authority.presentation === undefined ? {} : { overlay_id: prepared.authority.presentation.overlay.id }), role: prepared.plane.role, content: prepared.plane.content, style: prepared.authority.profile.metadata.ref, font_digests: prepared.plane.font_digests,
      width: capture.width, height: capture.height, bounds: layout.bounds, safe_area: prepared.plane.safe_area, raster_digest: capture.raster.digest,
    });
    let measurementRef: ResourceRef;
    if (originalPlane) {
      if (!originalPlane.text || originalPlane.text.measurement_ref.task_id !== prepared.authority.budget.task_id ||
          !same(originalPlane.text.measurement, measurement) || !same(compositionTextMeasurementSchema.parse(await this.#json(originalPlane.text.measurement_ref, signal)), measurement)) throw Error("Original style measurement differs");
      measurementRef = originalPlane.text.measurement_ref;
    } else measurementRef = await this.#options.resources.putJson(prepared.authority.budget.task_id, measurement, signal);
    const plane = compositionRasterPlaneSchema.parse({ kind: "raster", id: prepared.intent.plane_id, artifact: capture.raster, revision: 0, ...prepared.authority.timing, coordinate_space: "scene", text: { measurement_ref: measurementRef, measurement } });
    if (originalPlane && !same(originalPlane, plane)) throw Error("Original style plane differs");
    signal.throwIfAborted();
    return { status: "ready", plane, record: records[0]!, host_receipt_ref: attempt.terminal, request_ref: attempt.request };
  }

  async #json(reference: ResourceRef, signal: AbortSignal): Promise<unknown> {
    const resolved = await this.#options.resources.resolve(reference, signal);
    if (resolved.mediaType !== "application/json" || !same(resolved.reference, reference)) throw new Error("Style evidence is not the original JSON resource");
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(resolved.bytes));
  }
}
