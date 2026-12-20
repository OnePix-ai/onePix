import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import type {
  ArtifactPutRequest,
  ArtifactStore,
  CapabilitySelection,
  Clock,
  TaskStore,
} from "@onepix/application";
import {
  artifactRecordSchema,
  artifactRefSchema,
  resourceRefSchema,
  templateBundleRefSchema,
  type ArtifactRecord,
  type TaskId,
} from "@onepix/domain";
import type {
  ProviderRegistryLease,
  SpeechSynthesisPort,
  SpeechSynthesisRequest,
  TextGenerationPort,
  WorkflowExecutionPort,
} from "@onepix/model-ports";
import {
  ProviderOperationError,
  providerProfileIdSchema,
} from "@onepix/model-ports";
import {
  createProviderConfigSnapshot,
  createProviderFailure,
} from "@onepix/provider-adapters";

import {
  StandardArtifactManifestRegistry,
  StandardMediaService,
} from "../src/utility/standard/media-service.js";
import { mapProviderFailure, StandardContentService } from
  "../src/utility/standard/content-service.js";
import {
  createUtilityStandardServices,
  type UtilityStandardServiceDependencies,
} from "../src/utility/standard/services.js";
import {
  StandardVisualService,
  UtilityStandardCapabilityRegistry,
} from "../src/utility/standard/visual-service.js";

const defaultTemplate = templateBundleRefSchema.parse({
  digest: "732df21df6937ce2aa063cbbc99c2081750a3ee85658f24adeb9b11b99c33b5e",
  id: "onepix.1080x1920.image-default",
  version: "1.0.0",
});
const taskId = "task_01k00000000000000000000000" as TaskId;
const fixtureProfileId =
  "provider_profile_00000000000000000000000000";
const fixtureTextSelection = Object.freeze({
  model_id: "fixture",
  profile_id: fixtureProfileId,
  provider_id: "deterministic",
}) satisfies CapabilitySelection;
const fixtureSpeechSelection = Object.freeze({
  model_id: "fixture",
  profile_id: fixtureProfileId,
  provider_id: "deterministic",
}) satisfies CapabilitySelection;
const fixtureVisualSelection = Object.freeze({
  model_id: "fixture",
  profile_id: fixtureProfileId,
  provider_id: "deterministic",
}) satisfies CapabilitySelection;
const fixtureImageAliasSelection = Object.freeze({
  model_id: "wan2.7-image",
  profile_id: "provider_profile_00000000000000000000000001",
  provider_id: "dashscope",
}) satisfies CapabilitySelection;

function standardDraft(
  text: string,
  template?: {
    readonly digest: string;
    readonly id: string;
    readonly version: string;
  },
) {
  return {
    mode: "fixed" as const,
    schema_version: 2 as const,
    speech: {
      mode: "direct" as const,
      selection: fixtureSpeechSelection,
    },
    ...(template === undefined ? {} : { template }),
    text,
    text_selection: fixtureTextSelection,
    visual: fixtureVisualSelection,
  };
}

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

it("transfers both authenticated HappyWan artifacts across result parsing and consumes each proof once", () => {
  const registry = new StandardArtifactManifestRegistry();
  const task = "task_authenticated_happywan";
  const artifact = artifactRefSchema.parse({ schema_version: 1, task_id: task, id: `art_${"a".repeat(26)}`, digest: "a".repeat(64), kind: "video" });
  const last_frame = artifactRefSchema.parse({ ...artifact, id: `art_${"b".repeat(26)}`, digest: "b".repeat(64), kind: "image" });
  const result = { artifact, last_frame };
  const parsed = structuredClone(result);
  for (const ref of [artifact, last_frame]) {
    const path = `media/${ref.id}.${ref.kind === "video" ? "mov" : "jpg"}`;
    registry.restoreProviderResult(result, ref, artifactRecordSchema.parse({
      schema_version: 1, created_at: "2026-12-09T00:00:00Z", path, task_id: task, kind: ref.kind, sha256: ref.digest, size: 40,
    }));
  }
  registry.transferRestoredProviderResult(result, parsed);
  expect(registry.consumeRestoredProviderResult(parsed, artifact)?.sha256).toBe(artifact.digest);
  expect(registry.consumeRestoredProviderResult(parsed, last_frame)?.sha256).toBe(last_frame.digest);
  expect(registry.consumeRestoredProviderResult(parsed, last_frame)).toBeUndefined();
});

