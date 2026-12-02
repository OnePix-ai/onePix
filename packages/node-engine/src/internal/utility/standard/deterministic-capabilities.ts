import { createHash } from "node:crypto";

import { PNG } from "pngjs";

import type { ArtifactStore } from "@onepix/application";
import {
  artifactRefSchema,
  relativeArtifactPathSchema,
  type ArtifactRef,
} from "@onepix/domain";
import {
  imageGenerationRequestSchema,
  ProviderOperationError,
  textGenerationRequestSchema,
  textGenerationResultSchema,
  videoGenerationRequestSchema,
  workflowCancelRequestSchema,
  workflowCollectRequestSchema,
  workflowExecutionResultSchema,
  workflowSubmissionSchema,
  workflowSubmitRequestSchema,
  type ImageGenerationPort,
  type TextGenerationPort,
  type VideoGenerationPort,
  type WorkflowExecutionPort,
  type WorkflowSubmitRequest,
} from "@onepix/model-ports";

import type {
  UtilityStandardCapabilityRegistration,
} from "./visual-service.js";
import type {
  StandardArtifactManifestRegistry,
} from "./media-service.js";

const adapter = Object.freeze({ id: "deterministic", version: "1.0.0" });
export const deterministicProviderProfileId =
  "provider_profile_00000000000000000000000000";
const deterministicImageAliasProfileId =
  "provider_profile_00000000000000000000000001";
const deterministicVideoAliasProfileId =
  "provider_profile_00000000000000000000000002";

export interface DeterministicStandardCapabilityDependencies {
  readonly artifactManifest: StandardArtifactManifestRegistry;
  readonly artifactStore: ArtifactStore;
  readonly ids: {
    nextArtifactId(): string;
    nextExternalTaskRef(): string;
  };
  readonly onCall?: ((operation: string) => void) | undefined;
  readonly videoBytes: Uint8Array;
  readonly videoDurationSeconds?: number | undefined;
}

export interface DeterministicStandardCapabilities {
  readonly registrations: readonly UtilityStandardCapabilityRegistration[];
  readonly text: TextGenerationPort;
}

export function createDeterministicStandardCapabilities(
  dependencies: DeterministicStandardCapabilityDependencies,
): DeterministicStandardCapabilities {
  const image = new DeterministicImagePort(dependencies);
  const video = new DeterministicVideoPort(dependencies);
  const workflow = new DeterministicWorkflowPort(
    dependencies,
    image,
    video,
  );
  const registration = (
    mediaKind: "image" | "video",
    workflowId: string,
    workflowAdapter: { readonly id: string; readonly version: string } = adapter,
    providerId = workflowAdapter.id,
    runningHubEligible = false,
  ): UtilityStandardCapabilityRegistration => ({
    descriptor: {
      adapter: workflowAdapter,
      execution: "workflow",
      media_kind: mediaKind,
      registry_identity: workflowId,
      runninghub_eligible: runningHubEligible,
      selection: {
        model_id: "fixture",
        profile_id: deterministicProviderProfileId,
        provider_id: providerId,
        workflow_id: workflowId,
      },
      supports_cancel: true,
    },
    profile_id: deterministicProviderProfileId,
    workflow,
    workflow_identity: {
      adapter: workflowAdapter,
      profile_id: deterministicProviderProfileId,
      snapshot_id: `provider_snapshot_${"0".repeat(64)}`,
      workflow_digest: createHash("sha256").update(workflowId).digest("hex"),
    },
  });
  const registrations: UtilityStandardCapabilityRegistration[] = [
      {
        descriptor: {
          adapter,
          execution: "direct",
          media_kind: "image",
          registry_identity: null,
          runninghub_eligible: false,
          selection: {
            model_id: "fixture",
            profile_id: deterministicProviderProfileId,
            provider_id: "deterministic",
          },
          supports_cancel: false,
        },
        image,
        profile_id: deterministicProviderProfileId,
      },
      {
        descriptor: {
          adapter,
          execution: "direct",
          media_kind: "video",
          registry_identity: null,
          runninghub_eligible: false,
          selection: {
            model_id: "fixture",
            profile_id: deterministicProviderProfileId,
            provider_id: "deterministic",
          },
          supports_cancel: false,
        },
        profile_id: deterministicProviderProfileId,
        video,
      },
      {
        descriptor: {
          adapter,
          execution: "direct",
          media_kind: "image",
          registry_identity: null,
          runninghub_eligible: false,
          selection: {
            model_id: "wan2.7-image",
            profile_id: deterministicImageAliasProfileId,
            provider_id: "dashscope",
          },
          supports_cancel: false,
        },
        image,
        profile_id: deterministicImageAliasProfileId,
      },
      {
        descriptor: {
          adapter,
          execution: "direct",
          media_kind: "video",
          registry_identity: null,
          runninghub_eligible: false,
          selection: {
            model_id: "wan2.7-r2v-2026-06-12",
            profile_id: deterministicVideoAliasProfileId,
            provider_id: "dashscope",
          },
          supports_cancel: false,
        },
        profile_id: deterministicVideoAliasProfileId,
        video,
      },
      registration("image", "workflow.image.default"),
      registration("video", "workflow.video.default"),
      registration(
        "image",
        "workflow.image.runninghub",
        { id: "runninghub", version: "1.0.0" },
        "runninghub",
        true,
      ),
    ];
  return Object.freeze({
    registrations: Object.freeze(registrations),
    text: new DeterministicTextPort(dependencies),
  });
}

