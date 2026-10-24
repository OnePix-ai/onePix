import { createHash } from "node:crypto";

import { z } from "zod";
import { describe, expect, it, vi } from "vitest";

import type {
  ArtifactPutRequest,
  ArtifactStore,
  Clock,
  PipelineDefinition,
  PipelineServices,
  TaskStore,
} from "@onepix/application";
import {
  artifactRecordSchema,
  artifactRefSchema,
  onePixErrorRecordSchema,
  pipelineStages,
  resourceRefSchema,
  type ArtifactRecord,
  type PipelineEventV1,
  type TaskId,
  type TraceEventV1,
} from "@onepix/domain";
import { mediaLimits, type NormalizedProbe } from "@onepix/media";
import type {
  ImageGenerationPort,
  ProviderFailureCode,
  TextGenerationPort,
  WorkflowSubmitRequest,
  WorkflowExecutionPort,
} from "@onepix/model-ports";
import { ProviderOperationError } from "@onepix/model-ports";
import { PipelineRunner } from "@onepix/pipelines";
import { createProviderFailure } from "@onepix/provider-adapters";

import { StandardContentService } from "../src/utility/standard/content-service.js";
import {
  StandardArtifactManifestRegistry,
  StandardMediaService,
} from "../src/utility/standard/media-service.js";
import {
  createUtilityStandardServices,
} from "../src/utility/standard/services.js";
import {
  StandardVisualService,
  UtilityStandardCapabilityRegistry,
  type UtilityStandardCapabilityRegistration,
} from "../src/utility/standard/visual-service.js";

const taskId = "task_01k00000000000000000000000" as TaskId;
const otherTaskId = "task_01k00000000000000000000001" as TaskId;
const fixedNow = "2026-07-26T00:00:00.000Z";
const clock: Clock = { now: () => new Date(fixedNow) };
const directSelection = {
  model_id: "model",
  profile_id: "provider_profile_01j00000000000000000000000",
  provider_id: "provider",
} as const;
const directDescriptorSelection = {
  model_id: directSelection.model_id,
  profile_id: directSelection.profile_id,
  provider_id: directSelection.provider_id,
} as const;
const workflowSelection = {
  model_id: "model",
  profile_id: "provider_profile_01j00000000000000000000001",
  provider_id: "provider",
  workflow_id: "workflow.image.review",
} as const;
const workflowDescriptorSelection = {
  model_id: workflowSelection.model_id,
  profile_id: workflowSelection.profile_id,
  provider_id: workflowSelection.provider_id,
  workflow_id: workflowSelection.workflow_id,
} as const;
const probe: NormalizedProbe = {
  format: { duration: 1, format_name: "mov,mp4" },
  streams: [{
    codec_name: "h264",
    codec_type: "video",
    height: 360,
    pixel_format: "yuv420p",
    r_frame_rate: "30/1",
    width: 640,
  }],
};

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, reject, resolve };
}

function memoryArtifacts(initial: readonly ArtifactRecord[] = []) {
  const records = [...initial];
  const bytes = new Map<string, Uint8Array>();
  return {
    records,
    store: {
      async get(ownedTaskId, path) {
        return bytes.get(`${ownedTaskId}:${path}`);
      },
      async list(ownedTaskId) {
        return records.filter((record) => record.task_id === ownedTaskId);
      },
      async put(input: ArtifactPutRequest) {
        const record = artifactRecordSchema.parse({
          created_at: fixedNow,
          kind: input.kind,
          path: input.path,
          schema_version: 1,
          sha256: sha256(input.bytes),
          size: input.bytes.byteLength,
          task_id: input.task_id,
        });
        records.push(record);
        bytes.set(
          `${record.task_id}:${record.path}`,
          new Uint8Array(input.bytes),
        );
        return record;
      },
    } satisfies ArtifactStore,
  };
}

function imageRequest() {
  return {
    correlation_id: "correlation_01k00000000000000000000000",
    height: 32,
    inputs: [],
    parameters: {},
    prompt: "Review fixture.",
    selection: directSelection,
    task_id: taskId,
    width: 32,
  };
}

function workflowRequest(): WorkflowSubmitRequest {
  const request: WorkflowSubmitRequest = {
    artifacts: [],
    correlation_id: "correlation_01k00000000000000000000001",
    parameters: {
      height: 32,
      operation: "image",
      prompt: "Review workflow fixture.",
      width: 32,
    },
    resources: [],
    selection: workflowSelection,
    task_id: taskId,
  };
  return request;
}

function directRegistration(
  image: ImageGenerationPort,
): UtilityStandardCapabilityRegistration {
  return {
    descriptor: {
      adapter: { id: "provider", version: "1.0.0" },
      execution: "direct",
      media_kind: "image",
      registry_identity: null,
      runninghub_eligible: false,
      selection: directDescriptorSelection,
      supports_cancel: false,
    },
    image,
    profile_id: directSelection.profile_id,
  };
}

function workflowRegistration(
  workflow: WorkflowExecutionPort,
): UtilityStandardCapabilityRegistration {
  return {
    descriptor: {
      adapter: { id: "provider", version: "1.0.0" },
      execution: "workflow",
      media_kind: "image",
      registry_identity: workflowSelection.workflow_id,
      runninghub_eligible: false,
      selection: workflowDescriptorSelection,
      supports_cancel: true,
    },
    workflow,
    profile_id: workflowSelection.profile_id,
    workflow_identity: {
      adapter: { id: "provider", version: "1.0.0" },
      profile_id: workflowSelection.profile_id,
      snapshot_id: `provider_snapshot_${"a".repeat(64)}`,
      workflow_digest: "b".repeat(64),
    },
  };
}

function visualService(
  artifactStore: ArtifactStore,
  artifactManifest: StandardArtifactManifestRegistry,
  registration: UtilityStandardCapabilityRegistration,
) {
  return new StandardVisualService({
    artifactManifest,
    artifactStore,
    registry: new UtilityStandardCapabilityRegistry([registration]),
  });
}