function memoryArtifacts(clock: Clock): ArtifactStore {
  const records: ArtifactRecord[] = [];
  const bytes = new Map<string, Uint8Array>();
  return {
    async get(ownedTaskId, path) {
      return bytes.get(`${ownedTaskId}:${path}`);
    },
    async list(ownedTaskId) {
      return records.filter((record) => record.task_id === ownedTaskId);
    },
    async put(input: ArtifactPutRequest) {
      const existing = records.find(
        (record) =>
          record.task_id === input.task_id &&
          record.path === input.path,
      );
      if (existing !== undefined) return existing;
      const record = artifactRecordSchema.parse({
        created_at: clock.now().toISOString(),
        kind: input.kind,
        path: input.path,
        schema_version: 1,
        sha256: digest(input.bytes),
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
  };
}

function utilityStandardFixture(options: {
  readonly audit?: (operation: string) => void;
  readonly fixtureCapabilities: boolean;
  readonly composition?: import("@onepix/pipelines").FullPipelineCompositionPort;
  readonly speech?: SpeechSynthesisPort;
  readonly templateInputs?: readonly ("image" | "video")[];
  readonly text?: TextGenerationPort;
} = { fixtureCapabilities: true }) {
  const clock = { now: () => new Date("2026-07-26T00:00:00.000Z") };
  const artifactStore = memoryArtifacts(clock);
  const externalRequests: unknown[] = [];
  let sequence = 0;
  const dependencies: UtilityStandardServiceDependencies = {
    ...(options.composition ? { composition: options.composition } : {}),
    artifactStore,
    bundleLoader: {
      async load(id, version, bundleDigest) {
        return {
          manifest: {
            agentMetadata: {
              compatibleInputs: [...(options.templateInputs ?? [])],
              summary: "Fixture bundle.",
              tags: ["fixture"],
              visualTraits: ["fixture"],
            },
            assets: [],
            capabilities: {
              inputs: [...(options.templateInputs ?? [])],
              media: [...(options.templateInputs ?? [])],
            },
            canvas: { dpr: 1, height: 1920, width: 1080 },
            category: "image",
            digest: bundleDigest,
            displayName: "Fixture",
            entry: "index.html",
            files: [{
              license: "Apache-2.0",
              mediaType: "text/html",
              path: "index.html",
              sha256: "a".repeat(64),
              size: 1,
            }],
            fonts: [],
            hidden: false,
            id,
            parameters: {},
            schemaVersion: 1,
            version,
          },
        };
      },
    },
    clock,
    fixtureCapabilities: options.fixtureCapabilities,
    fixtureCapabilityAudit: options.audit,
    fixtureVideoBytes: new Uint8Array([0, 0, 0, 0]),
    ids: {
      nextArtifactId: () =>
        `art_${(sequence++).toString(36).padStart(26, "0")}`,
      nextCorrelationId: () =>
        `correlation_${(sequence++).toString(36).padStart(26, "0")}`,
      nextExternalTaskRef: () =>
        `fixture.${(sequence++).toString(36).padStart(26, "0")}`,
      nextRenderRequestId: () =>
        `render_${(sequence++).toString(36).padStart(26, "0")}`,
    },
    renderBridge: {
      async render(payload) {
        externalRequests.push(payload);
        throw new TypeError("Render bridge is not used by this fixture");
      },
    },
    runtimeResolver: async () => {
      throw new TypeError("FFmpeg is not used by this fixture");
    },
    taskStore: {
      async saveMetadata() {},
      async saveStoryboard() {},
    } as Pick<TaskStore, "saveMetadata" | "saveStoryboard">,
    templateCatalog: {
      async list() {
        return [
          {
            digest: "b".repeat(64),
            id: defaultTemplate.id,
            version: "0.9.0",
          },
          defaultTemplate,
        ];
      },
    },
    utilityRoot: "/tmp/onepix-standard-unit",
    ...(options.speech === undefined ? {} : { speech: options.speech }),
    ...(options.text === undefined ? {} : { text: options.text }),
  };
  return {
    ...createUtilityStandardServices(dependencies),
    artifactStore,
    externalRequests,
  };
}

function speechRequest(
  text: string,
  selection: CapabilitySelection = fixtureSpeechSelection,
): SpeechSynthesisRequest & { readonly selection: CapabilitySelection } {
  return {
    budget: { max_duration_seconds: 60, max_text_characters: 1_000 },
    correlation_id: "correlation_01k00000000000000000000000",
    format: "wav",
    speed: 1,
    selection,
    task_id: taskId,
    text,
    voice: "fixture-voice",
  };
}

function publishingSpeech(
  artifactStore: ArtifactStore,
  identity: string,
  calls: SpeechSynthesisRequest[],
): SpeechSynthesisPort {
  return Object.freeze({
    async synthesize(request: SpeechSynthesisRequest) {
      calls.push(request);
      const bytes = new TextEncoder().encode(`speech:${identity}:${request.text}`);
      const record = await artifactStore.put({
        bytes,
        kind: "audio",
        path: `speech/${identity}.wav`,
        task_id: request.task_id,
      });
      return {
        adapter: { id: identity, version: "1.0.0" },
        artifact: {
          digest: record.sha256,
          id: `art_${identity.padEnd(26, "0").slice(0, 26)}`,
          kind: "audio" as const,
          schema_version: 1 as const,
          task_id: request.task_id,
        },
        channels: 1,
        diagnostics: [],
        duration_seconds: 0.25,
        format: request.format,
        sample_rate: 24_000,
      };
    },
  });
}

describe("Utility Standard service assembly", () => {
  it("gives the visual worker independent per-shot scene constraints without treating them as spoken words",async()=>{
    const requests:Parameters<TextGenerationPort["generate"]>[0][]=[],text:TextGenerationPort={generate:async request=>{requests.push(request);return{adapter:{id:"fixture-text",version:"1.0.0"},diagnostics:[],response_format:"json",response:{prompts:["The red windmill turns.","A quiet landscape."]}};}};
    const content=new StandardContentService({ids:{nextCorrelationId:()=>"correlation_01k00000000000000000000000"},selection:fixtureTextSelection,text});
    const visual_intents=[{shot_id:"windmill",intent:"Rotate the red windmill blades clockwise; keep the camera steady."},{shot_id:"landscape",intent:""}];
    const request={task_id:taskId,category:"video"as const,min_words:1,max_words:60,narrations:["A spoken line.",""],source_text:"Make the authored two-shot film.",selection:fixtureTextSelection,visual_intents};
    const before=structuredClone(request);expect(await content.visualPrompts(request,new AbortController().signal)).toHaveLength(2);
    expect(requests[0]!.prompt).toContain("visual_intents");expect(requests[0]!.prompt).toContain("visual and motion constraints");expect(requests[0]!.prompt).toContain("never use them as narration or on-screen text");
    expect(JSON.parse(requests[0]!.prompt.split("\nINPUT\n")[1]!)).toEqual(request);expect(requests[0]!.max_output_tokens).toBe(32768);expect(request).toEqual(before);
    const {visual_intents:_intents,...legacy}=request;await content.visualPrompts(legacy,new AbortController().signal);
    expect(JSON.parse(requests[1]!.prompt.split("\nINPUT\n")[1]!)).toEqual(legacy);
  });
  it.each([
    ["invalid_request", "invalid request parameters"], ["permission", "access permissions"],
    ["quota", "quota or account balance"], ["content_policy", "content policy"],
    ["upstream", "upstream processing failure"], ["unknown", "unknown"],
  ])("shows only a finite DashScope video terminal category: %s", (category, reason) => {
    const failure = createProviderFailure({ adapter: { id: "aliyun-token-plan", version: "1.0.0" }, code: "UPSTREAM_REJECTED", correlation_id: "correlation_01k00000000000000000000000", detail: `DASHSCOPE_VIDEO_TERMINAL_FAILURE:${category}`, model_id: "video-model", phase: "poll", provider_id: "token-plan", retryable: false });
    expect(mapProviderFailure(failure, "Video")).toEqual({ code: "PROVIDER_REJECTED", message: `Video provider rejected the task (reason: ${reason})`, retryable: false });
  });

  it("does not show unrecognized terminal detail or apply DashScope video categories to other adapters", () => {
    for (const [adapter, detail] of [["aliyun-token-plan", "DASHSCOPE_VIDEO_TERMINAL_FAILURE:secret-value"], ["other-video", "DASHSCOPE_VIDEO_TERMINAL_FAILURE:content_policy"]]) {
      const failure = createProviderFailure({ adapter: { id: adapter!, version: "1.0.0" }, code: "UPSTREAM_REJECTED", correlation_id: "correlation_01k00000000000000000000000", detail: detail!, phase: "poll", provider_id: "video-provider", retryable: false });
      expect(mapProviderFailure(failure, "Video")).toEqual({ code: "PROVIDER_REJECTED", message: "Video provider rejected the request", retryable: false });
    }
  });

  it.each([
    ["download-policy-denied", /policy/i],
    ["download-timeout", /timed out/i],
    ["download-unavailable", /connect|network|unreachable/i],
    ["download-integrity", /integrity/i],
    ["verification-probe-failed", /probe/i],
    ["verification-storage-failed", /stor|sav/i],
    ["verification-decode-failed", /decod/i],
  ] as const)("identifies a video result failure without losing its provider diagnostic: %s", (kind, reason) => {
    for (const [provider_id, id] of [["aliyun-token-plan", "aliyun-token-plan"], ["dashscope", "dashscope-media"]] as const) {
      const failure = createProviderFailure({
        adapter: { id, version: "1.0.0" }, provider_id, phase: "download", code: "DOWNLOAD_FAILED",
        correlation_id: "correlation_01k00000000000000000000000", retryable: false,
        detail: `DASHSCOPE_VIDEO_MATERIALIZATION_FAILED:${kind}`,
      });
      expect(mapProviderFailure(failure, "Video")).toEqual({
        code: "PROVIDER_TRANSIENT", retryable: false, message: expect.stringMatching(reason),
        diagnostic: { provider: {
          code: "DOWNLOAD_FAILED", phase: "download", provider_id,
          correlation_id: "correlation_01k00000000000000000000000",
        } },
      });
    }
  });

  it("keeps unclassified video result failures distinct from outages and ignores untrusted details", () => {
    const failure = createProviderFailure({
      adapter: { id: "dashscope-media", version: "1.0.0" }, provider_id: "dashscope",
      phase: "download", code: "DOWNLOAD_FAILED", retryable: true,
      correlation_id: "correlation_01k00000000000000000000000",
      detail: "DASHSCOPE_VIDEO_MATERIALIZATION_FAILED:verification-probe-failed",
    });
    for (const change of [
      { detail: "DashScope video operation failed" },
      { detail: "DASHSCOPE_VIDEO_MATERIALIZATION_FAILED:constructor" },
      { detail: `${failure.detail}\nhttps://private.example/result?token=secret` },
      { adapter: { id: "other-video", version: "1.0.0" } },
      { provider_id: "other-video" },
      { phase: "poll" as const },
    ]) {
      const error = mapProviderFailure({ ...failure, ...change }, "Video");
      expect(error).toMatchObject({
        message: "Video result download or validation failed", retryable: true,
        diagnostic: { provider: { code: "DOWNLOAD_FAILED" } },
      });
      expect(JSON.stringify(error)).not.toMatch(/private|secret|https|DASHSCOPE_VIDEO/);
    }
  });

  it.each([
    ["invalid_request","invalid request parameters"],["permission","access permissions"],["quota","quota or account balance"],
    ["content_policy","content policy"],["upstream","upstream processing failure"],["unknown","unknown"],
  ])("shows a finite Video initial HTTP rejection reason: %s",(category,reason)=>{
    const failure=createProviderFailure({adapter:{id:"aliyun-token-plan",version:"1.0.0"},code:"UPSTREAM_REJECTED",correlation_id:"correlation_01k00000000000000000000000",detail:`DASHSCOPE_VIDEO_SUBMIT_REJECTION:400:${category}`,phase:"submit",provider_id:"aliyun-token-plan",retryable:false});
    expect(mapProviderFailure(failure,"Video")).toEqual({code:"PROVIDER_REJECTED",message:`Video provider rejected the request (HTTP 400; reason: ${reason})`,retryable:false});
  });

  it("never exposes unrecognized submit error details or treats them as another adapter's Video refusal",()=>{
    for(const [adapter,phase,detail] of [["aliyun-token-plan","submit","DASHSCOPE_VIDEO_SUBMIT_REJECTION:400:private"],["other-video","submit","DASHSCOPE_VIDEO_SUBMIT_REJECTION:400:permission"],["aliyun-token-plan","poll","DASHSCOPE_VIDEO_SUBMIT_REJECTION:400:permission"],["aliyun-token-plan","submit","DASHSCOPE_VIDEO_SUBMIT_REJECTION:999:permission"]] as const){
      const failure=createProviderFailure({adapter:{id:adapter,version:"1.0.0"},code:"UPSTREAM_REJECTED",correlation_id:"correlation_01k00000000000000000000000",detail,phase,provider_id:"video-provider",retryable:false});
      expect(mapProviderFailure(failure,"Video").message).toBe("Video provider rejected the request");
    }
  });

  it("reports only recognized Ark video submit limits while keeping them retryable", () => {
    const failure = createProviderFailure({adapter:{id:"volcengine-agent-plan",version:"1.0.0"},provider_id:"volcengine-agent-plan",
      phase:"submit",code:"RATE_LIMITED",retryable:true,correlation_id:"correlation_01k00000000000000000000000",detail:"ARK_VIDEO_RATE_LIMIT:plan_quota"});
    expect(mapProviderFailure(failure,"Video")).toEqual({code:"PROVIDER_RATE_LIMITED",retryable:true,message:"The video provider reports that the Agent Plan quota is exhausted"});
    for (const change of [{phase:"poll" as const},{detail:"ARK_VIDEO_RATE_LIMIT:plan_quota\nprivate"},{adapter:{id:"another",version:"1.0.0"}},{provider_id:"another"}]) {
      expect(mapProviderFailure({...failure,...change},"Video").message).toBe("Video provider rate limit exceeded");
    }
  });

  it("shows a safe HTTP status for a rejected Provider request", () => {
    expect(mapProviderFailure(createProviderFailure({
      adapter: { id: "fixture-image", version: "1.0.0" },
      code: "OUTPUT_INVALID",
      correlation_id: "correlation_01k00000000000000000000000",
      detail: "Authorization: Bearer visual-secret https://private.example/result",
      model_id: "image-model",
      phase: "decode",
      provider_id: "image-provider",
      retryable: false,
    }), "Vision")).toMatchObject({
      code: "PROVIDER_REJECTED",
      message: "Vision provider returned invalid output (phase: decode)",
    });
    expect(mapProviderFailure(createProviderFailure({
      adapter: { id: "fixture-image", version: "1.0.0" },
      code: "CONFIG_INVALID",
      correlation_id: "correlation_01k00000000000000000000000",
      detail: "Authorization: Bearer visual-secret",
      model_id: "image-model",
      phase: "configure",
      provider_id: "image-provider",
      retryable: false,
    }), "Vision")).toMatchObject({
      code: "CONFIG_MISSING",
      message: "Vision provider configuration or request is invalid (phase: configure)",
    });
    expect(mapProviderFailure(createProviderFailure({
      adapter: { id: "fixture-image", version: "1.0.0" },
      code: "UPSTREAM_UNAVAILABLE",
      correlation_id: "correlation_01k00000000000000000000000",
      detail: "DASHSCOPE_IMAGE_MATERIALIZATION_FAILED:host=dashscope-result-sz[.]oss-cn-shenzhen[.]aliyuncs[.]com:kind=download-policy-denied",
      model_id: "image-model",
      phase: "download",
      provider_id: "image-provider",
      retryable: false,
    }), "Vision")).toMatchObject({
      code: "PROVIDER_TRANSIENT",
      message: "Vision result download or validation failed (host: dashscope-result-sz.oss-cn-shenzhen.aliyuncs.com; kind: download-policy-denied)",
    });
    expect(mapProviderFailure(createProviderFailure({
      adapter: { id: "fixture-speech", version: "1.0.0" },
      code: "UPSTREAM_REJECTED",
      correlation_id: "correlation_01k00000000000000000000000",
      detail: "HTTP 400",
      model_id: "speech-model",
      phase: "submit",
      provider_id: "speech-provider",
      retryable: false,
    }), "Speech")).toMatchObject({
      code: "PROVIDER_REJECTED",
      message: "Speech provider rejected the request (HTTP 400)",
    });
    expect(mapProviderFailure(createProviderFailure({
      adapter: { id: "fixture-speech", version: "1.0.0" },
      code: "OUTPUT_INVALID",
      correlation_id: "correlation_01k00000000000000000000000",
      detail: "Speech provider operation failed",
      model_id: "speech-model",
      phase: "decode",
      provider_id: "speech-provider",
      retryable: false,
    }), "Speech")).toMatchObject({
      code: "PROVIDER_REJECTED",
      message: "Speech provider returned invalid output",
    });
    expect(mapProviderFailure(createProviderFailure({
      adapter: { id: "fixture-speech", version: "1.0.0" },
      code: "OUTPUT_INVALID",
      correlation_id: "correlation_01k00000000000000000000000",
      detail: "TTS_RESPONSE_DECODE_INVALID:application/json",
      model_id: "speech-model",
      phase: "decode",
      provider_id: "speech-provider",
      retryable: false,
    }), "Speech")).toMatchObject({
      message: "Speech provider returned invalid output (Content-Type: application/json)",
    });
    expect(mapProviderFailure(createProviderFailure({
      adapter: { id: "fixture-speech", version: "1.0.0" },
      code: "OUTPUT_INVALID",
      correlation_id: "correlation_01k00000000000000000000000",
      detail: "TTS_JSON_RESPONSE_AUDIO_URL:output.audio_url:https-valid",
      model_id: "speech-model",
      phase: "decode",
      provider_id: "speech-provider",
      retryable: false,
    }), "Speech")).toMatchObject({
      message: "Speech provider returned an audio URL instead of audio bytes (schema: output.audio_url; URL class: https-valid)",
    });
    expect(mapProviderFailure(createProviderFailure({
      adapter: { id: "fixture-speech", version: "1.0.0" },
      code: "OUTPUT_INVALID",
      correlation_id: "correlation_01k00000000000000000000000",
      detail: "TTS_JSON_RESPONSE_PROVIDER_ERROR",
      model_id: "speech-model",
      phase: "decode",
      provider_id: "speech-provider",
      retryable: false,
    }), "Speech")).toMatchObject({
      message: "Speech provider returned an error envelope with HTTP 2xx",
    });
    expect(mapProviderFailure(createProviderFailure({
      adapter: { id: "fixture-speech", version: "1.0.0" },
      code: "OUTPUT_INVALID",
      correlation_id: "correlation_01k00000000000000000000000",
      detail: "TTS_JSON_RESPONSE_OUTPUT_ENVELOPE",
      model_id: "speech-model",
      phase: "decode",
      provider_id: "speech-provider",
      retryable: false,
    }), "Speech")).toMatchObject({
      message: "Speech provider returned an unsupported JSON output envelope",
    });
    expect(mapProviderFailure(createProviderFailure({
      adapter: { id: "fixture-speech", version: "1.0.0" },
      code: "OUTPUT_INVALID",
      correlation_id: "correlation_01k00000000000000000000000",
      detail: "TTS_JSON_RESPONSE_AUDIO_DATA",
      model_id: "speech-model",
      phase: "decode",
      provider_id: "speech-provider",
      retryable: false,
    }), "Speech")).toMatchObject({
      message: "Speech provider returned unsupported JSON audio data",
    });
    expect(mapProviderFailure(createProviderFailure({
      adapter: { id: "fixture-speech", version: "1.0.0" },
      code: "OUTPUT_INVALID",
      correlation_id: "correlation_01k00000000000000000000000",
      detail: "TTS_AUDIO_RETRIEVAL_FAILED:policy-denied",
      model_id: "speech-model",
      phase: "decode",
      provider_id: "speech-provider",
      retryable: false,
    }), "Speech")).toMatchObject({
      message: "Speech audio download was blocked by the result-source policy or upstream connection",
    });
    expect(mapProviderFailure(createProviderFailure({
      adapter: { id: "fixture-speech", version: "1.0.0" },
      code: "OUTPUT_INVALID",
      correlation_id: "correlation_01k00000000000000000000000",
      detail: "TTS_AUDIO_RETRIEVAL_FAILED:policy-denied:host=dashscope-result.audio.oss-cn-beijing.aliyuncs.com",
      model_id: "speech-model",
      phase: "decode",
      provider_id: "speech-provider",
      retryable: false,
    }), "Speech")).toMatchObject({
      message: "Speech audio download was blocked by the result-source policy or upstream connection (host: dashscope-result.audio.oss-cn-beijing.aliyuncs.com)",
    });
    expect(mapProviderFailure(createProviderFailure({
      adapter: { id: "fixture-speech", version: "1.0.0" },
      code: "OUTPUT_INVALID",
      correlation_id: "correlation_01k00000000000000000000000",
      detail: "TTS_AUDIO_FINALIZATION_FAILED:output-duration-invalid",
      model_id: "speech-model",
      phase: "decode",
      provider_id: "speech-provider",
      retryable: false,
    }), "Speech")).toMatchObject({
      message: "Speech audio finalization produced invalid duration metadata",
    });
    expect(mapProviderFailure(createProviderFailure({
      adapter: { id: "fixture-speech", version: "1.0.0" },
      code: "OUTPUT_INVALID",
      correlation_id: "correlation_01k00000000000000000000000",
      detail: "TTS_AUDIO_FINALIZATION_FAILED:output-probe-process-invalid",
      model_id: "speech-model",
      phase: "decode",
      provider_id: "speech-provider",
      retryable: false,
    }), "Speech")).toMatchObject({
      message: "Speech audio finalization could not run FFprobe",
    });
    expect(mapProviderFailure(createProviderFailure({
      adapter: { id: "fixture-speech", version: "1.0.0" },
      code: "OUTPUT_INVALID",
      correlation_id: "correlation_01k00000000000000000000000",
      detail: "TTS_AUDIO_FINALIZATION_FAILED:output-probe-output-invalid",
      model_id: "speech-model",
      phase: "decode",
      provider_id: "speech-provider",
      retryable: false,
    }), "Speech")).toMatchObject({
      message: "Speech audio finalization received invalid FFprobe output",
    });
    expect(mapProviderFailure(createProviderFailure({
      adapter: { id: "fixture-speech", version: "1.0.0" },
      code: "OUTPUT_INVALID",
      correlation_id: "correlation_01k00000000000000000000000",
      detail: "TTS_FINALIZED_RESULT_INVALID:duration-budget",
      model_id: "speech-model",
      phase: "decode",
      provider_id: "speech-provider",
      retryable: false,
    }), "Speech")).toMatchObject({
      message: "Speech audio exceeds the task duration budget",
    });
    expect(mapProviderFailure(createProviderFailure({
      adapter: { id: "fixture-speech", version: "1.0.0" },
      code: "OUTPUT_INVALID",
      correlation_id: "correlation_01k00000000000000000000000",
      detail: "SPEECH_WRAPPER_RESULT_INVALID:adapter",
      model_id: "speech-model",
      phase: "decode",
      provider_id: "speech-provider",
      retryable: false,
    }), "Speech")).toMatchObject({
      message: "Speech result adapter identity does not match the selected provider",
    });
    expect(mapProviderFailure(createProviderFailure({
      adapter: { id: "fixture-speech", version: "1.0.0" },
      code: "OUTPUT_INVALID",
      correlation_id: "correlation_01k00000000000000000000000",
      detail: "SPEECH_OUTPUT_FAILURE_CLASS:provider-generic",
      model_id: "speech-model",
      phase: "decode",
      provider_id: "speech-provider",
      retryable: false,
    }), "Speech")).toMatchObject({
      message: "Speech provider returned invalid output before a specific diagnostic was available",
    });
    expect(mapProviderFailure(createProviderFailure({
      adapter: { id: "fixture-speech", version: "1.0.0" },
      code: "OUTPUT_INVALID",
      correlation_id: "correlation_01k00000000000000000000000",
      detail: "SPEECH_OUTPUT_FAILURE_CLASS:diagnostic",
      model_id: "speech-model",
      phase: "decode",
      provider_id: "speech-provider",
      retryable: false,
    }), "Speech")).toMatchObject({
      message: "Speech synthesis reported invalid media output",
    });
    expect(mapProviderFailure(createProviderFailure({
      adapter: { id: "fixture-speech", version: "1.0.0" },
      code: "OUTPUT_INVALID",
      correlation_id: "correlation_01k00000000000000000000000",
      detail: "SPEECH_OUTPUT_FAILURE_CLASS:tts",
      model_id: "speech-model",
      phase: "decode",
      provider_id: "speech-provider",
      retryable: false,
    }), "Speech")).toMatchObject({
      message: "Speech TTS adapter returned an unclassified invalid output",
    });
    expect(mapProviderFailure(createProviderFailure({
      adapter: { id: "fixture-speech", version: "1.0.0" },
      code: "OUTPUT_INVALID",
      correlation_id: "correlation_01k00000000000000000000000",
      detail: "SPEECH_OUTPUT_FAILURE_CLASS:tts-retrieval",
      model_id: "speech-model",
      phase: "decode",
      provider_id: "speech-provider",
      retryable: false,
    }), "Speech")).toMatchObject({
      message: "Speech TTS audio retrieval returned an unclassified invalid output",
    });
    expect(mapProviderFailure(createProviderFailure({
      adapter: { id: "fixture-speech", version: "1.0.0" },
      code: "OUTPUT_INVALID",
      correlation_id: "correlation_01k00000000000000000000000",
      detail: "SPEECH_OUTPUT_FAILURE_CLASS:tts-response",
      model_id: "speech-model",
      phase: "decode",
      provider_id: "speech-provider",
      retryable: false,
    }), "Speech")).toMatchObject({
      message: "Speech TTS response decoding returned an unclassified invalid output",
    });
    expect(mapProviderFailure(createProviderFailure({
      adapter: { id: "fixture-speech", version: "1.0.0" },
      code: "OUTPUT_INVALID",
      correlation_id: "correlation_01k00000000000000000000000",
      detail: "SPEECH_OUTPUT_FAILURE_CLASS:tts-finalization",
      model_id: "speech-model",
      phase: "decode",
      provider_id: "speech-provider",
      retryable: false,
    }), "Speech")).toMatchObject({
      message: "Speech TTS audio finalization returned an unclassified invalid output",
    });
    expect(mapProviderFailure(createProviderFailure({
      adapter: { id: "fixture-speech", version: "1.0.0" },
      code: "OUTPUT_INVALID",
      correlation_id: "correlation_01k00000000000000000000000",
      detail: "SPEECH_OUTPUT_FAILURE_CLASS:workflow",
      model_id: "speech-model",
      phase: "decode",
      provider_id: "speech-provider",
      retryable: false,
    }), "Speech")).toMatchObject({
      message: "Speech workflow returned an unclassified invalid output",
    });
    expect(mapProviderFailure(createProviderFailure({
      adapter: { id: "fixture-speech", version: "1.0.0" },
      code: "OUTPUT_INVALID",
      correlation_id: "correlation_01k00000000000000000000000",
      detail: "SPEECH_OUTPUT_FAILURE_CLASS:other",
      model_id: "speech-model",
      phase: "decode",
      provider_id: "speech-provider",
      retryable: false,
    }), "Speech")).toMatchObject({
      message: "Speech provider returned an unclassified invalid output",
    });
    expect(mapProviderFailure(createProviderFailure({
      adapter: { id: "fixture-speech", version: "1.0.0" },
      code: "OUTPUT_INVALID",
      correlation_id: "correlation_01k00000000000000000000000",
      detail: "TTS_RESPONSE_METADATA_INVALID:keys",
      model_id: "speech-model",
      phase: "decode",
      provider_id: "speech-provider",
      retryable: false,
    }), "Speech")).toMatchObject({
      message: "Speech provider returned structurally invalid HTTP response metadata (class: keys)",
    });
  });

  it.each([false, true])("routes V2 Text through an exact profile and never reads retained defaults (fixtures=%s)", async (fixtureCapabilities) => {
    const fixture = utilityStandardFixture({ fixtureCapabilities });
    const profileA = "provider_profile_01k00000000000000000000001";
    const profileB = "provider_profile_01k00000000000000000000002";
    const selected = {
      model_id: "shared-text",
      profile_id: profileB,
      provider_id: "shared-provider",
    };
    const resolved: unknown[] = [];
    const snapshot = createProviderConfigSnapshot({
      defaults: {},
      profiles: [],
      revision: 81,
      agent_defaults: {},
      schema_version: 6,
    });
    const model = {
      adapter: { id: "fixture-text", version: "1.0.0" },
      capabilities: ["text" as const],
      input_modalities: ["text" as const],
      model_id: "shared-text",
      output_modalities: ["text" as const],
      parameter_schema: {},
      provider_id: "shared-provider",
      verified: true,
      version: "2026-08-15",
    };
    const lease = {
      catalog: [
        { alias: "A", model, profile_id: profileA },
        { alias: "B", model, profile_id: profileB },
      ],
      get defaults(): never {
        throw new Error("V2 runtime read defaults");
      },
      release() {},
      resolveImage() { throw new Error("Unexpected Image resolution"); },
      resolveSpeech() { throw new Error("Unexpected Speech resolution"); },
      resolveTranscription() { throw new Error("Unexpected Transcription resolution"); },
      resolveText(selection: unknown) {
        resolved.push(selection);
        return {
          async generate(request: { readonly response_format: "json" | "text" }) {
            return {
              adapter: model.adapter,
              diagnostics: [],
              response: "Profile B",
              response_format: request.response_format,
            };
          },
        };
      },
      resolveVideo() { throw new Error("Unexpected Video resolution"); },
      resolveVision() { throw new Error("Unexpected Vision resolution"); },
      resolveWorkflow() { throw new Error("Unexpected Workflow resolution"); },
      retain() { return lease; },
      snapshot,
      snapshot_id: snapshot.snapshot_id,
      videoInputRoles() { throw new Error("Unexpected Video role resolution"); },
      workflow_catalog: [],
    } as unknown as ProviderRegistryLease;

    const task = fixture.taskServices.create(lease);
    await expect(task.services.content.title({
      task_id: "task_standard_original",
      narrations: ["Exact"],
      selection: selected,
      source_text: "Exact",
      strategy: "automatic",
    }, new AbortController().signal)).resolves.toBe("Profile B");
    expect(resolved).toEqual([selected]);
  });

  it("registers Standard and resolves the reviewed default bundle exactly", async () => {
    const fixture = utilityStandardFixture({ fixtureCapabilities: true });
    expect(fixture.registry.get("standard", "1.0.0")).toBeDefined();
    await expect(fixture.requests.create(
      standardDraft("Offline fixture."),
    )).resolves.toMatchObject({
      template: {
        id: "onepix.1080x1920.image-default",
      },
    });
    expect(fixture.externalRequests).toEqual([]);
  });

  it.each([fixtureProfileId, "provider_profile_00000000000000000000000005"])(
    "retains the original provider snapshot while resolving controlled Text profile %s",
    async (profile_id) => {
      const audit: string[] = [];
      const fixture = utilityStandardFixture({ fixtureCapabilities: true, audit: operation => audit.push(operation) });
      const snapshot = createProviderConfigSnapshot({ schema_version: 6, revision: 1, defaults: {}, agent_defaults: {}, profiles: [] });
      const resolveText = vi.fn(() => { throw new Error("Controlled text must not use a remote provider"); });
      const lease = { snapshot, snapshot_id: snapshot.snapshot_id, workflow_catalog: [], catalog: [], resolveText } as unknown as ProviderRegistryLease;
      const task = fixture.taskServices.create(lease);
      await expect(task.services.content.title({ task_id: taskId, narrations: ["Original"], selection: { ...fixtureTextSelection, profile_id }, source_text: "Original", strategy: "automatic" }, new AbortController().signal)).resolves.toBe("Original");
      const context = await task.definition.createContext(await fixture.requests.create(standardDraft("Original")), { emitProgress: async () => undefined, taskId });
      expect(context.provider_snapshot).toEqual({ provider_snapshot_id: snapshot.snapshot_id, provider_snapshot_sha256: snapshot.snapshot_id.slice("provider_snapshot_".length) });
      expect(task.lease).toBe(lease);
      expect(task.snapshot).toBe(snapshot);
      expect(resolveText).not.toHaveBeenCalled();
      expect(audit).toEqual(["text.generate"]);
    },
  );

  it.each([
    { fixtureCapabilities: false, selection: fixtureTextSelection },
    { fixtureCapabilities: true, selection: { ...fixtureTextSelection, profile_id: "provider_profile_00000000000000000000000009" } },
    { fixtureCapabilities: true, selection: { ...fixtureTextSelection, provider_id: "configured" } },
    { fixtureCapabilities: true, selection: { ...fixtureTextSelection, model_id: "configured" } },
    { fixtureCapabilities: true, selection: { ...fixtureTextSelection, workflow_id: "original-workflow" } },
  ])("delegates non-fixture Text selections to the retained provider lease: %j", async ({ fixtureCapabilities, selection }) => {
    const audit: string[] = [];
    const fixture = utilityStandardFixture({ fixtureCapabilities, audit: operation => audit.push(operation) });
    const snapshot = createProviderConfigSnapshot({ schema_version: 6, revision: 1, defaults: {}, agent_defaults: {}, profiles: [] });
    const original = new Error("Original provider failure");
    const resolveText = vi.fn(() => { throw original; });
    const lease = { snapshot, snapshot_id: snapshot.snapshot_id, workflow_catalog: [], catalog: [], resolveText } as unknown as ProviderRegistryLease;
    await expect(fixture.taskServices.create(lease).services.content.title({ task_id: taskId, narrations: ["Original"], selection, source_text: "Original", strategy: "automatic" }, new AbortController().signal)).rejects.toBe(original);
    expect(resolveText).toHaveBeenCalledExactlyOnceWith(selection);
    expect(audit).toEqual([]);
  });

  it("maps a reviewed image input capability to the visual render grant", async () => {
    const fixture = utilityStandardFixture({
      fixtureCapabilities: true,
      templateInputs: ["image"],
    });

    await expect(fixture.services.templates.describe(
      defaultTemplate,
      new AbortController().signal,
    )).resolves.toMatchObject({
      compatible_resource_fields: ["visual"],
    });
  });

  it("does not register a null-trace Standard definition in production composition", () => {
    const fixture = utilityStandardFixture({ fixtureCapabilities: false });
    expect(fixture.registry.get("standard", "1.0.0")).toBeUndefined();
  });

  it("selects the exact current default version and digest", async () => {
    const fixture = utilityStandardFixture();
    await expect(fixture.requests.create(
      standardDraft("Current bundle."),
    )).resolves.toMatchObject({ template: defaultTemplate });
  });

  it("preserves an explicit exact template without consulting the default", async () => {
    const fixture = utilityStandardFixture();
    const explicit = {
      digest: "c".repeat(64),
      id: "onepix.1920x1080.image-book",
      version: "2.0.0",
    };
    await expect(fixture.requests.create(
      standardDraft("Explicit bundle.", explicit),
    )).resolves.toMatchObject({ template: explicit });
  });

  it("fails with fixed CONFIG_MISSING when a real capability is absent", async () => {
    const fixture = utilityStandardFixture({ fixtureCapabilities: false });
    await expect(fixture.services.capabilities.resolve({
      media_kind: "image",
      registry_identity: null,
      selection: {
        model_id: "unconfigured",
        profile_id: "provider_profile_00000000000000000000000001",
        provider_id: "unconfigured",
      },
    }, new AbortController().signal)).rejects.toEqual({
      code: "CONFIG_MISSING",
      message: "Standard capability is not configured",
      retryable: false,
    });
  });

  it("publishes deterministic task-owned fixture image refs", async () => {
    const first = utilityStandardFixture();
    const second = utilityStandardFixture();
    const request = {
      correlation_id: "correlation_01k00000000000000000000000",
      height: 32,
      inputs: [],
      parameters: {},
      prompt: "A deterministic fixture image.",
      selection: {
        model_id: "fixture",
        profile_id: fixtureProfileId,
        provider_id: "deterministic",
      },
      task_id: taskId,
      width: 32,
    };
    const [left, right] = await Promise.all([
      first.services.assets.generateImage(
        request,
        new AbortController().signal,
      ),
      second.services.assets.generateImage(
        request,
        new AbortController().signal,
      ),
    ]);
    expect(left.artifact).toEqual(right.artifact);
    expect(left.artifact.task_id).toBe(taskId);
    expect(
      (await first.artifactStore.list(taskId)).some((record) =>
        record.sha256 === left.artifact.digest &&
        record.kind === left.artifact.kind
      ),
    ).toBe(true);
  });

  it("routes the exact E2E image profile through the deterministic fixture port", async () => {
    const operations: string[] = [];
    const fixture = utilityStandardFixture({
      audit: (operation) => operations.push(operation),
      fixtureCapabilities: true,
    });

    await expect(fixture.services.assets.generateImage({
      correlation_id: "correlation_01k00000000000000000000000",
      height: 32,
      inputs: [],
      parameters: {},
      prompt: "An exact offline image fixture.",
      selection: fixtureImageAliasSelection,
      task_id: taskId,
      width: 32,
    }, new AbortController().signal)).resolves.toMatchObject({
      artifact: { kind: "image", task_id: taskId },
    });
    expect(operations).toEqual(["image.generate"]);
  });

  it("audits deterministic fixture calls without external or paid providers", async () => {
    const operations: string[] = [];
    const fixture = utilityStandardFixture({
      audit: (operation) => operations.push(operation),
      fixtureCapabilities: true,
    });

    await expect(fixture.services.content.title({
      task_id: "task_standard_original",
      narrations: ["Safe narration."],
      selection: fixtureTextSelection,
      source_text: "Safe source.",
      strategy: "automatic",
    }, new AbortController().signal)).resolves.toBe("Safe source.");

    expect(operations).toEqual(["text.generate"]);
  });

  it("holds fixture text failure through three retries and recovers on resume", async () => {
    const fixture = utilityStandardFixture();
    const request = {
      task_id: "task_standard_original",
      narrations: ["Safe narration."],
      selection: fixtureTextSelection,
      source_text: "[onepix-fixture-fail-until-resume] Fixed failure.",
      strategy: "automatic" as const,
    };
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await expect(
        fixture.services.content.title(request, new AbortController().signal),
      ).rejects.toEqual({
        code: "PROVIDER_TRANSIENT",
        message: "Text provider is temporarily unavailable",
        retryable: true,
      });
    }

    await expect(
      fixture.services.content.title(request, new AbortController().signal),
    ).resolves.toContain("onepix-fixture");
  });

  it("makes the fixture delay cancellable without external work", async () => {
    const fixture = utilityStandardFixture();
    const controller = new AbortController();
    const pending = fixture.services.content.title({
      task_id: "task_standard_original",
      narrations: ["Safe narration."],
      selection: fixtureTextSelection,
      source_text: "[onepix-fixture-delay-once] Cancel and resume.",
      strategy: "automatic",
    }, controller.signal);
    let settled = false;
    void pending.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
    const settledBeforeAbort = settled;
    controller.abort(new DOMException("cancel fixture", "AbortError"));

    await expect(pending).rejects.toMatchObject({
      code: "TASK_CANCELLED",
      retryable: false,
    });
    expect(settledBeforeAbort).toBe(false);
  });

  it("maps capability failures without credential-bearing diagnostics", async () => {
    const secret = "sk-proj-abcdefghijklmnopqrstuvwxyz";
    const fixture = utilityStandardFixture({
      fixtureCapabilities: false,
      text: {
        async generate() {
          throw new ProviderOperationError(createProviderFailure({
            adapter: { id: "provider-core", version: "1.0.0" },
            code: "AUTHENTICATION_FAILED",
            correlation_id: "correlation_01k00000000000000000000000",
            detail: `Authorization: Bearer ${secret}`,
            model_id: "configured",
            phase: "submit",
            provider_id: "configured",
            retryable: false,
          }));
        },
      },
    });
    const error = await fixture.services.content.title({
      task_id: "task_standard_original",
      narrations: ["Safe narration."],
      selection: {
        model_id: "configured",
        profile_id: "provider_profile_00000000000000000000000001",
        provider_id: "configured",
      },
      source_text: "Safe source.",
      strategy: "automatic",
    }, new AbortController().signal).catch((reason: unknown) => reason);
    expect(error).toEqual({
      code: "AUTH_FAILED",
      message: "Text provider authentication failed",
      retryable: false,
    });
    expect(JSON.stringify(error)).not.toContain(secret);
  });

  it("creates a frozen task context whose content overlay resolves only the exact V2 selection", async () => {
    const fixture = utilityStandardFixture({ fixtureCapabilities: false });
    const first = providerLease(1, "Snapshot A");
    const second = providerLease(2, "Snapshot B");

    const taskA = fixture.taskServices.create(first.lease);
    const taskB = fixture.taskServices.create(second.lease);
    expect(first.selections).toEqual([]);
    expect(second.selections).toEqual([]);
    const [titleA, titleB] = await Promise.all([
      taskA.services.content.title({
      task_id: "task_standard_original",
        narrations: ["A"],
        selection: first.selection,
        source_text: "Source A",
        strategy: "automatic",
      }, new AbortController().signal),
      taskB.services.content.title({
      task_id: "task_standard_original",
        narrations: ["B"],
        selection: second.selection,
        source_text: "Source B",
        strategy: "automatic",
      }, new AbortController().signal),
    ]);
    const contextA = await taskA.definition.createContext(
      await fixture.requests.create({
        ...standardDraft("A"),
        speech: {
          mode: "direct",
          selection: first.speechSelection,
        },
        text_selection: first.selection,
        visual: first.selection,
      }),
      { emitProgress: async () => undefined, taskId },
    );

    expect(titleA).toBe("Snapshot A");
    expect(titleB).toBe("Snapshot B");
    expect(first.selections).toEqual([{
      model_id: "text-1",
      profile_id: "provider_profile_00000000000000000000000001",
      provider_id: "provider-1",
    }]);
    expect(second.selections).toEqual([{
      model_id: "text-2",
      profile_id: "provider_profile_00000000000000000000000002",
      provider_id: "provider-2",
    }]);
    expect(contextA.provider_snapshot).toEqual({
      provider_snapshot_id: first.lease.snapshot_id,
      provider_snapshot_sha256: first.lease.snapshot_id.slice(
        "provider_snapshot_".length,
      ),
    });
    expect(Object.isFrozen(contextA.provider_snapshot)).toBe(true);
    expect(taskA.snapshot).toBe(first.lease.snapshot);
    expect(taskA.lease).toBe(first.lease);
  });

  it("binds direct Speech to each exact task lease after a later snapshot is active", async () => {
    const globalSpeech = vi.fn(async () => {
      throw new TypeError("Process-global Speech must not run");
    });
    const fixture = utilityStandardFixture({
      fixtureCapabilities: false,
      speech: { synthesize: globalSpeech },
    });
    const requestsA: SpeechSynthesisRequest[] = [];
    const requestsB: SpeechSynthesisRequest[] = [];
    const first = providerLease(21, "Snapshot A", publishingSpeech(
      fixture.artifactStore,
      "speecha",
      requestsA,
    ));
    const taskA = fixture.taskServices.create(first.lease);
    const second = providerLease(22, "Snapshot B", publishingSpeech(
      fixture.artifactStore,
      "speechb",
      requestsB,
    ));
    const taskB = fixture.taskServices.create(second.lease);

    const [resultA, resultB] = await Promise.all([
      taskA.services.assets.synthesizeSpeech(
        speechRequest("Task A", first.speechSelection),
        new AbortController().signal,
      ),
      taskB.services.assets.synthesizeSpeech(
        speechRequest("Task B", second.speechSelection),
        new AbortController().signal,
      ),
    ]);

    expect(resultA.path).toBe("speech/speecha.wav");
    expect(resultB.path).toBe("speech/speechb.wav");
    expect(requestsA.map(({ text }) => text)).toEqual(["Task A"]);
    expect(requestsB.map(({ text }) => text)).toEqual(["Task B"]);
    expect(first.speechSelections).toEqual([{
      model_id: "speech-21",
      profile_id: "provider_profile_0000000000000000000000000l",
      provider_id: "provider-21",
    }]);
    expect(second.speechSelections).toEqual([{
      model_id: "speech-22",
      profile_id: "provider_profile_0000000000000000000000000m",
      provider_id: "provider-22",
    }]);
    expect(globalSpeech).not.toHaveBeenCalled();
  });

  it("fails closed when an exact direct Speech selection is not registered", async () => {
    const fixture = utilityStandardFixture({ fixtureCapabilities: false });
    const task = fixture.taskServices.create(providerLease(23, "Text only").lease);
    await expect(task.services.assets.synthesizeSpeech(
      speechRequest("No direct provider", {
        model_id: "unconfigured",
        profile_id: "provider_profile_0000000000000000000000000n",
        provider_id: "unconfigured",
      }),
      new AbortController().signal,
    )).rejects.toEqual({
      code: "CONFIG_MISSING",
      message: "Speech provider is not configured",
      retryable: false,
    });
  });

  it("maps Speech resolution and operation failures without exposing Provider detail", async () => {
    const fixture = utilityStandardFixture({ fixtureCapabilities: false });
    const secret = "Authorization: Bearer speech-secret";
    const failure = (code: "AUTHENTICATION_FAILED" | "UPSTREAM_UNAVAILABLE") =>
      new ProviderOperationError(createProviderFailure({
        adapter: { id: "fixture-speech", version: "1.0.0" },
        code,
        correlation_id: "correlation_01k00000000000000000000000",
        detail: `${secret} https://private.example/speech`,
        model_id: "speech-24",
        phase: "submit",
        provider_id: "provider-24",
        retryable: code === "UPSTREAM_UNAVAILABLE",
      }));
    const resolving = providerLease(24, "Resolve failure", {
      async synthesize() {
        throw new TypeError("unused");
      },
    });
    const resolvingLease = {
      ...resolving.lease,
      resolveSpeech() {
        throw failure("AUTHENTICATION_FAILED");
      },
    } as ProviderRegistryLease;

    let resolutionError: unknown;
    try {
      fixture.taskServices.create(resolvingLease);
    } catch (error) {
      resolutionError = error;
    }
    expect(resolutionError).toMatchObject({
      code: "AUTH_FAILED",
      message: "Speech provider authentication failed",
      retryable: false,
    });
    expect(JSON.stringify(resolutionError)).not.toContain(secret);

    const operating = providerLease(25, "Operation failure", {
      async synthesize() {
        throw failure("UPSTREAM_UNAVAILABLE");
      },
    });
    const task = fixture.taskServices.create(operating.lease);
    const operationError = await task.services.assets.synthesizeSpeech(
      speechRequest("Provider operation", operating.speechSelection),
      new AbortController().signal,
    ).catch((error: unknown) => error);
    expect(operationError).toMatchObject({
      code: "PROVIDER_TRANSIENT",
      message: "Speech provider is temporarily unavailable",
      retryable: true,
    });
    expect(JSON.stringify(operationError)).not.toContain(secret);
  });

  it("keeps Workflow Speech available without a direct Speech default", async () => {
    const fixture = utilityStandardFixture({ fixtureCapabilities: false });
    const base = providerLease(26, "Workflow Speech");
    const selection = {
      model_id: "workflow-runtime",
      profile_id: "provider_profile_01j00000000000000000000026",
      provider_id: "comfyui.local",
      workflow_id: "tts-edge",
    };
    const workflow: WorkflowExecutionPort = {
      async submit() {
        return {
          adapter: { id: "comfyui", version: "1.0.0" },
          external_task_ref: "speech.workflow.26",
          schema_version: 1,
          submitted_at: "2026-08-03T00:00:00.000Z",
        };
      },
      async collect() {
        throw new TypeError("collect is outside this focused test");
      },
      async cancel() {},
    };
    const lease = {
      ...base.lease,
      speechConfiguration:()=>({voice_ids:["retained_voice"],custom_voice_id_allowed:false,speed:{min:0.5,max:2},reference_audio:false}),
      workflowReferenceInputs:()=>({workflow_digest:"d".repeat(64),inputs:[]}),
      resolveWorkflow(candidate: unknown, workflowId: string) {
        expect(candidate).toEqual(selection);
        expect(workflowId).toBe("tts-edge");
        return workflow;
      },
      workflow_catalog: [{
        alias: "Reviewed Speech",
        profile_id: selection.profile_id,
        workflow: {
          adapter: { id: "comfyui", version: "1.0.0" },
          capabilities: ["speech"],
          digest: "d".repeat(64),
          display_name: "Reviewed Speech",
          model_id: selection.model_id,
          parameter_schema: { type: "object" },
          provider_id: selection.provider_id,
          supports_cancel: true,
          version: "1.0.0",
          workflow_id: selection.workflow_id,
        },
      }],
    } as ProviderRegistryLease;
    const task = fixture.taskServices.create(lease);
    const resolved=await task.services.capabilities.resolve({media_kind:"audio",registry_identity:selection.workflow_id,selection},new AbortController().signal);
    expect(resolved).toMatchObject({speech_configuration:{voice_ids:["retained_voice"]},reference_inputs:{workflow_digest:"d".repeat(64),inputs:[]}});


    await expect(task.services.assets.submitWorkflow({
      artifacts: [],
      correlation_id: "correlation_01k00000000000000000000000",
      parameters: { operation: "speech" },
      resources: [],
      selection,
      task_id: taskId,
    }, new AbortController().signal)).resolves.toMatchObject({
      external_task_ref: "speech.workflow.26",
    });
  });

  it("uses deterministic Speech only for fixture composition and records its audit", async () => {
    const operations: string[] = [];
    const fixture = utilityStandardFixture({
      audit: (operation) => operations.push(operation),
      fixtureCapabilities: true,
    });

    await expect(fixture.services.assets.synthesizeSpeech(
      speechRequest("Deterministic fixture"),
      new AbortController().signal,
    )).resolves.toMatchObject({
      artifact: { kind: "audio", task_id: taskId },
    });
    expect(operations).toEqual(["speech.synthesize"]);
  });

  it("routes direct image and video through exact task selections", async () => {
    const fixture = utilityStandardFixture({ fixtureCapabilities: false });
    const text = providerLease(4, "Snapshot Direct");
    const imageSelection = {
      model_id: "image-4",
      profile_id: "provider_profile_01j00000000000000000000004",
      provider_id: "provider-4",
    };
    const videoSelection = {
      model_id: "video-4",
      profile_id: "provider_profile_01j00000000000000000000004",
      provider_id: "provider-4",
    };
    const imageFailure = new Error("selected image lease");
    const videoFailure = new Error("selected video lease");
    const resolved: unknown[] = [];
    const directModel = (
      capability: "image" | "video",
      modelId: string,
    ) => ({
      adapter: { id: "fixture-direct", version: "1.0.0" },
      capabilities: [capability],
      input_modalities: ["text"],
      model_id: modelId,
      output_modalities: [capability],
      parameter_schema: {},
      provider_id: "provider-4",
      verified: true,
      version: "2026-08-02",
    });
    const lease = {
      ...text.lease,
      catalog: [
        ...text.lease.catalog,
        { alias: "Snapshot Direct", model: directModel("image", imageSelection.model_id), profile_id: imageSelection.profile_id },
        { alias: "Snapshot Direct", model: directModel("video", videoSelection.model_id), profile_id: videoSelection.profile_id },
      ],
      defaults: {
        ...text.lease.defaults,
        image: imageSelection,
        video: videoSelection,
      },
      resolveImage(selection: unknown) {
        resolved.push(selection);
        return { async generate() { throw imageFailure; } };
      },
      resolveVideo(selection: unknown) {
        resolved.push(selection);
        return { async generate() { throw videoFailure; } };
      },
      videoInputRoles(selection: unknown) {
        expect(selection).toEqual(videoSelection);
        return [];
      },
    } as ProviderRegistryLease;
    const task = fixture.taskServices.create(lease);
    const signal = new AbortController().signal;

    await expect(task.services.assets.generateImage({
      correlation_id: "correlation_01k00000000000000000000001",
      height: 32,
      inputs: [],
      parameters: {},
      prompt: "Direct image.",
      selection: imageSelection,
      task_id: taskId,
      width: 32,
    }, signal)).rejects.toBe(imageFailure);
    await expect(task.services.assets.generateVideo({
      correlation_id: "correlation_01k00000000000000000000002",
      height: 32,
      inputs: [],
      parameters: {},
      prompt: "Direct video.",
      selection: videoSelection,
      task_id: taskId,
      width: 32,
    }, signal)).rejects.toBe(videoFailure);
    expect(resolved).toEqual([imageSelection, videoSelection]);
  });

  it.each(["UPSTREAM_UNAVAILABLE", "TIMEOUT"] as const)("maps direct visual failures without exposing provider detail (%s)", async imageCode => {
    const secret = "Authorization: Bearer visual-secret";
    const profileId = "provider_profile_01j00000000000000000000004";
    const selection = (mediaKind: "image" | "video") => ({
      model_id: `${mediaKind}-failure`,
      profile_id: profileId,
      provider_id: "provider-visual",
    });
    const failure = (
      mediaKind: "image" | "video",
      code: "UPSTREAM_REJECTED" | "UPSTREAM_UNAVAILABLE" | "TIMEOUT",
    ) => new ProviderOperationError(createProviderFailure({
      adapter: { id: "fixture-direct", version: "1.0.0" },
      code,
      correlation_id: "correlation_01k00000000000000000000001",
      detail: `${secret} https://private.example/result`,
      model_id: `${mediaKind}-failure`,
      phase: mediaKind === "image" ? "download" : "submit",
      provider_id: "provider-visual",
      retryable: code !== "UPSTREAM_REJECTED",
    }));
    const descriptor = (mediaKind: "image" | "video") => ({
      adapter: { id: "fixture-direct", version: "1.0.0" },
      execution: "direct" as const,
      media_kind: mediaKind,
      registry_identity: null,
      runninghub_eligible: false as const,
      selection: selection(mediaKind),
      supports_cancel: false as const,
    });
    const visual = new StandardVisualService({
      artifactManifest: new StandardArtifactManifestRegistry(),
      artifactStore: memoryArtifacts({
        now: () => new Date("2026-08-30T00:00:00.000Z"),
      }),
      registry: new UtilityStandardCapabilityRegistry([
        {
          descriptor: descriptor("image"),
          image: { async generate() { throw failure("image", imageCode); } },
          profile_id: profileId,
        },
        {
          descriptor: descriptor("video"),
          profile_id: profileId,
          video: { async generate() { throw failure("video", "UPSTREAM_REJECTED"); } },
        },
      ]),
    });
    const request = (mediaKind: "image" | "video") => ({
      correlation_id: "correlation_01k00000000000000000000001",
      height: 32,
      inputs: [],
      parameters: {},
      prompt: "Safe visual request.",
      selection: selection(mediaKind),
      task_id: taskId,
      width: 32,
    });

    const [imageError, videoError] = await Promise.all([
      visual.generateImage(request("image"), new AbortController().signal)
        .catch((error: unknown) => error),
      visual.generateVideo(request("video"), new AbortController().signal)
        .catch((error: unknown) => error),
    ]);

    expect(imageError).toEqual({
      code: "PROVIDER_TRANSIENT",
      message: imageCode === "TIMEOUT" ? "Vision provider request timed out" : "Vision provider is temporarily unavailable",
      retryable: imageCode !== "TIMEOUT",
      diagnostic: { provider: {
        code: imageCode, correlation_id: "correlation_01k00000000000000000000001",
        phase: "download", provider_id: "provider-visual",
      } },
    });
    expect(videoError).toEqual({
      code: "PROVIDER_REJECTED",
      message: "Video provider rejected the request",
      retryable: false,
    });
    expect(JSON.stringify([imageError, videoError])).not.toContain(secret);
  });

  it("isolates same-provider models by exact profile for image and video", async () => {
    const profileA = "provider_profile_01j00000000000000000000000";
    const profileB = "provider_profile_01j00000000000000000000001";
    const adapter = { id: "fixture-direct", version: "1.0.0" } as const;
    const imageA = new Error("image profile A");
    const imageB = new Error("image profile B");
    const videoA = new Error("video profile A");
    const videoB = new Error("video profile B");
    const selection = { model_id: "shared-model", provider_id: "shared-provider" };
    const registrations = [
      {
        descriptor: {
          adapter,
          execution: "direct",
          media_kind: "image",
          registry_identity: null,
          runninghub_eligible: false,
          selection: { ...selection, profile_id: profileA },
          supports_cancel: false,
        },
        image: { async generate() { throw imageA; } },
        profile_id: profileA,
      },
      {
        descriptor: {
          adapter,
          execution: "direct",
          media_kind: "image",
          registry_identity: null,
          runninghub_eligible: false,
          selection: { ...selection, profile_id: profileB },
          supports_cancel: false,
        },
        image: { async generate() { throw imageB; } },
        profile_id: profileB,
      },
      {
        descriptor: {
          adapter,
          execution: "direct",
          media_kind: "video",
          registry_identity: null,
          runninghub_eligible: false,
          selection: { ...selection, profile_id: profileA },
          supports_cancel: false,
        },
        profile_id: profileA,
        video: { async generate() { throw videoA; } },
      },
      {
        descriptor: {
          adapter,
          execution: "direct",
          media_kind: "video",
          registry_identity: null,
          runninghub_eligible: false,
          selection: { ...selection, profile_id: profileB },
          supports_cancel: false,
        },
        profile_id: profileB,
        video: { async generate() { throw videoB; } },
      },
    ] as const;
    const visual = new StandardVisualService({
      artifactManifest: new StandardArtifactManifestRegistry(),
      artifactStore: memoryArtifacts({
        now: () => new Date("2026-08-14T00:00:00.000Z"),
      }),
      registry: new UtilityStandardCapabilityRegistry(registrations),
    });
    const generation = (profile_id: string, correlation_id: string) => ({
      correlation_id,
      height: 32,
      inputs: [],
      parameters: {},
      prompt: "Exact profile routing.",
      selection: { ...selection, profile_id },
      task_id: taskId,
      width: 32,
    });

    const outcomes = await Promise.allSettled([
      visual.generateImage(
        generation(profileA, "correlation_01j00000000000000000000001"),
        new AbortController().signal,
      ),
      visual.generateImage(
        generation(profileB, "correlation_01j00000000000000000000002"),
        new AbortController().signal,
      ),
      visual.generateVideo(
        generation(profileA, "correlation_01j00000000000000000000003"),
        new AbortController().signal,
      ),
      visual.generateVideo(
        generation(profileB, "correlation_01j00000000000000000000004"),
        new AbortController().signal,
      ),
    ]);

    expect(outcomes.map((outcome) =>
      outcome.status === "rejected" ? outcome.reason : outcome.value
    )).toEqual([imageA, imageB, videoA, videoB]);
  });

  it("routes a non-default direct model through the exact task lease selection", async () => {
    const fixture = utilityStandardFixture({ fixtureCapabilities: false });
    const text = providerLease(5, "Snapshot Direct Catalog");
    const defaultSelection = {
      model_id: "image-default-5",
      profile_id: "provider_profile_01j00000000000000000000005",
      provider_id: "provider-5",
    };
    const selected = {
      model_id: "image-selected-5",
      profile_id: "provider_profile_01j00000000000000000000005",
      provider_id: "provider-5",
    };
    const disabled = {
      model_id: "image-disabled-5",
      profile_id: "provider_profile_01j00000000000000000000005",
      provider_id: "provider-5",
    };
    const selectedFailure = new Error("selected non-default image lease");
    const resolved: unknown[] = [];
    const imageModel = (modelId: string) => ({
      adapter: { id: "fixture-direct", version: "1.0.0" },
      capabilities: ["image" as const],
      input_modalities: ["text" as const],
      model_id: modelId,
      output_modalities: ["image" as const],
      parameter_schema: {},
      provider_id: "provider-5",
      verified: true,
      version: "2026-08-02",
    });
    const lease = {
      ...text.lease,
      catalog: [
        ...text.lease.catalog,
        { alias: "Snapshot Direct Catalog", model: imageModel(defaultSelection.model_id), profile_id: defaultSelection.profile_id },
        { alias: "Snapshot Direct Catalog", model: imageModel(selected.model_id), profile_id: selected.profile_id },
        { alias: "Snapshot Direct Catalog", model: imageModel(disabled.model_id), profile_id: disabled.profile_id },
      ],
      defaults: {
        ...text.lease.defaults,
        image: defaultSelection,
      },
      resolveImage(selection: unknown) {
        resolved.push(selection);
        if (JSON.stringify(selection) === JSON.stringify(disabled)) {
          throw new ProviderOperationError(createProviderFailure({
            adapter: { id: "fixture-direct", version: "1.0.0" },
            code: "CAPABILITY_UNAVAILABLE",
            correlation_id: "correlation_01k00000000000000000000004",
            detail: "Disabled direct image model",
            model_id: disabled.model_id,
            phase: "configure",
            provider_id: disabled.provider_id,
            retryable: false,
          }));
        }
        return {
          async generate() {
            if (JSON.stringify(selection) === JSON.stringify(selected)) {
              throw selectedFailure;
            }
            throw new Error("unexpected direct image lease");
          },
        };
      },
    } as ProviderRegistryLease;
    const task = fixture.taskServices.create(lease);

    await expect(task.services.assets.generateImage({
      correlation_id: "correlation_01k00000000000000000000003",
      height: 32,
      inputs: [],
      parameters: {},
      prompt: "Non-default direct image.",
      selection: selected,
      task_id: taskId,
      width: 32,
    }, new AbortController().signal)).rejects.toBe(selectedFailure);
    expect(resolved).toEqual([defaultSelection, selected, disabled]);
  });

  it("creates task services without reading or requiring retained defaults", () => {
    const fixture = utilityStandardFixture({ fixtureCapabilities: false });
    const missing = providerLease(3, "Unused");
    const lease = {
      ...missing.lease,
      defaults: {},
    } as ProviderRegistryLease;

    expect(() => fixture.taskServices.create(lease)).not.toThrow();
    expect(missing.selections).toEqual([]);
  });

  it("shares one lazy verified runtime and retries only after rejection", async () => {
    const runtime = { provider: "fixture" };
    const resolveRuntime = vi.fn()
      .mockRejectedValueOnce(new Error("first verification failed"))
      .mockResolvedValue(runtime);
    const execute = vi.fn(async () => ({
      kind: "probe" as const,
      probe: {
        format: { duration: 1, format_name: "mov,mp4" },
        streams: [
          {
            channels: 1,
            codec_name: "aac",
            codec_type: "audio" as const,
            sample_rate: 48_000,
          },
          {
            codec_name: "h264",
            codec_type: "video" as const,
            height: 360,
            pixel_format: "yuv420p",
            r_frame_rate: "30/1",
            width: 640,
          },
        ],
      },
    }));
    const media = new StandardMediaService({
      artifactManifest: new StandardArtifactManifestRegistry(),
      artifactStore: memoryArtifacts({
        now: () => new Date("2026-07-26T00:00:00.000Z"),
      }),
      createExecutor: () => ({ execute }),
      resourceBytes: {
        async resolve(reference) {
          return { bytes: new Uint8Array([1]), reference };
        },
      },
      runtimeResolver: resolveRuntime,
      utilityRoot: "/tmp/onepix-standard-media-unit",
    });
    const reference = resourceRefSchema.parse({
      digest: "d".repeat(64),
      id: "res_01k00000000000000000000000",
      schema_version: 1,
      task_id: taskId,
    });

    await expect(media.probe(
      reference,
      new AbortController().signal,
    )).rejects.toThrow("first verification failed");
    await media.probe(reference, new AbortController().signal);
    await media.probe(reference, new AbortController().signal);

    expect(resolveRuntime).toHaveBeenCalledTimes(2);
    expect(execute).toHaveBeenCalledTimes(2);
  });
});

function providerLease(
  revision: number,
  title: string,
  speech?: SpeechSynthesisPort,
): {
  readonly lease: ProviderRegistryLease;
  readonly selection: CapabilitySelection;
  readonly selections: unknown[];
  readonly speechSelection: CapabilitySelection;
  readonly speechSelections: unknown[];
} {
  const snapshot = createProviderConfigSnapshot({
    defaults: {},
    profiles: [],
    revision,
    agent_defaults: {},
    schema_version: 6,
  });
  const profileId = providerProfileIdSchema.parse(
    `provider_profile_${revision.toString(36).padStart(26, "0")}`,
  );
  const selection = {
    model_id: `text-${revision}`,
    profile_id: profileId,
    provider_id: `provider-${revision}`,
  };
  const speechSelection = {
    model_id: `speech-${revision}`,
    profile_id: profileId,
    provider_id: `provider-${revision}`,
  };
  const selections: unknown[] = [];
  const speechSelections: unknown[] = [];
  const unsupported = () => {
    throw new TypeError("Unexpected non-Text capability resolution");
  };
  const model = (
    capability: "speech" | "text",
    modelId: string,
  ) => ({
    adapter: { id: `fixture-${capability}`, version: "1.0.0" },
    capabilities: [capability],
    input_modalities: ["text"],
    model_id: modelId,
    output_modalities: [capability === "speech" ? "audio" : "text"],
    parameter_schema: {},
    provider_id: `provider-${revision}`,
    verified: true,
    version: "2026-08-15",
  });
  const lease = {
    catalog: [
      { alias: title, model: model("text", selection.model_id), profile_id: profileId },
      ...(speech === undefined
        ? []
        : [{ alias: title, model: model("speech", speechSelection.model_id), profile_id: profileId }]),
    ],
    defaults: {
      text: selection,
      ...(speech === undefined ? {} : { speech: speechSelection }),
    },
    release() {},
    resolveImage: unsupported,
    resolveSpeech(candidate) {
      if (speech === undefined) return unsupported();
      speechSelections.push(candidate);
      return speech;
    },
    resolveTranscription: unsupported,
    resolveText(candidate) {
      selections.push(candidate);
      return {
        async generate(request) {
          return {
            adapter: { id: "fixture", version: "1.0.0" },
            diagnostics: [],
            response: title,
            response_format: request.response_format,
          };
        },
      };
    },
    videoInputRoles: unsupported,
    resolveVideo: unsupported,
    resolveVision: unsupported,
    resolveWorkflow: unsupported,
    retain() {
      return lease;
    },
    snapshot,
    snapshot_id: snapshot.snapshot_id,
    workflow_catalog: [],
  } as ProviderRegistryLease;
  return {
    lease,
    selection,
    selections,
    speechSelection,
    speechSelections,
  };
}

import { createUtilityAssetBasedTaskServiceFactory } from "../src/utility/asset-based/services.js";
it("injects the same original-run composition owner into default, standard snapshot and asset snapshot services", () => {
  const composition: import("@onepix/pipelines").FullPipelineCompositionPort = { compose: async () => { throw Error("No dispatch during factory construction"); } };
  const f = utilityStandardFixture({ fixtureCapabilities: false, composition });
  const { lease } = providerLease(7, "Full pipeline");
  expect(f.services.composition).toBe(composition);
  expect(f.taskServices.create(lease).services.composition).toBe(composition);
  const assets = createUtilityAssetBasedTaskServiceFactory({ artifactManifest: new StandardArtifactManifestRegistry(), artifactStore: f.artifactStore, generationMedia: { resolve: async () => { throw Error("No media during assembly"); } }, ids: { nextCorrelationId: () => `correlation_${"a".repeat(26)}` }, media: f.media, standardTaskServices: f.taskServices });
  expect(assets.create(lease).services.composition).toBe(composition);
});
it.each([false,true])("keeps actual Speech publication identity and refuses ambiguous fresh outputs (ambiguous=%s)",async ambiguous=>{
 const fixture=utilityStandardFixture({fixtureCapabilities:false});let index=0;
 const lease=providerLease(22,"Same audio",{synthesize:async request=>{
  const id=`art_${String(++index).padStart(26,"0")}`,record=await fixture.artifactStore.put({task_id:request.task_id,kind:"audio",path:`${ambiguous?"unbound-speech":"speech"}/${id}.wav`,bytes:new Uint8Array([1,2,3])});
  if(ambiguous&&index===2)await fixture.artifactStore.put({task_id:request.task_id,kind:"audio",path:`unbound-speech/another-${id}.wav`,bytes:new Uint8Array([1,2,3])});
  return {adapter:{id:"fixture",version:"1.0.0"},artifact:{schema_version:1,id,kind:"audio",task_id:request.task_id,digest:record.sha256},channels:1,diagnostics:[],duration_seconds:0.25,format:"wav",sample_rate:24000};
 }});
 const services=fixture.taskServices.create(lease.lease).services;
 const first=await services.assets.synthesizeSpeech(speechRequest("First",lease.speechSelection),new AbortController().signal);
 const pending=services.assets.synthesizeSpeech({...speechRequest("Second",lease.speechSelection),correlation_id:`correlation_${"b".repeat(26)}`},new AbortController().signal);
 if(ambiguous){await expect(pending).rejects.toThrow("Artifact manifest correlation failed");expect(index).toBe(2);return;}
 const second=await pending;
 expect(first.artifact.digest).toBe(second.artifact.digest);expect(first.path).not.toBe(second.path);expect(second.path).toBe(`speech/${second.artifact.id}.wav`);expect(index).toBe(2);
});

it("correlates overlapping same-byte Speech writes by their own publication identities",async()=>{
 const fixture=utilityStandardFixture({fixtureCapabilities:false});
 let entered=0,written=0;let begin!:()=>void,finish!:()=>void;
 const allEntered=new Promise<void>(resolve=>{begin=resolve;}),allWritten=new Promise<void>(resolve=>{finish=resolve;});
 const lease=providerLease(23,"Overlapping speech",{synthesize:async request=>{
  const id=`art_${String(++entered).padStart(26,"0")}`;if(entered===2)begin();await allEntered;
  const record=await fixture.artifactStore.put({task_id:request.task_id,kind:"audio",path:`speech/${id}.wav`,bytes:new Uint8Array([1,2,3])});
  if(++written===2)finish();await allWritten;
  return {adapter:{id:"fixture",version:"1.0.0"},artifact:{schema_version:1,id,kind:"audio",task_id:request.task_id,digest:record.sha256},channels:1,diagnostics:[],duration_seconds:0.25,format:"wav",sample_rate:24000};
 }});
 const services=fixture.taskServices.create(lease.lease).services;
 const call=(key:string)=>services.assets.synthesizeSpeech({...speechRequest("Same narration",lease.speechSelection),correlation_id:`correlation_${key.repeat(26)}`},new AbortController().signal);
 const [first,second]=await Promise.all([call("a"),call("b")]);
 expect(first.artifact.digest).toBe(second.artifact.digest);expect(first.artifact.id).not.toBe(second.artifact.id);
 expect(first.path).toBe(`speech/${first.artifact.id}.wav`);expect(second.path).toBe(`speech/${second.artifact.id}.wav`);
 expect(await fixture.artifactStore.list(taskId)).toHaveLength(2);
});

it("rejects an already bound Speech ref returned by a new call without an actual write",async()=>{
 const fixture=utilityStandardFixture({fixtureCapabilities:false});let output:unknown,dispatches=0;
 const lease=providerLease(24,"Stale speech",{synthesize:async request=>{
  dispatches++;
  if(output)return structuredClone(output) as Awaited<ReturnType<SpeechSynthesisPort["synthesize"]>>;
  const id=`art_${"a".repeat(26)}`,record=await fixture.artifactStore.put({task_id:request.task_id,kind:"audio",path:`speech/${id}.wav`,bytes:new Uint8Array([1,2,3])});
  output={adapter:{id:"fixture",version:"1.0.0"},artifact:{schema_version:1,id,kind:"audio",task_id:request.task_id,digest:record.sha256},channels:1,diagnostics:[],duration_seconds:0.25,format:"wav",sample_rate:24000};
  return structuredClone(output) as Awaited<ReturnType<SpeechSynthesisPort["synthesize"]>>;
 }});
 const services=fixture.taskServices.create(lease.lease).services;
 await services.assets.synthesizeSpeech(speechRequest("Original",lease.speechSelection),new AbortController().signal);
 await expect(services.assets.synthesizeSpeech({...speechRequest("New call",lease.speechSelection),correlation_id:`correlation_${"b".repeat(26)}`},new AbortController().signal)).rejects.toThrow("Artifact manifest correlation failed");
 expect(dispatches).toBe(2);expect(await fixture.artifactStore.list(taskId)).toHaveLength(1);
});

it.each(["digest","kind"] as const)("rejects a wrong canonical Speech %s instead of accepting an unrelated fresh match",async fault=>{
 const fixture=utilityStandardFixture({fixtureCapabilities:false}),id=`art_${"a".repeat(26)}`;
 await fixture.artifactStore.put({task_id:taskId,kind:fault==="kind"?"video":"audio",path:`speech/${id}.wav`,bytes:new Uint8Array(fault==="digest"?[9,9,9]:[1,2,3])});
 const lease=providerLease(25,"Wrong canonical speech",{synthesize:async request=>{
  const record=await fixture.artifactStore.put({task_id:request.task_id,kind:"audio",path:`speech/art_${"b".repeat(26)}.wav`,bytes:new Uint8Array([1,2,3])});
  return {adapter:{id:"fixture",version:"1.0.0"},artifact:{schema_version:1,id,kind:"audio",task_id:request.task_id,digest:record.sha256},channels:1,diagnostics:[],duration_seconds:0.25,format:"wav",sample_rate:24000};
 }});
 await expect(fixture.taskServices.create(lease.lease).services.assets.synthesizeSpeech(speechRequest("New speech",lease.speechSelection),new AbortController().signal)).rejects.toThrow("Artifact manifest correlation failed");
});

it("rejects conflicting records occupying one canonical Speech identity",async()=>{
 const fixture=utilityStandardFixture({fixtureCapabilities:false}),id=`art_${"a".repeat(26)}`;
 const list=fixture.artifactStore.list.bind(fixture.artifactStore);
 vi.spyOn(fixture.artifactStore,"list").mockImplementation(async ownedTask=>{
  const records=await list(ownedTask),source=records.find(record=>record.path===`speech/${id}.wav`);
  return source?[...records,artifactRecordSchema.parse({...source,kind:"video"})]:records;
 });
 const lease=providerLease(26,"Conflicting canonical speech",{synthesize:async request=>{
  const record=await fixture.artifactStore.put({task_id:request.task_id,kind:"audio",path:`speech/${id}.wav`,bytes:new Uint8Array([1,2,3])});
  return {adapter:{id:"fixture",version:"1.0.0"},artifact:{schema_version:1,id,kind:"audio",task_id:request.task_id,digest:record.sha256},channels:1,diagnostics:[],duration_seconds:0.25,format:"wav",sample_rate:24000};
 }});
 await expect(fixture.taskServices.create(lease.lease).services.assets.synthesizeSpeech(speechRequest("Conflicting metadata",lease.speechSelection),new AbortController().signal)).rejects.toThrow("Artifact manifest correlation failed");
});

it("retains the measured 768P MiniMax output for Standard composition",async()=>{
  const store = memoryArtifacts({ now: () => new Date("2026-10-27T00:00:00Z") });
  const adapter = {id:"dashscope-media",version:"1.0.0"};
  const selection = {model_id:"MiniMax/MiniMax-H3",profile_id:"provider_profile_01j00000000000000000000000",provider_id:"dashscope"};
  const visual = new StandardVisualService({artifactStore:store,artifactManifest:new StandardArtifactManifestRegistry(),
    registry:new UtilityStandardCapabilityRegistry([{profile_id:selection.profile_id,
      descriptor:{adapter,execution:"direct",media_kind:"video",registry_identity:null,runninghub_eligible:false,
        selection,supports_cancel:false,input_roles:["first_frame","reference_video"]},
      video:{async generate(request) {
        const record=await store.put({task_id:taskId,kind:"video",path:"provider/minimax.mp4",bytes:Uint8Array.of(1,2,3)});
        return {adapter,artifact:artifactRefSchema.parse({schema_version:1,task_id:taskId,id:`art_${"a".repeat(26)}`,digest:record.sha256,kind:"video"}),
          diagnostics:[],task_id:request.task_id,width:1360,height:768,duration_seconds:5,mime_type:"video/mp4"};
      }},
    }]),
  });
  await expect(visual.generateVideo({correlation_id:`correlation_${"a".repeat(26)}`,task_id:taskId,width:1280,height:720,
    prompt:"Motion", selection, parameters:{},inputs:[]},new AbortController().signal)).resolves.toMatchObject({artifact:{kind:"video"}});
});

it.each([
  [false, true, undefined], [true, true, undefined], [true, false, undefined],
  [true, true, 5], [true, true, 5.2],
] as const)("checks required video duration and honors source dimension policy (%s, first-frame=%s, minimum=%s)", async (retain, firstFrame, minimum) => {
  const store = memoryArtifacts({ now: () => new Date("2026-10-27T00:00:00Z") });
  const adapter = { id: "fixture-direct", version: "1.0.0" };
  const selection = { model_id: "source-video", profile_id: "provider_profile_01j00000000000000000000000", provider_id: "fixture-direct" };
  const visual = new StandardVisualService({ artifactStore: store, artifactManifest: new StandardArtifactManifestRegistry(),
    registry: new UtilityStandardCapabilityRegistry([{ profile_id: selection.profile_id,
      descriptor: { adapter, execution: "direct", media_kind: "video", registry_identity: null, runninghub_eligible: false,
        selection, supports_cancel: false, input_roles: ["first_frame"] },
      video: { async generate(request) {
        const record = await store.put({ task_id: taskId, kind: "video", path: "provider/source.mp4", bytes: Uint8Array.of(1, 2, 3) });
        return { adapter, artifact: artifactRefSchema.parse({ schema_version: 1, task_id: taskId, id: `art_${"a".repeat(26)}`, digest: record.sha256, kind: "video" }),
          diagnostics: [], task_id: request.task_id, width: 720, height: 1280, duration_seconds: 5, mime_type: "video/mp4" };
      } },
    }]),
  });
  const result = visual.generateVideo({ correlation_id: `correlation_${"a".repeat(26)}`, task_id: taskId, width: 1280, height: 720,
    ...(minimum === undefined ? {} : { minimum_duration_seconds: minimum }),
    prompt: "First-frame motion", selection, parameters: {}, inputs: firstFrame ? [{ kind: "first_frame", resource: resourceRefSchema.parse({ schema_version: 1, task_id: taskId, id: `res_${"a".repeat(26)}`, digest: "a".repeat(64) }) }] : [] },
    new AbortController().signal, retain ? { dimensions: "provider" } : undefined);
  if (retain && firstFrame && (minimum === undefined || minimum <= 5)) await expect(result).resolves.toMatchObject({ artifact: { kind: "video" } });
  else await expect(result).rejects.toMatchObject({ code: firstFrame ? "WORKFLOW_FAILED" : "CONFIG_MISSING" });
  if (!firstFrame) expect(await store.list(taskId)).toEqual([]);
});