class DeterministicTextPort implements TextGenerationPort {
  readonly #delayedSources = new Set<string>();
  readonly #dependencies: DeterministicStandardCapabilityDependencies;
  readonly #failureAttempts = new Map<string, number>();

  constructor(dependencies: DeterministicStandardCapabilityDependencies) {
    this.#dependencies = dependencies;
  }

  async generate(
    requestValue: Parameters<TextGenerationPort["generate"]>[0],
    signal: AbortSignal,
  ) {
    const request = textGenerationRequestSchema.parse(requestValue);
    this.#dependencies.onCall?.("text.generate");
    const protocol = request.prompt.startsWith("Return valid JSON only.\n")
      ? request.prompt.slice("Return valid JSON only.\n".length)
      : request.prompt;
    const operationSeparator = protocol.indexOf("\n");
    const inputSeparator = protocol.indexOf("\nINPUT\n");
    if (operationSeparator <= 0 || inputSeparator <= operationSeparator) {
      throw new TypeError("Deterministic text prompt is invalid");
    }
    const operation = protocol.slice(0, operationSeparator);
    const input = JSON.parse(protocol.slice(inputSeparator + "\nINPUT\n".length)) as Record<
      string,
      unknown
    >;
    const source = String(input.source_text ?? "");
    if (source.includes("[onepix-fixture-fail-until-resume]")) {
      const attempt = (this.#failureAttempts.get(source) ?? 0) + 1;
      this.#failureAttempts.set(source, attempt);
      if (attempt <= 3) {
        throw deterministicTextFailure(
          request,
          "UPSTREAM_UNAVAILABLE",
          true,
        );
      }
    }
    if (
      source.includes("[onepix-fixture-delay-once]") &&
      !this.#delayedSources.has(source)
    ) {
      this.#delayedSources.add(source);
      try {
        await cancellableDelay(1_500, signal);
      } catch (error) {
        if (signal.aborted) {
          throw deterministicTextFailure(request, "CANCELLED", false);
        }
        throw error;
      }
    }
    if (signal.aborted) {
      throw deterministicTextFailure(request, "CANCELLED", false);
    }
    let response: unknown;
    if (operation === "STANDARD_NARRATIONS_V1") {
      const count = Number(input.n_scenes);
      response = Array.from({ length: count }, (_, index) =>
        `Deterministic narration ${index + 1}.`
      );
    } else if (operation === "STANDARD_TITLE_V1") {
      const source = String(input.source_text ?? "onePix");
      response = [...source.trim()].slice(0, 15).join("") || "onePix";
    } else if (operation === "STANDARD_VISUAL_PROMPTS_V1") {
      const narrations = Array.isArray(input.narrations)
        ? input.narrations
        : [];
      const minimum = Number(input.min_words);
      response = narrations.map((_, index) =>
        Array.from(
          { length: Math.max(1, minimum) },
          (__, word) => `scene${index + 1}word${word + 1}`,
        ).join(" ")
      );
    } else {
      throw new TypeError("Unknown deterministic text operation");
    }
    return textGenerationResultSchema.parse({
      adapter,
      diagnostics: [],
      response,
      response_format: request.response_format,
    });
  }
}

function deterministicTextFailure(
  request: Parameters<TextGenerationPort["generate"]>[0],
  code: "CANCELLED" | "UPSTREAM_UNAVAILABLE",
  retryable: boolean,
): ProviderOperationError {
  return new ProviderOperationError({
    adapter,
    code,
    correlation_id: request.correlation_id,
    detail: "Deterministic text generation failed",
    model_id: request.selection.model_id,
    phase: code === "CANCELLED" ? "cancel" : "submit",
    provider_id: request.selection.provider_id,
    retryable,
  });
}

class DeterministicImagePort implements ImageGenerationPort {
  readonly #dependencies: DeterministicStandardCapabilityDependencies;