function executorThatRequiresInput() {
  return ({
    inputBytes,
  }: Parameters<
    NonNullable<
      ConstructorParameters<typeof StandardMediaService>[0]["createExecutor"]
    >
  >[0]) => ({
    async execute(job: Parameters<
      ReturnType<NonNullable<
        ConstructorParameters<typeof StandardMediaService>[0]["createExecutor"]
      >>["execute"]
    >[0], context: Parameters<
      ReturnType<NonNullable<
        ConstructorParameters<typeof StandardMediaService>[0]["createExecutor"]
      >>["execute"]
    >[1]) {
      if (job.kind !== "probe") throw new TypeError("Expected probe job");
      const bytes = await inputBytes.resolve(job.media, context.signal);
      if (bytes === undefined) throw new TypeError("Media input is unavailable");
      return { kind: "probe" as const, probe };
    },
  });
}

function providerBoundaryRunner(
  content: StandardContentService,
  events: PipelineEventV1[],
  traces: TraceEventV1[],
  signal: AbortSignal = new AbortController().signal,
) {
  type Context = { readonly value: number };
  type Services = PipelineServices & {
    readonly content: StandardContentService;
  };
  const schema = z.object({ value: z.number().int() }).strict();
  const definition: PipelineDefinition<
    { readonly value: number },
    Context,
    Context,
    Services
  > = {
    buildResult: async (context) => context,
    contextSchema: schema,
    createContext: async (input) => input,
    id: "provider-boundary",
    inputSchema: schema,
    outputSchema: schema,
    steps: pipelineStages.map((id, index) => ({
      async execute(context, services, signal) {
        if (index === 0) {
          await services.content.title({
      task_id: "task_standard_original",
            narrations: ["Safe narration."],
            selection: directSelection,
            source_text: "Safe source.",
            strategy: "automatic",
          }, signal);
        }
        return { value: context.value + 1 };
      },
      id,
      retryPolicy: {
        decide: (_error, failedAttempt) =>
          failedAttempt === 1
            ? { delay_ms: 0, retry: true }
            : { retry: false },
      },
      version: "1.0.0",
    })),
    version: "1.0.0",
  };
  const runner = new PipelineRunner({
    checkpointStore: {
      load: async () => undefined,
      remove: async () => undefined,
      save: async () => undefined,
    },
    clock,
    pipelineEventSink: {
      emit: async (event) => void events.push(event),
    },
    requestHasher: { hash: async () => "a".repeat(64) },
    sleeper: { sleep: async () => undefined },
    traceSink: {
      emit: async (trace) => void traces.push(trace),
    },
  });
  return runner.run({
    definition,
    input: { value: 0 },
    services: { content },
    signal,
    taskId,
  });
}

