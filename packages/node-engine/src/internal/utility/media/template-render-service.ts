import { createHash } from "node:crypto";
import { extname } from "node:path";

import type {
  ArtifactStore,
  RenderUseCaseRequest,
} from "@onepix/application";
import {
  previewCreateInputSchema,
  renderRequestedPayloadSchema,
  type RenderGrantContent,
} from "@onepix/contracts";
import {
  artifactRecordSchema,
  artifactRefSchema,
  resourceRefSchema,
  taskIdSchema,
  type ArtifactRef,
  type ResourceRef,
} from "@onepix/domain";
import {
  mediaLimits,
  parseRenderTextMeasurements,
  renderBundleIdentitySchema,
  renderCanvasSchema,
  renderGrantReferenceSchema,
  renderRequestSchema,
  renderResultSchema,
  renderTextFieldsSchema,
  type RenderRequest,
  type RenderTextMeasurement,
} from "@onepix/media";
import { inspectPng } from "@onepix/media/node";
import {
  parseTemplateManifest,
  validateTemplateParameters,
} from "@onepix/resources";
import { z } from "zod";

import type { UtilityRenderBridgePort } from "./preview-service.js";

const frameRenderIntentSchema = z
  .object({
    bundle: renderBundleIdentitySchema,
    expected_canvas: renderCanvasSchema,
    parameters: z.record(z.string(), z.json()),
    measure_text: renderTextFieldsSchema.optional(),
    resource_grants: z.record(z.string(), renderGrantReferenceSchema),
    task_id: taskIdSchema,
  })
  .strict();

export interface VerifiedTemplateRender {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly digest: string;
  readonly has_alpha: boolean;
  readonly height: number;
  readonly width: number;
  readonly text_measurements?: readonly RenderTextMeasurement[];
  readonly render_receipt?: {
    readonly request_id: string;
    readonly correlation_id: string;
    readonly task_id: string;
    readonly bundle: RenderUseCaseRequest["bundle"];
    readonly png_sha256: string;
    readonly renderer_id: "onepix.native-canvas" | "onepix.render-window";
    readonly renderer_version: "1";
  };
}

export interface ResolvedRenderGrant {
  readonly digest: string;
  readonly mediaType: string;
  readonly protocol: "media" | "resource";
  readonly size: number;
  readonly target: string;
}

export interface TemplateRenderServiceDependencies {
  readonly artifactStore?: Pick<ArtifactStore, "list"> | undefined;
  readonly bridge: UtilityRenderBridgePort;
  readonly bundleLoader: {
    load(
      id: string,
      version: string,
      digest: string,
      signal?: AbortSignal,
    ): Promise<{ readonly manifest: unknown }>;
  };
  readonly ids: {
    nextCorrelationId(): string;
    nextRenderRequestId(): string;
  };
  readonly resourceResolver?: {
    resolve(
      resource: ResourceRef,
      signal: AbortSignal,
    ): Promise<ResolvedRenderGrant>;
  } | undefined;
}

type RenderIntent = {
  readonly bundle: RenderUseCaseRequest["bundle"];
  readonly expected_canvas: RenderUseCaseRequest["expected_canvas"];
  readonly parameters: RenderUseCaseRequest["parameters"];
  readonly measure_text?: RenderUseCaseRequest["measure_text"];
  readonly resource_grants: RenderUseCaseRequest["resource_grants"];
  readonly task_id: RenderUseCaseRequest["task_id"];
};

export interface PreparedTemplateRenderOperation {
  readonly input: RenderUseCaseRequest;
  readonly signal: AbortSignal;
}

export interface TemplateRenderAttemptHooks {
  /** Persist the original request and reserve its bounded attempt before renderer dispatch. */
  beforeDispatch(request: RenderRequest, signal: AbortSignal): Promise<void>;
  /** Persist verified bytes and their original request binding; failure must remain recoverable. */
  afterVerified(request: RenderRequest, result: VerifiedTemplateRender, signal: AbortSignal): Promise<void>;
}

const preparedOperationSnapshots = new WeakMap<
  AbortSignal,
  RenderUseCaseRequest
>();

export class TemplateRenderService {
  readonly #dependencies: TemplateRenderServiceDependencies;

  constructor(dependencies: TemplateRenderServiceDependencies) {
    this.#dependencies = dependencies;
  }

