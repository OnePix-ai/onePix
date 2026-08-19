import { describe, expect, it, vi } from "vitest";

import type { CapabilitySelection } from "@onepix/application";
import {
  generationArtifactRefSchema,
  ProviderOperationError,
  type WorkflowExecutionPort,
  type WorkflowExecutionResult,
  type WorkflowSubmission,
  type SpeechSynthesisRequest,
} from "@onepix/model-ports";
import {
  WorkflowSpeechAdapter,
  type WorkflowSpeechArtifactFinalizerPort,
} from "@onepix/provider-adapters";

const ADAPTER = { id: "comfyui", version: "1.0.0" } as const;
const TASK_ID = "task_01j00000000000000000000000";
const CORRELATION_ID = "correlation_01j00000000000000000000000";
const EXTERNAL_REF = "prompt_01";
const SELECTION: CapabilitySelection = {
  model_id: "workflow-runtime",
  profile_id: "provider_profile_01j00000000000000000000000",
  provider_id: "comfyui.local",
  workflow_id: "tts-edge",
};
const AUDIO = generationArtifactRefSchema.parse({
  digest: "a".repeat(64),
  id: "art_01j00000000000000000000000",
  kind: "audio" as const,
  schema_version: 1 as const,
  task_id: TASK_ID,
});
const PUBLISHED = {
  digest: "b".repeat(64),
  id: "art_01j00000000000000000000001",
  kind: "audio" as const,
  schema_version: 1 as const,
  task_id: TASK_ID,
};

function request(
  overrides: Partial<SpeechSynthesisRequest> = {},
): SpeechSynthesisRequest {
  return {
    budget: { max_duration_seconds: 30, max_text_characters: 1_000 },
    correlation_id: CORRELATION_ID,
    format: "wav",
    speed: 1.1,
    task_id: TASK_ID,
    text: "A short narration",
    voice: "en-US-AriaNeural",
    ...overrides,
  };
}

function submission(): WorkflowSubmission {
  return {
    adapter: ADAPTER,
    external_task_ref: EXTERNAL_REF,
    schema_version: 1,
    submitted_at: "2026-08-03T00:00:00.000Z",
  };
}

function collected(
  overrides: Partial<WorkflowExecutionResult> = {},
): WorkflowExecutionResult {
  return {
    adapter: ADAPTER,
    artifacts: [AUDIO],
    diagnostics: [],
    external_task_ref: EXTERNAL_REF,
    task_id: TASK_ID,
    ...overrides,
  };
}

function fixture(overrides: {
  readonly finalizer?: WorkflowSpeechArtifactFinalizerPort;
  readonly port?: WorkflowExecutionPort;
} = {}) {
  const port = overrides.port ?? {
    submit: vi.fn(async () => submission()),
    collect: vi.fn(async () => collected()),
    cancel: vi.fn(async () => undefined),
  };
  const finalizer = overrides.finalizer ?? {
    finalize: vi.fn(async () => ({
      artifact: PUBLISHED,
      channels: 1,
      duration_seconds: 1.25,
      format: "wav" as const,
      sample_rate: 24_000,
    })),
  };
  return {
    adapter: new WorkflowSpeechAdapter({
      adapter: ADAPTER,
      finalizer,
      port,
      selection: SELECTION,
    }),
    finalizer,
    port,
  };
}