describe("Standard content adversaries", () => {
  it.each(["auto","fast","deep"] as const)("forwards %s reasoning to pipeline text and accepts non-fatal effective metadata",async mode=>{
    const requests:Parameters<TextGenerationPort["generate"]>[0][]=[];
    const service=new StandardContentService({ids:{nextCorrelationId:()=>"correlation_01k00000000000000000000000"},selection:directSelection,reasoning_mode:mode,
      text:{generate:async request=>{requests.push(request);return {adapter:{id:"provider",version:"1.0.0"},diagnostics:[],reasoning_effective:{schema_version:1,mode,effort:"high",effective:"provider-default",fallback:"provider-default"},response:{prompts:["白兔闻花"]},response_format:"json"};}}});
    await expect(service.visualPrompts({task_id:"task_standard_original",category:"image",max_words:4,min_words:2,narrations:["兔子闻花"],selection:directSelection,source_text:"草地上的兔子"},new AbortController().signal)).resolves.toEqual(["白兔闻花"]);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.reasoning).toEqual({schema_version:1,mode,effort:"high"});
  });

  it("defines CJK visual prompt bounds exactly as the pipeline validator", async () => {
    const generate = vi.fn<TextGenerationPort["generate"]>(async () => ({
      adapter: { id: "provider", version: "1.0.0" },
      diagnostics: [],
      response: { prompts: ["白兔闻花"] },
      response_format: "json" as const,
    }));
    const service = new StandardContentService({
      ids: {
        nextCorrelationId: () =>
          "correlation_01k00000000000000000000000",
      },
      selection: directSelection,
      text: { generate },
    });

    await service.visualPrompts({
      task_id: "task_standard_original",
      category: "image",
      max_words: 4,
      min_words: 2,
      narrations: ["小兔子在花园里。"],
      selection: directSelection,
      source_text: "小兔子的一天。",
    }, new AbortController().signal);

    expect(generate.mock.calls[0]?.[0].prompt).toContain(
      "count each Han, Hiragana, Katakana, or Hangul character as one word",
    );
  });

  it("explicitly requests JSON for structured text generation", async () => {
    const generate = vi.fn(async (
      _request: Parameters<TextGenerationPort["generate"]>[0],
    ) => ({
      adapter: { id: "provider", version: "1.0.0" },
      diagnostics: [],
      response: ["A small rabbit waves hello."],
      response_format: "json" as const,
    }));
    const service = new StandardContentService({
      ids: {
        nextCorrelationId: () =>
          "correlation_01k00000000000000000000000",
      },
      selection: directSelection,
      text: { generate },
    });

    await service.narrations({
      task_id: "task_standard_original",
      max_words: 20,
      min_words: 5,
      n_scenes: 1,
      selection: directSelection,
      source_text: "Create a cute rabbit video.",
    }, new AbortController().signal);

    expect(generate.mock.calls[0]?.[0]?.prompt).toContain("Return valid JSON only.");
    expect(generate.mock.calls[0]?.[0]?.prompt).toContain(
      'Return an object with exactly one key named "narrations"',
    );
  });

  it.each([
    ["CONFIG_INVALID", "CONFIG_MISSING", "Text provider is not configured"],
    ["CAPABILITY_UNAVAILABLE", "CONFIG_MISSING", "Text provider is not configured"],
    ["AUTHENTICATION_FAILED", "AUTH_FAILED", "Text provider authentication failed"],
    ["PERMISSION_DENIED", "PROVIDER_REJECTED", "Text provider rejected the request"],
    ["QUOTA_EXCEEDED", "PROVIDER_REJECTED", "Text provider rejected the request"],
    ["RATE_LIMITED", "PROVIDER_RATE_LIMITED", "Text provider rate limit exceeded"],
    ["NETWORK_UNAVAILABLE", "PROVIDER_TRANSIENT", "Text provider is temporarily unavailable"],
    ["TIMEOUT", "PROVIDER_TRANSIENT", "Text provider is temporarily unavailable"],
    ["UPSTREAM_UNAVAILABLE", "PROVIDER_TRANSIENT", "Text provider is temporarily unavailable"],
    ["UPSTREAM_REJECTED", "PROVIDER_REJECTED", "Text provider rejected the request"],
    ["SUBMISSION_UNKNOWN", "PROVIDER_REJECTED", "Text provider rejected the request"],
    ["OUTPUT_INVALID", "PROVIDER_REJECTED", "Text provider returned invalid output"],
    ["OUTPUT_REJECTED", "PROVIDER_REJECTED", "Text provider rejected the request"],
    ["DOWNLOAD_FAILED", "PROVIDER_TRANSIENT", "Text provider is temporarily unavailable"],
    ["CANCELLED", "TASK_CANCELLED", "Task cancelled"],
  ] as const)(
    "maps %s to an exact safe %s record and preserves Provider retryability",
    async (providerCode, onePixCode, message) => {
      const leaked = [
        "sk-proj-provider-secret",
        "https://upstream.example/private",
        "/Users/private/provider.json",
        "raw upstream body",
        "private prompt",
        "private response",
      ].join(" ");
      const retryable = providerCode === "CANCELLED" ||
        providerCode === "RATE_LIMITED" ||
        providerCode === "NETWORK_UNAVAILABLE";
      const thrown = providerError(providerCode, retryable, leaked);
      const service = new StandardContentService({
        ids: {
          nextCorrelationId: () =>
            "correlation_01k00000000000000000000000",
        },
        selection: directSelection,
        text: {
          async generate() {
            throw thrown;
          },
        },
      });

      const error = await service.title({
      task_id: "task_standard_original",
        narrations: ["Safe narration."],
        selection: directSelection,
        source_text: "Safe source.",
        strategy: "automatic",
      }, new AbortController().signal).catch((reason: unknown) => reason);

      expect(error).toEqual({
        code: onePixCode,
        message,
        retryable: thrown.failure.retryable,
      });
      expect(JSON.stringify(error)).not.toMatch(
        /provider-secret|upstream\.example|private|raw upstream body/u,
      );
    },
  );

  it("turns an unknown Provider throw into a safe generic adapter failure", async () => {
    const unknown = new Error(
      "raw upstream body https://upstream.example/private provider-secret",
    );
    const service = new StandardContentService({
      ids: {
        nextCorrelationId: () =>
          "correlation_01k00000000000000000000000",
      },
      selection: directSelection,
      text: {
        async generate() {
          throw unknown;
        },
      },
    });

    const error = await service.title({
      task_id: "task_standard_original",
      narrations: ["Safe narration."],
      selection: directSelection,
      source_text: "Safe source.",
      strategy: "automatic",
    }, new AbortController().signal).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBe(unknown);
    expect(error).toMatchObject({ message: "Text provider operation failed" });
    expect(JSON.stringify(error)).not.toMatch(
      /raw upstream body|upstream\.example|provider-secret/u,
    );
  });

  it("keeps unknown schema-valid throws out of Runner events and traces", async () => {
    const leaked = [
      "sk-proj-abcdefghijklmnopqrstuvwxyz",
      "raw upstream body",
      "/Users/private/provider.json",
      "https://upstream.example/private",
    ].join(" ");
    const thrown = onePixErrorRecordSchema.parse({
      code: "PROVIDER_REJECTED",
      message: `Provider rejected ${leaked}`,
      retryable: true,
    });
    const generate = vi.fn(async () => {
      throw thrown;
    });
    const service = new StandardContentService({
      ids: {
        nextCorrelationId: () =>
          "correlation_01k00000000000000000000000",
      },
      selection: directSelection,
      text: { generate } satisfies TextGenerationPort,
    });
    const events: PipelineEventV1[] = [];
    const traces: TraceEventV1[] = [];

    const error = await providerBoundaryRunner(service, events, traces)
      .catch((reason: unknown) => reason);
    const serialized = JSON.stringify({ error, events, traces });

    expect(error).not.toBe(thrown);
    expect(events.at(-1)).toMatchObject({
      error: {
        code: "WORKFLOW_FAILED",
        message: "Pipeline execution failed",
        retryable: false,
      },
      type: "pipeline.failed",
    });
    expect(traces.at(-1)).toMatchObject({
      attributes: {
        error: {
          code: "WORKFLOW_FAILED",
          message: "Pipeline execution failed",
          retryable: false,
        },
      },
      name: "pipeline.failed",
    });
    expect(serialized).not.toMatch(
      /sk-proj-|raw upstream body|\/Users\/private|upstream\.example/u,
    );
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      name: "oversized title",
      response: "x".repeat(201),
      response_format: "text" as const,
      run(service: StandardContentService) {
        return service.title({
      task_id: "task_standard_original",
          narrations: ["Safe narration."],
          selection: directSelection,
          source_text: "Safe source.",
          strategy: "automatic",
        }, new AbortController().signal);
      },
    },
    {
      name: "invalid narration object",
      response: { narrations: "not-an-array" },
      response_format: "json" as const,
      run(service: StandardContentService) {
        return service.narrations({
      task_id: "task_standard_original",
          max_words: 20,
          min_words: 5,
          n_scenes: 1,
          selection: directSelection,
          source_text: "Safe source.",
        }, new AbortController().signal);
      },
    },
    {
      name: "oversized visual prompt",
      response: ["x".repeat(20_001)],
      response_format: "json" as const,
      run(service: StandardContentService) {
        return service.visualPrompts({
      task_id: "task_standard_original",
          category: "image",
          max_words: 60,
          min_words: 30,
          narrations: ["Safe narration."],
          selection: directSelection,
          source_text: "Safe source.",
        }, new AbortController().signal);
      },
    },
  ])("rejects a bounded/invalid $name in one attempt", async (fixture) => {
    const generate = vi.fn(async () => ({
      adapter: { id: "provider", version: "1.0.0" },
      diagnostics: [],
      response: fixture.response,
      response_format: fixture.response_format,
    })) as TextGenerationPort["generate"];
    const service = new StandardContentService({
      ids: {
        nextCorrelationId: () =>
          "correlation_01k00000000000000000000000",
      },
      selection: directSelection,
      text: { generate },
    });

    await expect(fixture.run(service)).rejects.toEqual({
      code: "PROVIDER_TRANSIENT",
      message: "Text generation failed",
      retryable: true,
    });
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it("preserves fixed local diagnostic taxonomy", async () => {
    const service = new StandardContentService({
      ids: {
        nextCorrelationId: () =>
          "correlation_01k00000000000000000000000",
      },
      selection: directSelection,
      text: {
        async generate() {
          return {
            adapter: { id: "provider", version: "1.0.0" },
            diagnostics: [{
              code: "INPUT_INVALID",
              detail: "Provider rejected the request shape",
              retryable: false,
            }],
            response: "Unused title",
            response_format: "text",
          };
        },
      },
    });

    await expect(service.title({
      task_id: "task_standard_original",
      narrations: ["Safe narration."],
      selection: directSelection,
      source_text: "Safe source.",
      strategy: "automatic",
    }, new AbortController().signal)).rejects.toEqual({
      code: "INPUT_INVALID",
      message: "Text generation input was rejected",
      retryable: false,
    });
  });

  it("preserves Runner cancellation when an unknown rejection races abort", async () => {
    const controller = new AbortController();
    const unknown = new Error("provider noticed cancellation");
    const service = new StandardContentService({
      ids: {
        nextCorrelationId: () =>
          "correlation_01k00000000000000000000000",
      },
      selection: directSelection,
      text: {
        async generate() {
          controller.abort();
          throw unknown;
        },
      },
    });
    const events: PipelineEventV1[] = [];
    const traces: TraceEventV1[] = [];

    const error = await providerBoundaryRunner(
      service,
      events,
      traces,
      controller.signal,
    ).catch((reason: unknown) => reason);

    expect(error).toEqual({
      code: "TASK_CANCELLED",
      message: "Pipeline execution cancelled",
      retryable: false,
    });
    expect(events.at(-1)).toMatchObject({ type: "pipeline.cancelled" });
    expect(traces.at(-1)).toMatchObject({ name: "pipeline.cancelled" });
    expect(JSON.stringify({ events, traces })).not.toContain(unknown.message);
  });
});