  constructor(dependencies: DeterministicStandardCapabilityDependencies) {
    this.#dependencies = dependencies;
  }

  async generate(
    requestValue: Parameters<ImageGenerationPort["generate"]>[0],
    signal: AbortSignal,
  ) {
    const request = imageGenerationRequestSchema.parse(requestValue);
    this.#dependencies.onCall?.("image.generate");
    throwIfAborted(signal);
    const png = new PNG({ height: request.height, width: request.width });
    const seed = createHash("sha256").update(request.prompt).digest();
    for (let offset = 0; offset < png.data.length; offset += 4) {
      png.data[offset] = seed[0]!;
      png.data[offset + 1] = seed[1]!;
      png.data[offset + 2] = seed[2]!;
      png.data[offset + 3] = 0xff;
    }
    const bytes = new Uint8Array(PNG.sync.write(png));
    const artifact = await publish(
      this.#dependencies,
      request.task_id,
      "image",
      "png",
      bytes,
      request.correlation_id,
    );
    throwIfAborted(signal);
    return {
      adapter,
      artifact,
      diagnostics: [],
      height: request.height,
      mime_type: "image/png" as const,
      task_id: request.task_id,
      width: request.width,
    };
  }
}

class DeterministicVideoPort implements VideoGenerationPort {
  readonly #dependencies: DeterministicStandardCapabilityDependencies;

  constructor(dependencies: DeterministicStandardCapabilityDependencies) {
    this.#dependencies = dependencies;
  }

  async generate(
    requestValue: Parameters<VideoGenerationPort["generate"]>[0],
    signal: AbortSignal,
  ) {
    const request = videoGenerationRequestSchema.parse(requestValue);
    this.#dependencies.onCall?.("video.generate");
    throwIfAborted(signal);
    const artifact = await publish(
      this.#dependencies,
      request.task_id,
      "video",
      "mp4",
      new Uint8Array(this.#dependencies.videoBytes),
      request.correlation_id,
    );
    throwIfAborted(signal);
    return {
      adapter,
      artifact,
      diagnostics: [],
      duration_seconds: this.#dependencies.videoDurationSeconds ?? 1,
      height: request.height,
      mime_type: "video/mp4" as const,
      task_id: request.task_id,
      width: request.width,
    };
  }
}

class DeterministicWorkflowPort implements WorkflowExecutionPort {
  readonly #dependencies: DeterministicStandardCapabilityDependencies;
  readonly #image: DeterministicImagePort;
  readonly #requests = new Map<string, WorkflowSubmitRequest>();
  readonly #video: DeterministicVideoPort;

  constructor(
    dependencies: DeterministicStandardCapabilityDependencies,
    image: DeterministicImagePort,
    video: DeterministicVideoPort,
  ) {
    this.#dependencies = dependencies;
    this.#image = image;
    this.#video = video;
  }

  async submit(
    requestValue: WorkflowSubmitRequest,
    signal: AbortSignal,
  ) {
    const request = workflowSubmitRequestSchema.parse(requestValue);
    this.#dependencies.onCall?.("workflow.submit");
    throwIfAborted(signal);
    const externalRef = this.#dependencies.ids.nextExternalTaskRef();
    this.#requests.set(externalRef, request);
    return workflowSubmissionSchema.parse({
      adapter: workflowAdapter(request),
      external_task_ref: externalRef,
      schema_version: 1,
      submitted_at: "2026-07-26T00:00:00.000Z",
    });
  }

