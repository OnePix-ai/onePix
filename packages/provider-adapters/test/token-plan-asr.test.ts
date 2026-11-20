import { describe, expect, it } from "vitest";

import {
  audioTranscriptionRequestSchema,
  safeProviderProfileV4Schema,
  type ProviderSnapshotId,
} from "@onepix/model-ports";
import {
  createProfileFromTemplate,
  createTokenPlanRegistration,
  listTokenPlanReviewedModelDescriptors,
  ProviderConcurrencyRegistry,
  TokenPlanAsrAdapter,
  type DirectMediaResourceResolver,
  type ProviderSemaphoreClock,
} from "../src/index.js";
import type {
  ProviderHttpRequestInput,
  ProviderHttpResponse,
  ProviderMediaHttpRequest,
  ProviderMediaHttpTransport,
} from "../src/node/index.js";
import { createProviderMediaHttpBoundary } from
  "../src/node/utility-media-http-boundary.js";

const SNAPSHOT_ID = `provider_snapshot_${"8".repeat(64)}` as ProviderSnapshotId;
const PROFILE_ID = "provider_profile_01j80000000000000000000000" as const;
const TASK_ID = "task_01j80000000000000000000000" as const;
const created = createProfileFromTemplate({
  alias: "ASR Token Plan",
  profile_id: PROFILE_ID,
  template_id: "aliyun-token-plan-personal",
});
const PROFILE = safeProviderProfileV4Schema.parse({
  ...created,
  credential_ref: "credential_01j80000000000000000000000",
  enabled: true,
  models: listTokenPlanReviewedModelDescriptors(),
});
const MODEL = PROFILE.models.find(
  ({ model_id }) => model_id === "qwen-audio-3.0-asr-flash",
)!;

class Clock implements ProviderSemaphoreClock {
  now(): number { return 0; }
  setTimeout(callback: () => void, delayMs: number): unknown {
    return globalThis.setTimeout(callback, delayMs);
  }
  clearTimeout(handle: unknown): void {
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>);
  }
}

class UnsafeClock extends Clock {
  override now(): number { return Number.MAX_SAFE_INTEGER; }
}

class ControlHttp {
  async request(
    _input: ProviderHttpRequestInput,
    _signal: AbortSignal,
  ): Promise<ProviderHttpResponse> {
    throw new Error("Text transport must not be used for ASR");
  }
}

class MediaHttp implements ProviderMediaHttpTransport {
  readonly requests: ProviderMediaHttpRequest[] = [];
  error?: unknown;
  response: ProviderHttpResponse = jsonResponse(200, {
    output: {
      sentence: {
        begin_time: 0,
        channel_id: 0,
        end_time: 1_000,
        sentence_end: true,
        sentence_id: 1,
        text: "你好，onePix。",
        words: [],
      },
      text: "你好，onePix。",
    },
    request_id: "request-token-plan-asr",
    usage: { duration: 1 },
  });

  async request(
    input: ProviderMediaHttpRequest,
    _signal: AbortSignal,
  ): Promise<ProviderHttpResponse> {
    this.requests.push(input);
    if (this.error !== undefined) throw this.error;
    return this.response;
  }
}

const boundary = createProviderMediaHttpBoundary();
const AUDIO = new Uint8Array([82, 73, 70, 70]);
const resources: DirectMediaResourceResolver = {
  async resolve({ expected_kind, resource, task_id }) {
    if (expected_kind !== "audio" || resource.task_id !== task_id) {
      throw new Error("Wrong audio authority");
    }
    return {
      content_type: "audio/wav",
      filename: "sample.wav",
      grant: boundary.grantIssuer.issue({
        byte_length: AUDIO.byteLength,
        content_type: "audio/wav",
        filename: "sample.wav",
        kind: "audio",
        async *open() { yield AUDIO; },
      }),
      size: AUDIO.byteLength,
    };
  },
};