function providerError(
  code: ProviderFailureCode,
  retryable: boolean,
  detail: string,
): ProviderOperationError {
  return new ProviderOperationError(createProviderFailure({
    adapter: { id: "provider-core", version: "1.0.0" },
    code,
    correlation_id: "correlation_01k00000000000000000000000",
    detail,
    model_id: "model",
    phase: code === "CANCELLED" ? "cancel" : "submit",
    provider_id: "provider",
    retryable,
  }));
}

describe("Standard capability resolution adversaries", () => {
  const direct = directRegistration({
    async generate() {
      throw new TypeError("Generation is not part of resolver tests");
    },
  });
  const workflow = workflowRegistration({
    async cancel() {},
    async collect() {
      throw new TypeError("Collection is not part of resolver tests");
    },
    async submit() {
      throw new TypeError("Submission is not part of resolver tests");
    },
  });
  const registry = new UtilityStandardCapabilityRegistry([direct, workflow]);

  it("resolves direct and workflow descriptors through the public relation", async () => {
    await expect(registry.resolve({
      media_kind: "image",
      registry_identity: null,
      selection: directSelection,
    }, new AbortController().signal)).resolves.toMatchObject({
      execution: "direct",
      registry_identity: null,
    });
    await expect(registry.resolve({
      media_kind: "image",
      registry_identity: workflowSelection.workflow_id,
      selection: {
        model_id: workflowSelection.model_id,
        profile_id: workflowSelection.profile_id,
        provider_id: workflowSelection.provider_id,
      },
    }, new AbortController().signal)).resolves.toMatchObject({
      execution: "workflow",
      registry_identity: workflowSelection.workflow_id,
    });
  });

  it.each([
    {
      media_kind: "video" as const,
      registry_identity: null,
      selection: directSelection,
    },
    {
      media_kind: "image" as const,
      registry_identity: workflowSelection.workflow_id,
      selection: {
        model_id: "other",
        profile_id: workflowSelection.profile_id,
        provider_id: "provider",
      },
    },
    {
      media_kind: "image" as const,
      registry_identity: "workflow.image.other",
      selection: {
        model_id: workflowSelection.model_id,
        profile_id: workflowSelection.profile_id,
        provider_id: workflowSelection.provider_id,
      },
    },
  ])("rejects adversarial resolver identity %#", async (request) => {
    await expect(registry.resolve(
      request,
      new AbortController().signal,
    )).rejects.toMatchObject({ code: "CONFIG_MISSING" });
  });
});