  async execute(
    input: RenderUseCaseRequest,
    signal: AbortSignal,
    prepared = false,
    hooks?: TemplateRenderAttemptHooks,
  ): Promise<VerifiedTemplateRender> {
    const lifecycle = hooks === undefined ? undefined : {
      beforeDispatch: hooks.beforeDispatch.bind(hooks),
      afterVerified: hooks.afterVerified.bind(hooks),
    };
    const operation =
      prepared && preparedOperationSnapshots.get(signal) === input
      ? { input, signal }
      : prepareTemplateRenderOperation(input, signal);
    const snapshot = operation.input;
    const budget = snapshot.budget;
    const operationSignal = operation.signal;
    const intent = snapshot;
    throwIfAborted(operationSignal);
    const loaded = await this.#dependencies.bundleLoader.load(
      intent.bundle.id,
      intent.bundle.version,
      intent.bundle.digest,
      operationSignal,
    );
    throwIfAborted(operationSignal);
    const manifest = parseTemplateManifest(loaded.manifest);
    if (
      manifest.id !== intent.bundle.id ||
      manifest.version !== intent.bundle.version ||
      manifest.digest !== intent.bundle.digest ||
      manifest.canvas.dpr !== 1 ||
      manifest.canvas.width !== intent.expected_canvas.width ||
      manifest.canvas.height !== intent.expected_canvas.height
    ) {
      throw new TypeError("Preview bundle does not match the request");
    }
    const parameters = validateTemplateParameters(
      manifest.parameters,
      intent.parameters,
    );
    const resources: RenderGrantContent[] = [];
    const media: RenderGrantContent[] = [];
    const grantedReferences = new Map<
      string,
      {
        readonly content: RenderGrantContent;
        readonly protocol: "media" | "resource";
      }
    >();
    const resolvedTargets = new Map<string, ResolvedRenderGrant>();
    for (const [field, reference] of Object.entries(
      intent.resource_grants,
    ).sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0
    )) {
      if (Object.prototype.hasOwnProperty.call(parameters, field)) {
        throw new TypeError("Preview field bindings are ambiguous");
      }
      throwIfAborted(operationSignal);
      const identity = renderGrantIdentity(reference);
      let resolved = resolvedTargets.get(identity);
      if (resolved === undefined) {
        resolved = await this.#resolveGrant(
          reference,
          intent.task_id,
          operationSignal,
        );
        throwIfAborted(operationSignal);
        resolvedTargets.set(identity, resolved);
      }
      if (
        resolved.digest !== reference.digest ||
        resolved.target !== reference.id
      ) {
        throw new TypeError("Preview resource resolution is invalid");
      }
      const content: RenderGrantContent = {
        digest: resolved.digest,
        media_type: resolved.mediaType,
        size: resolved.size,
        target: resolved.target,
      };
      const granted = grantedReferences.get(identity);
      if (granted !== undefined) {
        if (
          granted.protocol !== resolved.protocol ||
          granted.content.media_type !== content.media_type ||
          granted.content.size !== content.size
        ) {
          throw new TypeError("Preview resource resolution is inconsistent");
        }
        continue;
      }
      grantedReferences.set(identity, {
        content,
        protocol: resolved.protocol,
      });
      (resolved.protocol === "media" ? media : resources).push(content);
    }
    const request = renderRequestSchema.parse({
      bundle: intent.bundle,
      correlation_id: this.#dependencies.ids.nextCorrelationId(),
      expected_canvas: intent.expected_canvas,
      max_png_bytes: budget.max_bytes,
      parameters,
      ...(intent.measure_text === undefined ? {} : { measure_text: intent.measure_text }),
      purpose: snapshot.purpose,
      request_id: this.#dependencies.ids.nextRenderRequestId(),
      resource_grants: intent.resource_grants,
      schema_version: 1,
      task_id: intent.task_id,
      timeout_ms: Math.min(budget.max_duration_ms, budget.timeout_ms),
    });
    const payload = renderRequestedPayloadSchema.parse({
      grant_scope: {
        bundle: intent.bundle,
        media,
        purpose: snapshot.purpose,
        resources,
        task_id: intent.task_id,
      },
      request,
    });
    throwIfAborted(operationSignal);
    await lifecycle?.beforeDispatch(structuredClone(request), operationSignal);
    throwIfAborted(operationSignal);
    const result = renderResultSchema.parse(
      await this.#dependencies.bridge.render(payload, operationSignal),
    );
    throwIfAborted(operationSignal);
    if (
      result.correlation_id !== request.correlation_id ||
      result.task_id !== request.task_id ||
      result.width !== request.expected_canvas.width ||
      result.height !== request.expected_canvas.height ||
      result.png.byteLength > request.max_png_bytes ||
      result.render_duration_ms > budget.max_duration_ms
    ) {
      throw new TypeError("Preview render result is invalid");
    }
    const measurements = parseRenderTextMeasurements(request, result.text_measurements);
    const bytes = new Uint8Array(result.png.byteLength);
    bytes.set(new Uint8Array(result.png));
    const inspection = inspectPng(bytes, {
      height: request.expected_canvas.height,
      maxBytes: request.max_png_bytes,
      width: request.expected_canvas.width,
    });
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (
      result.png_sha256 !== digest ||
      result.has_alpha !== inspection.hasAlpha
    ) {
      throw new TypeError("Preview PNG verification failed");
    }
    throwIfAborted(operationSignal);
    const verified: VerifiedTemplateRender = {
      bytes,
      digest,
      has_alpha: inspection.hasAlpha,
      ...(measurements === undefined ? {} : {
        text_measurements: measurements,
        render_receipt: {
          request_id: request.request_id,
          correlation_id: request.correlation_id,
          task_id: request.task_id,
          bundle: structuredClone(request.bundle),
          png_sha256: digest,
          renderer_id: "onepix.native-canvas" as const,
          renderer_version: "1" as const,
        },
      }),
      height: request.expected_canvas.height,
      width: request.expected_canvas.width,
    };
    await lifecycle?.afterVerified(structuredClone(request), structuredClone(verified), operationSignal);
    throwIfAborted(operationSignal);
    return verified;
  }

  async #resolveGrant(
    reference: ArtifactRef | ResourceRef,
    taskId: string,
    signal: AbortSignal,
  ): Promise<ResolvedRenderGrant> {
    if ("kind" in reference) {
      const artifact = artifactRefSchema.parse(reference);
      if (artifact.task_id !== taskId) {
        throw new TypeError("Render grant ownership mismatch");
      }
      const store = this.#dependencies.artifactStore;
      if (store === undefined) {
        throw new TypeError("Artifact manifest service is unavailable");
      }
      throwIfAborted(signal);
      const listing = store.list(artifact.task_id);
      const records = (await awaitAbortable(listing, signal)).map((record) =>
        artifactRecordSchema.parse(record)
      );
      throwIfAborted(signal);
      const matches = records.filter(
        (record) =>
          record.task_id === artifact.task_id &&
          record.kind === artifact.kind &&
          record.sha256 === artifact.digest,
      );
      if (matches.length !== 1) {
        throw new TypeError("Artifact grant resolution is invalid");
      }
      const record = matches[0]!;
      return {
        digest: artifact.digest,
        mediaType: artifactMediaType(record.path, artifact.kind),
        protocol: "media",
        size: record.size,
        target: artifact.id,
      };
    }
    const resource = resourceRefSchema.parse(reference);
    if (resource.task_id !== taskId) {
      throw new TypeError("Render grant ownership mismatch");
    }
    const resolver = this.#dependencies.resourceResolver;
    if (resolver === undefined) {
      throw new TypeError("Resource resolver service is unavailable");
    }
    return resolver.resolve(resource, signal);
  }
}