  async collect(
    requestValue: Parameters<WorkflowExecutionPort["collect"]>[0],
    signal: AbortSignal,
  ) {
    const request = workflowCollectRequestSchema.parse(requestValue);
    this.#dependencies.onCall?.("workflow.collect");
    throwIfAborted(signal);
    const submitted = this.#requests.get(request.external_task_ref);
    if (
      submitted === undefined ||
      submitted.task_id !== request.task_id ||
      submitted.selection.profile_id !== request.profile_id ||
      submitted.correlation_id !== request.correlation_id
    ) {
      throw new TypeError("Deterministic workflow correlation failed");
    }
    const operation = submitted.parameters.operation;
    let artifact: ArtifactRef;
    if (operation === "image") {
      const result = await this.#image.generate({
        correlation_id: submitted.correlation_id,
        height: Number(submitted.parameters.height),
        inputs: [],
        parameters: submitted.parameters,
        prompt: String(submitted.parameters.prompt),
        selection: submitted.selection,
        task_id: submitted.task_id,
        width: Number(submitted.parameters.width),
      }, signal);
      artifact = result.artifact;
    } else if (operation === "video") {
      const result = await this.#video.generate({
        correlation_id: submitted.correlation_id,
        height: Number(submitted.parameters.height),
        inputs: [],
        parameters: submitted.parameters,
        prompt: String(submitted.parameters.prompt),
        selection: submitted.selection,
        task_id: submitted.task_id,
        width: Number(submitted.parameters.width),
      }, signal);
      artifact = result.artifact;
    } else {
      throw new TypeError("Unsupported deterministic workflow operation");
    }
    return workflowExecutionResultSchema.parse({
      adapter: workflowAdapter(submitted),
      artifacts: [artifact],
      diagnostics: [],
      external_task_ref: request.external_task_ref,
      task_id: request.task_id,
    });
  }

  async cancel(
    requestValue: Parameters<WorkflowExecutionPort["cancel"]>[0],
    signal: AbortSignal,
  ): Promise<void> {
    const request = workflowCancelRequestSchema.parse(requestValue);
    this.#dependencies.onCall?.("workflow.cancel");
    throwIfAborted(signal);
    this.#requests.delete(request.external_task_ref);
  }
}

async function publish(
  dependencies: DeterministicStandardCapabilityDependencies,
  taskId: string,
  kind: "image" | "video",
  extension: "mp4" | "png",
  inputBytes: Uint8Array,
  correlationId: string,
): Promise<ArtifactRef> {
  const bytes = new Uint8Array(inputBytes);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const path = relativeArtifactPathSchema.parse(
    `generated/${kind}/${correlationId.slice("correlation_".length)}-${sha256}.${extension}`,
  );
  const record = await dependencies.artifactStore.put({
    bytes,
    kind,
    path,
    task_id: taskId,
  });
  if (
    record.kind !== kind ||
    record.path !== path ||
    record.sha256 !== sha256 ||
    record.size !== bytes.byteLength ||
    record.task_id !== taskId
  ) {
    throw new TypeError("Deterministic artifact publication failed");
  }
  const artifact = artifactRefSchema.parse({
    digest: record.sha256,
    id: dependencies.ids.nextArtifactId(),
    kind,
    schema_version: 1,
    task_id: taskId,
  });
  dependencies.artifactManifest.bind(artifact, record);
  return artifact;
}

function workflowAdapter(request: WorkflowSubmitRequest) {
  return request.selection.provider_id === "runninghub"
    ? { id: "runninghub", version: "1.0.0" }
    : adapter;
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw signal.reason instanceof Error
      ? signal.reason
      : new DOMException("Operation cancelled", "AbortError");
  }
}

function cancellableDelay(delayMs: number, signal: AbortSignal): Promise<void> {
  throwIfAborted(signal);
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    const onAbort = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      reject(
        signal.reason instanceof Error
          ? signal.reason
          : new DOMException("Operation cancelled", "AbortError"),
      );
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