describe("Standard visual publication adversaries", () => {
  it("rejects a direct provider alias for a pre-existing manifest record", async () => {
    const artifacts = memoryArtifacts();
    const bytes = new Uint8Array([1, 2, 3]);
    await artifacts.store.put({
      bytes,
      kind: "image",
      path: "generated/image/pre-existing.png",
      task_id: taskId,
    });
    const alias = artifactRefSchema.parse({
      digest: sha256(bytes),
      id: "art_00000000000000000000000001",
      kind: "image",
      schema_version: 1,
      task_id: taskId,
    });
    const service = visualService(
      artifacts.store,
      new StandardArtifactManifestRegistry(),
      directRegistration({
        async generate(request) {
          return {
            adapter: { id: "provider", version: "1.0.0" },
            artifact: alias,
            diagnostics: [],
            height: request.height,
            mime_type: "image/png",
            task_id: request.task_id,
            width: request.width,
          };
        },
      }),
    );

    await expect(service.generateImage(
      imageRequest(),
      new AbortController().signal,
    )).rejects.toMatchObject({ code: "WORKFLOW_FAILED" });
  });

  it("rejects a pre-bound direct ref when its record is not freshly published", async () => {
    const artifacts = memoryArtifacts();
    const manifest = new StandardArtifactManifestRegistry();
    const bytes = new Uint8Array([21, 22, 23]);
    const record = await artifacts.store.put({
      bytes,
      kind: "image",
      path: "generated/image/pre-bound-direct.png",
      task_id: taskId,
    });
    const artifact = artifactRefSchema.parse({
      digest: record.sha256,
      id: "art_00000000000000000000000008",
      kind: "image",
      schema_version: 1,
      task_id: taskId,
    });
    manifest.bind(artifact, record);
    const service = visualService(
      artifacts.store,
      manifest,
      directRegistration({
        async generate(request) {
          return {
            adapter: { id: "provider", version: "1.0.0" },
            artifact,
            diagnostics: [],
            height: request.height,
            mime_type: "image/png",
            task_id: request.task_id,
            width: request.width,
          };
        },
      }),
    );

    await expect(service.generateImage(
      imageRequest(),
      new AbortController().signal,
    )).rejects.toMatchObject({ code: "WORKFLOW_FAILED" });
  });

  it("rejects a provider artifact alias with a different schema version", async () => {
    const artifacts = memoryArtifacts();
    const service = visualService(
      artifacts.store,
      new StandardArtifactManifestRegistry(),
      directRegistration({
        async generate(request) {
          return {
            adapter: { id: "provider", version: "1.0.0" },
            artifact: {
              digest: "a".repeat(64),
              id: "art_00000000000000000000000001",
              kind: "image",
              schema_version: 2,
              task_id: request.task_id,
            },
            diagnostics: [],
            height: request.height,
            mime_type: "image/png",
            task_id: request.task_id,
            width: request.width,
          } as never;
        },
      }),
    );

    await expect(service.generateImage(
      imageRequest(),
      new AbortController().signal,
    )).rejects.toThrow();
  });

  it("binds a direct provider ref only to its newly published record", async () => {
    const artifacts = memoryArtifacts();
    const manifest = new StandardArtifactManifestRegistry();
    const bytes = new Uint8Array([4, 5, 6]);
    const artifact = artifactRefSchema.parse({
      digest: sha256(bytes),
      id: "art_00000000000000000000000002",
      kind: "image",
      schema_version: 1,
      task_id: taskId,
    });
    const service = visualService(
      artifacts.store,
      manifest,
      directRegistration({
        async generate(request) {
          await artifacts.store.put({
            bytes,
            kind: "image",
            path: "generated/image/new.png",
            task_id: request.task_id,
          });
          return {
            adapter: { id: "provider", version: "1.0.0" },
            artifact,
            diagnostics: [],
            height: request.height,
            mime_type: "image/png",
            task_id: request.task_id,
            width: request.width,
          };
        },
      }),
    );

    await expect(service.generateImage(
      imageRequest(),
      new AbortController().signal,
    )).resolves.toMatchObject({
      artifact,
      path: "generated/image/new.png",
    });
    expect(manifest.resolve(artifact)?.path).toBe("generated/image/new.png");
  });

  it("rejects a workflow collection alias for a pre-existing record", async () => {
    const artifacts = memoryArtifacts();
    const bytes = new Uint8Array([7, 8, 9]);
    await artifacts.store.put({
      bytes,
      kind: "image",
      path: "generated/image/workflow-pre-existing.png",
      task_id: taskId,
    });
    const alias = artifactRefSchema.parse({
      digest: sha256(bytes),
      id: "art_00000000000000000000000003",
      kind: "image",
      schema_version: 1,
      task_id: taskId,
    });
    const service = visualService(
      artifacts.store,
      new StandardArtifactManifestRegistry(),
      workflowRegistration({
        async cancel() {},
        async collect(request) {
          return {
            adapter: { id: "provider", version: "1.0.0" },
            artifacts: [alias],
            diagnostics: [],
            external_task_ref: request.external_task_ref,
            task_id: request.task_id,
          };
        },
        async submit() {
          return {
            adapter: { id: "provider", version: "1.0.0" },
            external_task_ref: "provider.review.alias",
            schema_version: 1,
            submitted_at: fixedNow,
          };
        },
      }),
    );
    const request = workflowRequest();
    const submission = await service.submitWorkflow(
      request,
      new AbortController().signal,
    );

    await expect(service.collectWorkflow({
      external_task_ref: submission.external_task_ref,
      request,
    }, new AbortController().signal)).rejects.toMatchObject({
      code: "WORKFLOW_FAILED",
    });
  });

  it("rejects a pre-bound workflow ref when collect publishes no fresh record", async () => {
    const artifacts = memoryArtifacts();
    const manifest = new StandardArtifactManifestRegistry();
    const bytes = new Uint8Array([24, 25, 26]);
    const record = await artifacts.store.put({
      bytes,
      kind: "image",
      path: "generated/image/pre-bound-workflow.png",
      task_id: taskId,
    });
    const artifact = artifactRefSchema.parse({
      digest: record.sha256,
      id: "art_00000000000000000000000009",
      kind: "image",
      schema_version: 1,
      task_id: taskId,
    });
    manifest.bind(artifact, record);
    const service = visualService(
      artifacts.store,
      manifest,
      workflowRegistration({
        async cancel() {},
        async collect(request) {
          return {
            adapter: { id: "provider", version: "1.0.0" },
            artifacts: [artifact],
            diagnostics: [],
            external_task_ref: request.external_task_ref,
            task_id: request.task_id,
          };
        },
        async submit() {
          return {
            adapter: { id: "provider", version: "1.0.0" },
            external_task_ref: "provider.review.pre-bound",
            schema_version: 1,
            submitted_at: fixedNow,
          };
        },
      }),
    );
    const request = workflowRequest();
    const submission = await service.submitWorkflow(
      request,
      new AbortController().signal,
    );

    await expect(service.collectWorkflow({
      external_task_ref: submission.external_task_ref,
      request,
    }, new AbortController().signal)).rejects.toMatchObject({
      code: "WORKFLOW_FAILED",
    });
  });

  it("keeps workflow submit, collect, and cancel as separate calls", async () => {
    const artifacts = memoryArtifacts();
    const bytes = new Uint8Array([10, 11, 12]);
    const artifact = artifactRefSchema.parse({
      digest: sha256(bytes),
      id: "art_00000000000000000000000004",
      kind: "image",
      schema_version: 1,
      task_id: taskId,
    });
    const calls: string[] = [];
    let sequence = 0;
    const service = visualService(
      artifacts.store,
      new StandardArtifactManifestRegistry(),
      workflowRegistration({
        async cancel() {
          calls.push("cancel");
        },
        async collect(request) {
          calls.push("collect");
          await artifacts.store.put({
            bytes,
            kind: "image",
            path: "generated/image/workflow-new.png",
            task_id: request.task_id,
          });
          return {
            adapter: { id: "provider", version: "1.0.0" },
            artifacts: [artifact],
            diagnostics: [],
            external_task_ref: request.external_task_ref,
            task_id: request.task_id,
          };
        },
        async submit() {
          calls.push("submit");
          sequence += 1;
          return {
            adapter: { id: "provider", version: "1.0.0" },
            external_task_ref: `provider.review.${sequence}`,
            schema_version: 1,
            submitted_at: fixedNow,
          };
        },
      }),
    );
    const request = workflowRequest();
    const collected = await service.submitWorkflow(
      request,
      new AbortController().signal,
    );
    expect(calls).toEqual(["submit"]);
    await service.collectWorkflow({
      external_task_ref: collected.external_task_ref,
      request,
    }, new AbortController().signal);
    expect(calls).toEqual(["submit", "collect"]);

    const cancelled = await service.submitWorkflow(
      request,
      new AbortController().signal,
    );
    expect(calls).toEqual(["submit", "collect", "submit"]);
    await service.cancelWorkflow({
      external_task_ref: cancelled.external_task_ref,
      request,
    }, new AbortController().signal);
    expect(calls).toEqual(["submit", "collect", "submit", "cancel"]);
  });

  it("tracks identical raw workflow refs from two profiles in one snapshot independently", async () => {
    const artifacts = memoryArtifacts();
    const sharedRef = "provider.shared.ref";
    const lifecycleProfiles: string[] = [];
    const firstRequest = workflowRequest();
    const secondRequest: WorkflowSubmitRequest = {
      ...workflowRequest(),
      correlation_id: "correlation_01k00000000000000000000002",
      selection: {
        model_id: firstRequest.selection.model_id,
        profile_id: "provider_profile_01j00000000000000000000002",
        provider_id: firstRequest.selection.provider_id,
        workflow_id: firstRequest.selection.workflow_id,
      },
      task_id: otherTaskId,
    };
    const registration = (
      adapterId: string,
      request: WorkflowSubmitRequest,
      snapshotByte: string,
      artifactId: string,
      bytes: Uint8Array,
    ): UtilityStandardCapabilityRegistration => ({
      descriptor: {
        adapter: { id: adapterId, version: "1.0.0" },
        execution: "workflow",
        media_kind: "image",
        registry_identity: request.selection.workflow_id!,
        runninghub_eligible: false,
        selection: {
          model_id: request.selection.model_id,
          profile_id: request.selection.profile_id,
          provider_id: request.selection.provider_id,
          workflow_id: request.selection.workflow_id!,
        },
        supports_cancel: true,
      },
      profile_id: request.selection.profile_id,
      workflow: {
        async cancel(input) { lifecycleProfiles.push(`cancel:${input.profile_id}`); },
        async collect(input) {
          lifecycleProfiles.push(`collect:${input.profile_id}`);
          const record = await artifacts.store.put({
            bytes,
            kind: "image",
            path: `generated/image/${adapterId}.png`,
            task_id: input.task_id,
          });
          return {
            adapter: { id: adapterId, version: "1.0.0" },
            artifacts: [artifactRefSchema.parse({
              digest: record.sha256,
              id: artifactId,
              kind: "image",
              schema_version: 1,
              task_id: input.task_id,
            })],
            diagnostics: [],
            external_task_ref: input.external_task_ref,
            task_id: input.task_id,
          };
        },
        async submit() {
          return {
            adapter: { id: adapterId, version: "1.0.0" },
            external_task_ref: sharedRef,
            schema_version: 1,
            submitted_at: fixedNow,
          };
        },
      },
      workflow_identity: {
        adapter: { id: adapterId, version: "1.0.0" },
        profile_id: request.selection.profile_id,
        snapshot_id: `provider_snapshot_${snapshotByte.repeat(64)}`,
        workflow_digest: snapshotByte.repeat(64),
      },
    });
    const service = new StandardVisualService({
      artifactManifest: new StandardArtifactManifestRegistry(),
      artifactStore: artifacts.store,
      registry: new UtilityStandardCapabilityRegistry([
        registration(
          "provider",
          firstRequest,
          "a",
          "art_00000000000000000000000010",
          new Uint8Array([1, 2, 3]),
        ),
        registration(
          "provider",
          secondRequest,
          "a",
          "art_00000000000000000000000011",
          new Uint8Array([4, 5, 6]),
        ),
      ]),
    });

    await expect(service.submitWorkflow(firstRequest, new AbortController().signal))
      .resolves.toMatchObject({ external_task_ref: sharedRef });
    await expect(service.submitWorkflow(secondRequest, new AbortController().signal))
      .resolves.toMatchObject({ external_task_ref: sharedRef });
    await expect(service.collectWorkflow({
      external_task_ref: sharedRef,
      request: firstRequest,
    }, new AbortController().signal)).resolves.toMatchObject({
      artifact: { task_id: taskId },
    });
    await expect(service.collectWorkflow({
      external_task_ref: sharedRef,
      request: secondRequest,
    }, new AbortController().signal)).resolves.toMatchObject({
      artifact: { task_id: otherTaskId },
    });
    await service.submitWorkflow(firstRequest, new AbortController().signal);
    await service.submitWorkflow(secondRequest, new AbortController().signal);
    await service.cancelWorkflow({
      external_task_ref: sharedRef,
      request: firstRequest,
    }, new AbortController().signal);
    await service.cancelWorkflow({
      external_task_ref: sharedRef,
      request: secondRequest,
    }, new AbortController().signal);
    expect(lifecycleProfiles).toEqual([
      `collect:${firstRequest.selection.profile_id}`,
      `collect:${secondRequest.selection.profile_id}`,
      `cancel:${firstRequest.selection.profile_id}`,
      `cancel:${secondRequest.selection.profile_id}`,
    ]);
  });
});