describe("Token Plan ASR adapter", () => {
  it("submits one task-owned Data URL to the fixed non-streaming ASR route", async () => {
    const { adapter, media } = adapterFor();
    const request = transcriptionRequest({
      language_hints: ["zh", "en"],
      prompt: "onePix，一素",
    });

    await expect(adapter.transcribe(request, new AbortController().signal))
      .resolves.toEqual({
        adapter: PROFILE.adapter,
        diagnostics: [],
        transcript: "你好，onePix。",
      });
    expect(media.requests).toHaveLength(1);
    expect(media.requests[0]).toMatchObject({
      headers: {
        accept: "application/json",
        "x-dashscope-sse": "disable",
      },
      method: "POST",
      operation: "non-idempotent-submit",
      origin: "https://token-plan.cn-beijing.maas.aliyuncs.com",
      path: "/api/v1/services/aigc/multimodal-generation/generation",
      redirectPolicy: "reject",
    });
    expect(media.requests[0]?.json).toEqual({
      input: {
        messages: [
          {
            content: [{ text: "onePix，一素", type: "input_text" }],
            role: "user",
          },
          {
            content: [{
              input_audio: {
                data: `data:audio/wav;base64,${Buffer.from(AUDIO).toString("base64")}`,
              },
              type: "input_audio",
            }],
            role: "user",
          },
        ],
      },
      model: "qwen-audio-3.0-asr-flash",
      parameters: {
        format: "wav",
        language_hints: ["zh", "en"],
      },
    });
    expect(JSON.stringify(media.requests[0]?.json)).not.toContain("/sample.wav");
    expect(JSON.stringify(media.requests[0]?.json)).not.toContain("https://");
  });

  it("rejects a mismatched task owner before any provider request", async () => {
    const { adapter, media } = adapterFor();
    const unsafe = {
      ...transcriptionRequest(),
      audio: {
        ...transcriptionRequest().audio,
        task_id: "task_01j80000000000000000000001",
      },
    };

    await expect(adapter.transcribe(unsafe as never, new AbortController().signal))
      .rejects.toMatchObject({
        failure: { code: "CAPABILITY_UNAVAILABLE", phase: "configure" },
      });
    expect(media.requests).toHaveLength(0);
  });

  it("strictly rejects inconsistent, duplicate-key, and oversized output", async () => {
    const { adapter, media } = adapterFor();
    media.response = jsonResponse(200, {
      output: {
        sentence: {
          begin_time: 0,
          channel_id: 0,
          end_time: 1,
          sentence_end: true,
          sentence_id: 1,
          text: "different",
          words: [],
        },
        text: "transcript",
      },
      request_id: "request-token-plan-asr",
      usage: { duration: 1 },
    });
    await expect(adapter.transcribe(transcriptionRequest(), new AbortController().signal))
      .rejects.toMatchObject({ failure: { code: "OUTPUT_INVALID" } });

    media.response = {
      body: new TextEncoder().encode(
        '{"output":{"sentence":{"text":"x"},"text":"x"},"request_id":"a","request_id":"b","usage":{"duration":1}}',
      ),
      headers: {},
      status: 200,
    };
    await expect(adapter.transcribe(transcriptionRequest(), new AbortController().signal))
      .rejects.toMatchObject({ failure: { code: "OUTPUT_INVALID" } });

    media.response = {
      body: new Uint8Array(1024 * 1024 + 1),
      headers: {},
      status: 200,
    };
    await expect(adapter.transcribe(transcriptionRequest(), new AbortController().signal))
      .rejects.toMatchObject({ failure: { code: "OUTPUT_INVALID" } });
  });

  it.each([
    [401, "AUTHENTICATION_FAILED", false],
    [403, "PERMISSION_DENIED", false],
    [429, "RATE_LIMITED", true],
    [500, "UPSTREAM_UNAVAILABLE", true],
  ] as const)("maps HTTP %s to %s", async (status, code, retryable) => {
    const { adapter, media } = adapterFor();
    media.response = jsonResponse(status, { error: "redacted" });

    await expect(adapter.transcribe(transcriptionRequest(), new AbortController().signal))
      .rejects.toMatchObject({
        failure: { code, retryable },
      });
  });

  it("performs no I/O during construction and exposes ASR only on its model", () => {
    const { media, registration } = registrationFor();
    expect(media.requests).toHaveLength(0);
    expect(registration.descriptor.capabilities).toContain("transcription");
    expect(registration.createTranscription).toBeTypeOf("function");

    const textModel = PROFILE.models.find(({ model_id }) => model_id === "glm-5.2")!;
    const clock = new Clock();
    const concurrency = new ProviderConcurrencyRegistry(clock);
    const control = new ControlHttp();
    expect(() => registration.createTranscription!(textModel, {
      concurrency,
      http: control as never,
      profile: PROFILE,
      snapshot_id: SNAPSHOT_ID,
    })).toThrowError(new TypeError("Token Plan registration is invalid"));
  });

  it("maps resource, transport, cancellation, and deadline failures without leaking details", async () => {
    const resourceFailure = adapterFor({
      resources: {
        async resolve() { throw new Error("private resource path"); },
      },
    });
    await expect(resourceFailure.adapter.transcribe(
      transcriptionRequest(),
      new AbortController().signal,
    )).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID", detail: "Provider operation failed" },
    });

    const transportFailure = adapterFor();
    transportFailure.media.error = new Error("private upstream endpoint");
    await expect(transportFailure.adapter.transcribe(
      transcriptionRequest(),
      new AbortController().signal,
    )).rejects.toMatchObject({
      failure: { code: "UPSTREAM_UNAVAILABLE", detail: "Provider operation failed" },
    });

    const cancelled = adapterFor();
    const controller = new AbortController();
    controller.abort();
    await expect(cancelled.adapter.transcribe(transcriptionRequest(), controller.signal))
      .rejects.toMatchObject({ failure: { code: "CANCELLED", phase: "cancel" } });

    const unsafeDeadline = adapterFor({ clock: new UnsafeClock() });
    await expect(unsafeDeadline.adapter.transcribe(
      transcriptionRequest(),
      new AbortController().signal,
    )).rejects.toMatchObject({ failure: { code: "CONFIG_INVALID", phase: "configure" } });
  });

  it("rejects exact selection drift, unreviewed model construction, and generic HTTP rejection", async () => {
    const selectionDrift = adapterFor();
    await expect(selectionDrift.adapter.transcribe(transcriptionRequest({
      selection: {
        model_id: MODEL.model_id,
        profile_id: PROFILE.profile_id,
        provider_id: "token-plan-other",
      },
    }), new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "CAPABILITY_UNAVAILABLE", phase: "configure" },
    });

    const rejected = adapterFor();
    rejected.media.response = jsonResponse(400, { error: "redacted" });
    await expect(rejected.adapter.transcribe(
      transcriptionRequest(),
      new AbortController().signal,
    )).rejects.toMatchObject({ failure: { code: "UPSTREAM_REJECTED", retryable: false } });

    const dependencies = registrationFor();
    expect(() => new TokenPlanAsrAdapter(PROFILE, {
      ...MODEL,
      capabilities: ["text"],
    }, {
      clock: dependencies.clock,
      concurrency: dependencies.concurrency,
      http: dependencies.media,
      resources,
      snapshot_id: SNAPSHOT_ID,
    })).toThrowError(new TypeError("Token Plan ASR adapter configuration is invalid"));
  });
});