export function preparePreviewRenderOperation(
  input: RenderUseCaseRequest,
  signal: AbortSignal,
): PreparedTemplateRenderOperation {
  if (input.purpose !== "preview") {
    throw new TypeError("PreviewService accepts preview renders only");
  }
  const budget = parseRenderBudget(input.budget);
  const intent = previewCreateInputSchema.parse(renderIntentValue(input));
  return createPreparedOperation({ ...intent, budget, purpose: "preview" }, signal);
}

export function prepareFrameRenderOperation(
  input: RenderUseCaseRequest,
  signal: AbortSignal,
): PreparedTemplateRenderOperation {
  if (input.purpose !== "frame") {
    throw new TypeError("FrameRenderService accepts frame renders only");
  }
  const budget = parseRenderBudget(input.budget);
  const intent = frameRenderIntentSchema.parse(renderIntentValue(input));
  return createPreparedOperation({ ...intent, budget, purpose: "frame" }, signal);
}

function prepareTemplateRenderOperation(
  input: RenderUseCaseRequest,
  signal: AbortSignal,
): PreparedTemplateRenderOperation {
  if (input.purpose === "preview") {
    return preparePreviewRenderOperation(input, signal);
  }
  if (input.purpose === "frame") {
    return prepareFrameRenderOperation(input, signal);
  }
  throw new TypeError("Render purpose is invalid");
}