describe("Standard media authority adversaries", () => {
  it("rejects an unbound full-ref alias even when digest/kind are unique", async () => {
    const artifacts = memoryArtifacts();
    const bytes = new Uint8Array([13, 14, 15]);
    const record = await artifacts.store.put({
      bytes,
      kind: "image",
      path: "generated/image/authority.png",
      task_id: taskId,
    });
    const manifest = new StandardArtifactManifestRegistry();
    const canonical = artifactRefSchema.parse({
      digest: record.sha256,
      id: "art_00000000000000000000000005",
      kind: "image",
      schema_version: 1,
      task_id: taskId,
    });
    const alias = artifactRefSchema.parse({
      ...canonical,
      id: "art_00000000000000000000000006",
    });
    manifest.bind(canonical, record);
    const media = new StandardMediaService({
      artifactManifest: manifest,
      artifactStore: artifacts.store,
      createExecutor: executorThatRequiresInput(),
      runtimeResolver: async () => ({ provider: "fixture" } as never),
      utilityRoot: "/tmp/onepix-standard-authority",
    });

    await expect(media.probe(
      alias,
      new AbortController().signal,
    )).rejects.toThrow("Media input is unavailable");
  });

  it("rejects a bound ref when the exact bound manifest record changed", async () => {
    const artifacts = memoryArtifacts();
    const bytes = new Uint8Array([16, 17, 18]);
    const record = await artifacts.store.put({
      bytes,
      kind: "image",
      path: "generated/image/changed.png",
      task_id: taskId,
    });
    const manifest = new StandardArtifactManifestRegistry();
    const artifact = artifactRefSchema.parse({
      digest: record.sha256,
      id: "art_00000000000000000000000007",
      kind: "image",
      schema_version: 1,
      task_id: taskId,
    });
    manifest.bind(artifact, record);
    const changedStore: ArtifactStore = {
      ...artifacts.store,
      async list(ownedTaskId) {
        return (await artifacts.store.list(ownedTaskId)).map((candidate) => ({
          ...candidate,
          created_at: "2026-07-26T00:00:01.000Z",
        }));
      },
    };
    const media = new StandardMediaService({
      artifactManifest: manifest,
      artifactStore: changedStore,
      createExecutor: executorThatRequiresInput(),
      runtimeResolver: async () => ({ provider: "fixture" } as never),
      utilityRoot: "/tmp/onepix-standard-authority",
    });

    await expect(media.probe(
      artifact,
      new AbortController().signal,
    )).rejects.toThrow("Media input is unavailable");
  });

  it.each([
    {
      name: "digest mismatch",
      bytes: new Uint8Array([20]),
      resolutionRef: undefined,
    },
    {
      name: "oversized bytes",
      bytes: { byteLength: mediaLimits.downloadBytes + 1 } as Uint8Array,
      resolutionRef: undefined,
    },
    {
      name: "resource alias",
      bytes: new Uint8Array([19]),
      resolutionRef: resourceRefSchema.parse({
        digest: sha256(new Uint8Array([19])),
        id: "res_00000000000000000000000002",
        schema_version: 1,
        task_id: taskId,
      }),
    },
  ])("rejects guarded resource $name", async (fixture) => {
    const sourceBytes = new Uint8Array([19]);
    const reference = resourceRefSchema.parse({
      digest: sha256(sourceBytes),
      id: "res_00000000000000000000000001",
      schema_version: 1,
      task_id: taskId,
    });
    const media = new StandardMediaService({
      artifactManifest: new StandardArtifactManifestRegistry(),
      artifactStore: memoryArtifacts().store,
      createExecutor: executorThatRequiresInput(),
      resourceBytes: {
        async resolve(requested) {
          return {
            bytes: fixture.bytes,
            reference: fixture.resolutionRef ?? requested,
          };
        },
      },
      runtimeResolver: async () => ({ provider: "fixture" } as never),
      utilityRoot: "/tmp/onepix-standard-resource",
    });

    await expect(media.probe(
      reference,
      new AbortController().signal,
    )).rejects.toThrow("Media input is unavailable");
  });

  it("cancels a pending guarded resource read", async () => {
    const pending = deferred<never>();
    const reference = resourceRefSchema.parse({
      digest: "a".repeat(64),
      id: "res_00000000000000000000000003",
      schema_version: 1,
      task_id: taskId,
    });
    const media = new StandardMediaService({
      artifactManifest: new StandardArtifactManifestRegistry(),
      artifactStore: memoryArtifacts().store,
      createExecutor: executorThatRequiresInput(),
      resourceBytes: {
        resolve: () => pending.promise,
      },
      runtimeResolver: async () => ({ provider: "fixture" } as never),
      utilityRoot: "/tmp/onepix-standard-resource",
    });
    const controller = new AbortController();
    const operation = media.probe(reference, controller.signal);
    await Promise.resolve();
    controller.abort(new DOMException("Review cancellation", "AbortError"));

    await expect(operation).rejects.toMatchObject({ name: "AbortError" });
  });

  it("shares one pending runtime promise and retries after its rejection", async () => {
    const first = deferred<never>();
    const resolveRuntime = vi.fn()
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValue({ provider: "fixture" });
    const media = new StandardMediaService({
      artifactManifest: new StandardArtifactManifestRegistry(),
      artifactStore: memoryArtifacts().store,
      createExecutor: () => ({
        async execute() {
          return { kind: "probe" as const, probe };
        },
      }),
      runtimeResolver: resolveRuntime,
      utilityRoot: "/tmp/onepix-standard-runtime",
    });
    const reference = resourceRefSchema.parse({
      digest: "b".repeat(64),
      id: "res_00000000000000000000000004",
      schema_version: 1,
      task_id: otherTaskId,
    });
    const left = media.probe(reference, new AbortController().signal);
    const right = media.probe(reference, new AbortController().signal);
    await Promise.resolve();
    expect(resolveRuntime).toHaveBeenCalledTimes(1);
    first.reject(new Error("verification failed"));
    await expect(left).rejects.toThrow("verification failed");
    await expect(right).rejects.toThrow("verification failed");

    await expect(media.probe(
      reference,
      new AbortController().signal,
    )).resolves.toEqual(probe);
    expect(resolveRuntime).toHaveBeenCalledTimes(2);
  });
});