function registrationFor(options: {
  readonly clock?: ProviderSemaphoreClock;
  readonly media?: MediaHttp;
  readonly resources?: DirectMediaResourceResolver;
} = {}) {
  const clock = options.clock ?? new Clock();
  const concurrency = new ProviderConcurrencyRegistry(clock);
  const control = new ControlHttp();
  const media = options.media ?? new MediaHttp();
  const registration = createTokenPlanRegistration({
    clock,
    concurrency,
    http: control,
    profile: PROFILE,
    snapshot_id: SNAPSHOT_ID,
    vision: { http: media, resources: options.resources ?? resources },
  });
  return { clock, concurrency, control, media, registration };
}

function adapterFor(options: Parameters<typeof registrationFor>[0] = {}) {
  const values = registrationFor(options);
  const adapter = values.registration.createTranscription!(MODEL, {
    concurrency: values.concurrency,
    http: values.control as never,
    profile: PROFILE,
    snapshot_id: SNAPSHOT_ID,
  });
  return { ...values, adapter };
}

function transcriptionRequest(overrides: Record<string, unknown> = {}) {
  return audioTranscriptionRequestSchema.parse({
    audio: {
      digest: "a".repeat(64),
      id: "res_01j80000000000000000000000",
      schema_version: 1,
      task_id: TASK_ID,
    },
    correlation_id: "correlation_01j80000000000000000000000",
    language_hints: [],
    selection: {
      model_id: MODEL.model_id,
      profile_id: PROFILE.profile_id,
      provider_id: PROFILE.provider_id,
    },
    task_id: TASK_ID,
    ...overrides,
  });
}

function jsonResponse(status: number, value: unknown): ProviderHttpResponse {
  return {
    body: new TextEncoder().encode(JSON.stringify(value)),
    headers: {},
    status,
  };
}

it("decodes real Token Plan mirrored ASR metadata without losing or trusting conflicting text",async()=>{
 const {adapter,media}=adapterFor(),sentence={sentence_id:1,begin_time:1240,end_time:3520,text:"你好，我们一起去散步吧。",channel_id:0,speaker_id:null,sentence_end:true,words:[{begin_time:1240,end_time:1680,text:"你好",punctuation:"，",fixed:true,speaker_id:null}]};
 const body={sentence,text:sentence.text,request_id:"live-asr-request",output:{sentence,text:sentence.text,request_id:"live-asr-request"},model:"asr-backend",usage:{audio_seconds:"not available"}};
 media.response=jsonResponse(200,body);
 await expect(adapter.transcribe(transcriptionRequest(),new AbortController().signal)).resolves.toMatchObject({transcript:sentence.text,reported_model_id:"asr-backend"});
 media.response=jsonResponse(200,{...body,text:"conflicting mirror"});
 await expect(adapter.transcribe(transcriptionRequest(),new AbortController().signal)).rejects.toMatchObject({failure:{code:"OUTPUT_INVALID"}});
});