function createPreparedOperation(
  input: RenderUseCaseRequest,
  signal: AbortSignal,
): PreparedTemplateRenderOperation {
  const { budget, ...intent } = input;
  renderRequestSchema.parse({
    ...intent,
    correlation_id: "correlation_00000000000000000000000000",
    max_png_bytes: budget.max_bytes,
    request_id: "render_00000000000000000000000000",
    schema_version: 1,
    timeout_ms: Math.min(budget.max_duration_ms, budget.timeout_ms),
  });
  const snapshot = deepFreeze(input);
  const operationSignal = AbortSignal.any([
    signal,
    AbortSignal.timeout(snapshot.budget.timeout_ms),
  ]);
  preparedOperationSnapshots.set(operationSignal, snapshot);
  return Object.freeze({
    input: snapshot,
    signal: operationSignal,
  });
}

function renderIntentValue(input: RenderUseCaseRequest): RenderIntent {
  const value = {
    bundle: input.bundle,
    expected_canvas: input.expected_canvas,
    parameters: input.parameters,
    ...(input.measure_text === undefined ? {} : { measure_text: [...input.measure_text] }),
    resource_grants: input.resource_grants,
    task_id: input.task_id,
  };
  return value;
}

function parseRenderBudget(
  budget: RenderUseCaseRequest["budget"],
): RenderUseCaseRequest["budget"] {
  if (
    !Number.isSafeInteger(budget.max_bytes) ||
    budget.max_bytes <= 0 ||
    budget.max_bytes > mediaLimits.maxPngBytes ||
    !Number.isSafeInteger(budget.max_duration_ms) ||
    budget.max_duration_ms <= 0 ||
    budget.max_duration_ms > mediaLimits.maxRenderTimeoutMs ||
    !Number.isSafeInteger(budget.timeout_ms) ||
    budget.timeout_ms <= 0 ||
    budget.timeout_ms > mediaLimits.maxRenderTimeoutMs
  ) {
    throw new TypeError("Preview budget is invalid");
  }
  return Object.freeze({ ...budget });
}

function artifactMediaType(path: string, kind: ArtifactRef["kind"]): string {
  const extension = extname(path).toLowerCase();
  const mediaType = new Map<string, readonly [ArtifactRef["kind"], string]>([
    [".jpeg", ["image", "image/jpeg"]],
    [".jpg", ["image", "image/jpeg"]],
    [".gif", ["image", "image/gif"]],
    [".mp3", ["audio", "audio/mpeg"]],
    [".mp4", ["video", "video/mp4"]],
    [".mov", ["video", "video/quicktime"]],
    [".avi", ["video", "video/x-msvideo"]],
    [".mkv", ["video", "video/x-matroska"]],
    [".ogg", ["audio", "audio/ogg"]],
    [".png", ["image", "image/png"]],
    [".wav", ["audio", "audio/wav"]],
    [".webm", ["video", "video/webm"]],
    [".webp", ["image", "image/webp"]],
  ]).get(extension);
  if (mediaType === undefined || mediaType[0] !== kind) {
    throw new TypeError("Artifact grant media type is invalid");
  }
  return mediaType[1];
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason instanceof Error
    ? signal.reason
    : new DOMException("Preview was cancelled", "AbortError");
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw abortReason(signal);
  }
}

function renderGrantIdentity(reference: ArtifactRef | ResourceRef): string {
  return "kind" in reference
    ? `artifact:${reference.schema_version}:${reference.task_id}:${reference.id}:${reference.digest}:${reference.kind}`
    : `resource:${reference.schema_version}:${reference.task_id}:${reference.id}:${reference.digest}`;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) {
      deepFreeze(nested);
    }
    Object.freeze(value);
  }
  return value;
}

function awaitAbortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  throwIfAborted(signal);
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const onAbort = (): void => {
      if (!settled) {
        settled = true;
        reject(abortReason(signal));
      }
    };
    signal.addEventListener("abort", onAbort, { once: true });
    void promise.then(
      (value) => {
        if (settled) {
          return;
        }
        settled = true;
        signal.removeEventListener("abort", onAbort);
        try {
          throwIfAborted(signal);
          resolve(value);
        } catch (error) {
          reject(error);
        }
      },
      (error) => {
        if (settled) {
          return;
        }
        settled = true;
        signal.removeEventListener("abort", onAbort);
        reject(signal.aborted ? abortReason(signal) : error);
      },
    );
  });
}