describe("WorkflowSpeechAdapter", () => {
  it("submits, collects, and finalizes one reviewed audio result", async () => {
    const { adapter, finalizer, port } = fixture();

    const result = await adapter.synthesize(
      request(),
      new AbortController().signal,
    );

    expect(port.submit).toHaveBeenCalledWith({
      artifacts: [],
      correlation_id: CORRELATION_ID,
      parameters: {
        speed: 1.1,
        text: "A short narration",
        voice: "en-US-AriaNeural",
      },
      resources: [],
      selection: SELECTION,
      task_id: TASK_ID,
    }, expect.any(AbortSignal));
    expect(port.collect).toHaveBeenCalledWith({
      correlation_id: CORRELATION_ID,
      external_task_ref: EXTERNAL_REF,
      profile_id: SELECTION.profile_id,
      task_id: TASK_ID,
    }, expect.any(AbortSignal));
    expect(finalizer.finalize).toHaveBeenCalledWith({
      artifact: AUDIO,
      budget: request().budget,
      correlation_id: CORRELATION_ID,
      format: "wav",
      task_id: TASK_ID,
    }, expect.any(AbortSignal));
    expect(result).toEqual({
      adapter: ADAPTER,
      artifact: PUBLISHED,
      channels: 1,
      diagnostics: [],
      duration_seconds: 1.25,
      format: "wav",
      sample_rate: 24_000,
    });
  });

  it("rejects reference audio when the reviewed bundle has no binding", async () => {
    const { adapter, port } = fixture();

    await expect(adapter.synthesize(request({
      reference_audio: {
        digest: "c".repeat(64),
        id: "res_01j00000000000000000000000",
        schema_version: 1,
        task_id: TASK_ID,
      },
    }), new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID", phase: "configure" },
    });
    expect(port.submit).not.toHaveBeenCalled();
  });

  it.each([
    ["no artifact", { artifacts: [] }],
    ["two artifacts", { artifacts: [AUDIO, { ...AUDIO, id: "art_01j00000000000000000000001" }] }],
    ["non-audio artifact", { artifacts: [{ ...AUDIO, kind: "image" as const }] }],
    ["foreign artifact", { artifacts: [{ ...AUDIO, task_id: "task_01j00000000000000000000001" }] }],
    ["diagnostic", { diagnostics: [{ code: "OUTPUT_INVALID" as const, detail: "safe", retryable: false }] }],
  ])("rejects collected %s", async (_name, override) => {
    const { adapter, finalizer } = fixture({
      port: {
        submit: vi.fn(async () => submission()),
        collect: vi.fn(async () => collected(
          override as unknown as Partial<WorkflowExecutionResult>,
        )),
        cancel: vi.fn(async () => undefined),
      },
    });

    await expect(adapter.synthesize(request(), new AbortController().signal))
      .rejects.toMatchObject({
        failure: { code: "OUTPUT_INVALID", phase: "decode" },
      });
    expect(finalizer.finalize).not.toHaveBeenCalled();
  });

  it("maps finalizer failures to a safe download failure", async () => {
    const { adapter } = fixture({
      finalizer: {
        finalize: vi.fn(async () => {
          throw new Error("/private/output.wav Bearer provider-secret");
        }),
      },
    });

    let failure: unknown;
    try {
      await adapter.synthesize(request(), new AbortController().signal);
    } catch (error) {
      failure = error;
    }
    expect(failure).toMatchObject({
      failure: {
        code: "DOWNLOAD_FAILED",
        detail: "Workflow speech finalization failed",
        phase: "download",
        retryable: false,
      },
    });
    expect(JSON.stringify(failure)).not.toMatch(/private|provider-secret|output\.wav/);
  });

  it("cancels exactly once when abort wins after submission", async () => {
    const controller = new AbortController();
    let collectStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => { collectStarted = resolve; });
    const port: WorkflowExecutionPort = {
      submit: vi.fn(async () => submission()),
      collect: vi.fn((_input, signal) => new Promise<WorkflowExecutionResult>((_resolve, reject) => {
        collectStarted?.();
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      })),
      cancel: vi.fn(async () => undefined),
    };
    const { adapter } = fixture({ port });
    const pending = adapter.synthesize(request(), controller.signal);
    await started;
    controller.abort(new Error("private abort reason"));

    await expect(pending).rejects.toMatchObject({
      failure: { code: "CANCELLED", phase: "cancel" },
    });
    expect(port.cancel).toHaveBeenCalledTimes(1);
    expect(port.cancel).toHaveBeenCalledWith({
      correlation_id: CORRELATION_ID,
      external_task_ref: EXTERNAL_REF,
      profile_id: SELECTION.profile_id,
      task_id: TASK_ID,
    }, expect.any(AbortSignal));
  });

  it("lets cancellation win when collect ignores abort and returns terminal output", async () => {
    const controller = new AbortController();
    const port: WorkflowExecutionPort = {
      submit: vi.fn(async () => submission()),
      collect: vi.fn(async () => {
        controller.abort(new Error("private terminal abort"));
        return collected();
      }),
      cancel: vi.fn(async () => undefined),
    };
    const { adapter, finalizer } = fixture({ port });

    await expect(adapter.synthesize(request(), controller.signal))
      .rejects.toMatchObject({
        failure: { code: "CANCELLED", phase: "cancel" },
      });
    expect(port.cancel).not.toHaveBeenCalled();
    expect(finalizer.finalize).not.toHaveBeenCalled();
  });

  it("preserves Provider failures from the Workflow port", async () => {
    const expected = new ProviderOperationError({
      adapter: ADAPTER,
      code: "UPSTREAM_REJECTED",
      correlation_id: CORRELATION_ID,
      detail: "ComfyUI workflow operation failed",
      model_id: "workflow-runtime",
      phase: "submit",
      provider_id: "comfyui.local",
      retryable: false,
    });
    const { adapter } = fixture({
      port: {
        submit: vi.fn(async () => { throw expected; }),
        collect: vi.fn(async () => collected()),
        cancel: vi.fn(async () => undefined),
      },
    });

    await expect(adapter.synthesize(request(), new AbortController().signal))
      .rejects.toBe(expected);
  });
});