describe("Standard default template semver precedence", () => {
  function requests(entries: readonly {
    readonly digest: string;
    readonly id: string;
    readonly version: string;
  }[]) {
    const artifacts = memoryArtifacts();
    let sequence = 0;
    return createUtilityStandardServices({
      artifactStore: artifacts.store,
      bundleLoader: {
        async load() {
          throw new TypeError("Bundle loading is not part of request tests");
        },
      },
      clock,
      fixtureCapabilities: false,
      ids: {
        nextArtifactId: () =>
          `art_${(sequence++).toString(36).padStart(26, "0")}`,
        nextCorrelationId: () =>
          `correlation_${(sequence++).toString(36).padStart(26, "0")}`,
        nextExternalTaskRef: () => `provider.review.${sequence++}`,
        nextRenderRequestId: () =>
          `render_${(sequence++).toString(36).padStart(26, "0")}`,
      },
      renderBridge: {
        async render() {
          throw new TypeError("Rendering is not part of request tests");
        },
      },
      runtimeResolver: async () => {
        throw new TypeError("Runtime is not part of request tests");
      },
      taskStore: {
        async saveMetadata() {},
        async saveStoryboard() {},
      } as Pick<TaskStore, "saveMetadata" | "saveStoryboard">,
      templateCatalog: { async list() { return entries; } },
      utilityRoot: "/tmp/onepix-standard-semver",
    }).requests;
  }

  it.each([
    {
      entries: [
        {
          digest: "a".repeat(64),
          id: "onepix.1080x1920.image-default",
          version: "1.0.0-rc.10",
        },
        {
          digest: "b".repeat(64),
          id: "onepix.1080x1920.image-default",
          version: "1.0.0",
        },
      ],
      name: "stable over prerelease",
      selected: { digest: "b".repeat(64), version: "1.0.0" },
    },
    {
      entries: [
        {
          digest: "a".repeat(64),
          id: "onepix.1080x1920.image-default",
          version: "1.0.0-rc.2",
        },
        {
          digest: "b".repeat(64),
          id: "onepix.1080x1920.image-default",
          version: "1.0.0-rc.10",
        },
      ],
      name: "numeric prerelease ordering",
      selected: { digest: "b".repeat(64), version: "1.0.0-rc.10" },
    },
    {
      entries: [
        {
          digest: "b".repeat(64),
          id: "onepix.1080x1920.image-default",
          version: "1.0.0",
        },
        {
          digest: "c".repeat(64),
          id: "onepix.1080x1920.image-default",
          version: "1.0.0",
        },
      ],
      name: "deterministic digest tie",
      selected: { digest: "c".repeat(64), version: "1.0.0" },
    },
  ])("selects $name", async ({ entries, selected }) => {
    await expect(requests(entries).create({
      mode: "fixed",
      schema_version: 2,
      speech: { mode: "direct", selection: directSelection },
      text: "Semver review.",
      text_selection: directSelection,
      visual: directSelection,
    })).resolves.toMatchObject({ template: selected });
  });

  it("preserves an explicit prerelease template exactly", async () => {
    const explicit = {
      digest: "d".repeat(64),
      id: "onepix.1920x1080.image-book",
      version: "2.0.0-beta.3",
    };
    await expect(requests([]).create({
      mode: "fixed",
      schema_version: 2,
      speech: { mode: "direct", selection: directSelection },
      template: explicit,
      text: "Explicit review.",
      text_selection: directSelection,
      visual: directSelection,
    })).resolves.toMatchObject({ template: explicit });
  });
});
