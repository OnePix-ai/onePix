import { createProviderMediaHttpBoundary } from "@onepix/provider-adapters/node/utility-media-http-boundary";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { artifactRefSchema, resourceRefSchema } from "@onepix/domain";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type {
  ModelDescriptor,
  ProviderConfigSnapshot,
  SafeProviderProfileV4,
} from "@onepix/model-ports";
import {
  assertProfileMatchesTemplate,
  canonicalProviderJson,
  createDashScopeBindings,
  DefaultDirectMediaTaskBindingStore,
  createProfileFromTemplate,
  createProviderConfigSnapshot,
  dashScopeImageParameterValidator,
  dashScopeVideoParameterValidator,
  dashScopeVisionParameterValidator,
  klingVideoParameterValidator,
  listTokenPlanReviewedModelDescriptors,
  modelCapabilityFingerprint,
  openAiImageParameterValidator,
  parseTokenPlanOpenAiModelCatalog,
  ProviderConcurrencyRegistry,
  seedanceVideoParameterValidator,
  seedreamImageParameterValidator,
  type DirectMediaResultMaterializer,
  type DirectMediaTaskBindingStore,
  type ProviderSemaphoreClock,
} from "@onepix/provider-adapters";
import type {
  ProviderHttpRequestInput,
  ProviderHttpTransport,
  ProviderMediaHttpTransport,
} from "@onepix/provider-adapters/node";
import { FsArtifactStore } from "@onepix/persistence";
import { describe, expect, it, vi } from "vitest";

import { createUtilityDirectMediaComposition } from "../src/utility/provider/direct-media-composition.js";
import { resolveAgentSpeechVoiceId } from "../src/utility/agent/speech-voice.js";
import {UtilityProviderHost} from "../src/utility/provider/host.js";
import {
  createUtilityDirectMediaResultMaterializer,
} from "../src/utility/provider/direct-media-resources.js";
import {
  createVerifiedDirectMediaOutputRetriever,
} from "../src/utility/provider/workflow-resources.js";

const CREDENTIAL_REF = "credential_01j00000000000000000000000" as const;
const PROFILE_ID = "provider_profile_01j00000000000000000000000" as const;
const LIMITS = {
  concurrency: 2,
  connect_timeout_ms: 100,
  first_byte_timeout_ms: 100,
  idle_timeout_ms: 100,
  max_attempts: 2,
  retry_base_delay_ms: 1,
  retry_max_delay_ms: 10,
  total_timeout_ms: 1_000,
} as const;

describe("Utility direct-media composition", () => {
  it("scopes partner download origins to the resolved Beijing model", () => {
    const base = createProfileFromTemplate({alias:"Bailian",profile_id:PROFILE_ID,template_id:"dashscope-media"});
    const snapshot = providerSnapshot({...base,enabled:true,credential_ref:CREDENTIAL_REF,
      endpoint:{kind:"https",origin:"https://ws-prod.cn-beijing.maas.aliyuncs.com",proxy:null}}, 91);
    const profile = snapshot.profiles[0]!;
    const observed: string[][] = [];
    const composition = compositionFixture(undefined, p => { observed.push([...p.result_origins]); return materializer(); });
    const http = { request: vi.fn() } as unknown as ProviderHttpTransport;
    const concurrency = new ProviderConcurrencyRegistry(providerClock());
    const registration = composition.createRegistration({profile,snapshot,concurrency,http});
    for (const [id, extra] of [
      ["kling/kling-v4-video-generation",["https://v2-fdl.kechuangai.com","https://v4-fdl.kechuangai.com"]],
      ["pixverse/pixverse-v7-t2v",["https://media.pixverseai.cn"]],
      ["vidu/viduq4-preview_img2video",["https://prod-ss-vidu.s3.cn-northwest-1.amazonaws.com.cn"]],
    ] as const) {
      registration.createVideo!(profile.models.find(row=>row.model_id===id)!,{profile,concurrency,http,snapshot_id:snapshot.snapshot_id});
      expect(observed.at(-1)).toEqual([...profile.result_origins,...extra]);
    }
    expect(observed[0]).toEqual(base.result_origins);
    expect(profile.result_origins).toEqual(base.result_origins);
    expect(http.request).not.toHaveBeenCalled();
  });

  it.each(["mixed", "audio-only"])("routes Bailian audio through %s profiles for desktop and Agent", async mode => {
    const base = createProfileFromTemplate({ alias: "Bailian", profile_id: PROFILE_ID, template_id: "dashscope-media" });
    const origin = "https://ws-audio.cn-beijing.maas.aliyuncs.com";
    const select = (model_id: string) => ({ model_id, profile_id: PROFILE_ID, provider_id: base.provider_id });
    const speech = select("qwen-audio-3.1-tts-plus");
    const transcription = select("qwen-audio-3.0-asr-flash");
    const models = mode === "mixed" ? base.models : base.models.filter(
      model => model.model_id === speech.model_id || model.model_id === transcription.model_id,
    );
    expect(models.map(m => m.model_id)).toEqual(expect.arrayContaining([speech.model_id, transcription.model_id]));
    const profile = assertProfileMatchesTemplate({
      ...base, models, endpoint: { kind: "https", proxy: null, origin }, credential_ref: CREDENTIAL_REF, enabled: true,
    });
    const snapshot = createProviderConfigSnapshot({
      schema_version: 6, revision: 1, profiles: [profile], defaults: { speech, transcription }, agent_defaults: {},
    });
    const unexpected = async (): Promise<never> => { throw new Error("Unexpected provider operation"); };
    const source = "https://dashscope-result.oss-cn-hangzhou.aliyuncs.com/speech.mp3";
    const retrieve = vi.fn(async () => ({ bytes: Uint8Array.of(0x49, 0x44, 0x33), mime_type: "audio/mpeg" as const }));
    const json = (body: unknown) => ({
      status: 200, headers: { "content-type": "application/json" }, body: new TextEncoder().encode(JSON.stringify(body)),
    });
    const speechRequest = vi.fn(async () => json({ output: { audio: { data: "", url: source }, finish_reason: "stop" } }));
    const mediaRequest = vi.fn(async () => json({
      output: {
        sentence: { begin_time: 0, channel_id: 0, end_time: 1000, sentence_end: true, sentence_id: 1, text: "你好", words: [] },
        text: "你好",
      },
      request_id: "request-bailian-asr", usage: { duration: 1, input_tokens: 11, output_tokens: 2, total_tokens: 13 },
    }));
    const { grantIssuer } = createProviderMediaHttpBoundary();
    const composition = createUtilityDirectMediaComposition({
      bindings: noWriteBindingStore(), clock: providerClock(), createMaterializer: () => materializer(),
      media: { request: mediaRequest }, observations: { observeFailure: unexpected },
      poll_interval_ms: 1, recovery: { discoverForTaskSnapshot: unexpected }, sleeper: { sleep: unexpected },
      resources: {
        async resolve({ expected_kind }) {
          expect(expected_kind).toBe("audio");
          const audio = mode === "mixed"
            ? { filename: "sample.flac", content_type: "audio/flac" as const }
            : { filename: "sample.wav", content_type: "audio/wav" as const };
          return { ...audio, size: 4, grant: grantIssuer.issue({
            ...audio, byte_length: 4, kind: "audio", async *open() { yield Uint8Array.of(82, 73, 70, 70); },
          }) };
        },
      },
    });
    const host = new UtilityProviderHost({
      clock: providerClock(), credentialResolver: { resolve: unexpected }, directMedia: composition,
      ids: { preparedProviderRegistryId: () => `provider_prepared_${"b".repeat(26)}` },
      directSpeech: {
        http: { request: speechRequest },
        createRetriever: () => ({ retrieve }),
        finalizer: { async finalize(input) {
          return {
            artifact: {
              digest: "a".repeat(64), id: "art_01j00000000000000000000000",
              kind: "audio", schema_version: 1, task_id: input.task_id,
            },
            channels: 1, duration_seconds: 1, format: input.requested_format, sample_rate: 24_000,
          };
        } },
      },
    });
    try {
      await host.applyStartupSnapshot(snapshot);
      const direct = host.retainCurrent();
      const agent = host.retainAgentCurrent();
      try {
        const voices = await host.listVoices(PROFILE_ID, speech.model_id);
        const voice = await resolveAgentSpeechVoiceId(host, speech, undefined);
        expect(voice).toBe("longanhuan_v3.1");
        if (mode === "mixed") {
          const custom = select("cosyvoice-v3.5-plus");
          await expect(resolveAgentSpeechVoiceId(host, custom, undefined)).resolves.toBeUndefined();
          await expect(resolveAgentSpeechVoiceId(host, custom, "my-voice-id")).resolves.toBe("my-voice-id");
        }
        for (const lease of [direct, agent]) {
          expect(lease.speechConfiguration?.(speech)?.voice_ids).toEqual(voices.catalog!.voices.map(row => row.voice_id));
          expect(lease.productionCapabilities?.(speech, "speech")).toMatchObject({ capability: "speech", model_id: speech.model_id });
          expect(lease.resolveSpeech(speech).synthesize).toBeTypeOf("function");
          expect(lease.resolveTranscription(transcription).transcribe).toBeTypeOf("function");
          if (mode === "mixed") expect(lease.resolveImage(select("qwen-image-3.0"))).toBeDefined();
        }
        expect(speechRequest).not.toHaveBeenCalled();
        expect(mediaRequest).not.toHaveBeenCalled();
        const task_id = "task_01j00000000000000000000000";
        const correlation_id = "correlation_01j00000000000000000000000";
        const signal = new AbortController().signal;
        await expect(agent.resolveSpeech(speech).synthesize({
          budget: { max_duration_seconds: 30, max_text_characters: 1000 },
          task_id, correlation_id, format: "mp3", speed: 1, text: "你好", voice: voice!,
        }, signal)).resolves.toMatchObject({ artifact: { kind: "audio" }, format: "mp3" });
        expect(retrieve).toHaveBeenCalledWith({ task_id, correlation_id, source }, expect.any(AbortSignal));
        await expect(direct.resolveTranscription(transcription).transcribe({
          task_id, correlation_id, selection: transcription, language_hints: [],
          audio: resourceRefSchema.parse({ task_id, id: "res_01j00000000000000000000000", schema_version: 1, digest: "a".repeat(64) }),
        }, signal)).resolves.toMatchObject({ transcript: "你好", adapter: profile.adapter });
        expect(mediaRequest).toHaveBeenCalledWith(expect.objectContaining({
          origin, path: "/api/v1/services/aigc/multimodal-generation/generation",
          json: expect.objectContaining({
            model: transcription.model_id, parameters: expect.objectContaining({ format: mode === "mixed" ? "flac" : "wav" }),
          }),
        }), expect.any(AbortSignal));
        expect(mediaRequest).toHaveBeenCalledTimes(1);
        expect(speechRequest).toHaveBeenCalledTimes(1);
        if (mode === "mixed") {
          await host.applyStartupSnapshot(providerSnapshot({
            ...profile, endpoint: { kind: "https", origin: "https://ws-test.us-east-1.maas.aliyuncs.com", proxy: null },
          }, 2));
          await expect(host.listVoices(PROFILE_ID, speech.model_id)).rejects.toThrow();
          const switched = host.retainCurrent();
          try {
            expect(() => switched.resolveSpeech(speech)).toThrow();
            expect(switched.resolveTranscription(select("qwen3-asr-flash"))).toBeDefined();
            expect(switched.resolveImage(select("qwen-image-3.0"))).toBeDefined();
          } finally { switched.release(); }
          expect(agent.speechConfiguration?.(speech)?.voice_ids).toContain(voice);
        }
      } finally { agent.release(); direct.release(); }
    } finally { host.dispose(); }
  });

  it.each(["disabled", "legacy-origin", "asr-only"])("activates %s Bailian without a speech runtime", async mode => {
    const base = createProfileFromTemplate({ alias: "Bailian", profile_id: PROFILE_ID, template_id: "dashscope-media" });
    const models = mode === "asr-only" ? base.models.filter(row => row.capabilities.includes("transcription")) : base.models;
    expect(models.some(row => row.capabilities.includes("transcription"))).toBe(true);
    const profile = {
      ...base, models,
      endpoint: { kind: "https" as const, proxy: null, origin: mode === "legacy-origin" ? "https://dashscope.aliyuncs.com" : "https://ws-audio.cn-beijing.maas.aliyuncs.com" },
      ...(mode === "disabled" ? {} : { enabled: true, credential_ref: CREDENTIAL_REF }),
    };
    const host = new UtilityProviderHost({
      clock: providerClock(), credentialResolver: { async resolve() { throw Error("Unexpected I/O"); } },
      directMedia: compositionFixture(), ids: { preparedProviderRegistryId: () => `provider_prepared_${"c".repeat(26)}` },
    });
    try {
      await host.applyStartupSnapshot(providerSnapshot(profile, 2));
      await expect(host.listVoices(PROFILE_ID, "qwen-audio-3.1-tts-plus")).rejects.toThrow();
      const lease = host.retainCurrent();
      try {
        const asr = () => lease.resolveTranscription({ profile_id: PROFILE_ID, provider_id: "dashscope", model_id: "qwen-audio-3.0-asr-flash" });
        if (mode === "asr-only") expect(asr().transcribe).toBeTypeOf("function");
        else expect(asr).toThrow();
      } finally { lease.release(); }
    } finally { host.dispose(); }
  });

  it("activates a disabled WaveSpeed profile without a Key or media construction", async () => {
    const profile = createProfileFromTemplate({
      alias: "WaveSpeed pending", profile_id: PROFILE_ID, template_id: "wavespeed",
    });
    const snapshot = providerSnapshot(profile, 91);
    const unexpected = async (): Promise<never> => { throw new Error("WaveSpeed disabled I/O"); };
    const composition = createUtilityDirectMediaComposition({
      bindings: noWriteBindingStore(), clock: providerClock(),
      createMaterializer() { throw new Error("WaveSpeed disabled materializer"); },
      issueWaveSpeedUploadAuthority() { throw new Error("Disabled profiles cannot issue upload authority"); },
      media: { request: unexpected }, observations: { observeFailure: unexpected },
      poll_interval_ms: 1, recovery: { discoverForTaskSnapshot: unexpected },
      resources: { resolve: unexpected }, sleeper: { sleep: unexpected },
    });
    const host = new UtilityProviderHost({
      clock: providerClock(), credentialResolver: { resolve: unexpected }, directMedia: composition,
      ids: { preparedProviderRegistryId: () => `provider_prepared_${"b".repeat(26)}` },
    });
    try {
      await expect(host.applyStartupSnapshot(snapshot)).resolves.toEqual({ snapshot_id: snapshot.snapshot_id });
      const lease = host.retainCurrent();
      try {
        expect(lease.snapshot.profiles[0]?.models.map(row => row.model_id)).toEqual([
          "wavespeed-ai/longcat-avatar-1.5/multi", "wavespeed-ai/infinitetalk/multi",
        ]);
        expect(() => lease.resolveVideo({
          profile_id: PROFILE_ID, provider_id: "wavespeed", model_id: "wavespeed-ai/longcat-avatar-1.5/multi",
        })).toThrow();
      } finally { lease.release(); }
    } finally { host.dispose(); }
  });

  it.each([false, true])("routes enabled WaveSpeed models through the native media policy (both=%s)", async (both) => {
    const base = createProfileFromTemplate({ alias: "WaveSpeed", profile_id: PROFILE_ID, template_id: "wavespeed" });
    const models = both ? base.models : base.models.slice(1);
    const snapshot = providerSnapshot({ ...base, models, enabled: true, credential_ref: CREDENTIAL_REF }, 92);
    const policies: string[] = [];
    const boundary = createProviderMediaHttpBoundary();
    const unexpected = async (): Promise<never> => { throw new Error("WaveSpeed construction I/O"); };
    const composition = createUtilityDirectMediaComposition({
      bindings: noWriteBindingStore(), clock: providerClock(),
      issueWaveSpeedUploadAuthority: (profile, saved) => boundary.issueWaveSpeedUploadAuthority(profile, saved),
      createMaterializer(profile, policyId) {
        expect(profile).toEqual(snapshot.profiles[0]);
        policies.push(policyId);
        return materializer();
      },
      media: { request: unexpected }, observations: { observeFailure: unexpected },
      poll_interval_ms: 1, recovery: { discoverForTaskSnapshot: unexpected },
      resources: { resolve: unexpected }, sleeper: { sleep: unexpected },
    });
    const host = new UtilityProviderHost({
      clock: providerClock(), credentialResolver: { resolve: unexpected }, directMedia: composition,
      ids: { preparedProviderRegistryId: () => `provider_prepared_${"c".repeat(26)}` },
    });
    try {
      await host.applyStartupSnapshot(snapshot);
      const lease = host.retainCurrent();
      try {
        for (const { model_id } of models) {
          expect(lease.resolveVideo({ profile_id: PROFILE_ID, provider_id: "wavespeed", model_id })).toBeDefined();
          const descriptor=lease.productionCapabilities?.({profile_id:PROFILE_ID,provider_id:"wavespeed",model_id},"video");
          expect(descriptor?.model_id).toBe(model_id);
          expect(descriptor?.routes[0]?.inputs.map(row=>row.role)).toEqual(["first_frame","driving_audio_left","driving_audio_right"]);
        }
        if (!both) {
          expect(() => lease.resolveVideo({
            profile_id: PROFILE_ID, provider_id: "wavespeed", model_id: "wavespeed-ai/longcat-avatar-1.5/multi",
          })).toThrow();
        }
      } finally { lease.release(); }
      expect(policies).toEqual(["wavespeed-managed"]);
    } finally { host.dispose(); }
  });

  it("acknowledges a normal completed image through the native host without provider I/O",async()=>{
    const base=dashScopeProfile(),profile={...base,models:base.models.map(value=>value.capabilities.includes("image")?{...value,model_id:"wan2.7-image-pro",parameter_schema:dashScopeImageParameterValidator("wan2.7-image-pro")!.parameter_schema}:value)},snapshot=providerSnapshot(profile,90);
    const binding=createDashScopeBindings(profile).find(value=>value.protocol.submission==="async-task"&&value.protocol.capability==="image")!;
    const selectedModel=profile.models.find(value=>value.model_id===binding.protocol.model_id)!;
    const request={task_id:"task_image_ack",correlation_id:`correlation_${"a".repeat(26)}`,selection:{profile_id:profile.profile_id,provider_id:profile.provider_id,model_id:selectedModel.model_id},prompt:"Original image",width:1280,height:1280,inputs:[],parameters:{}};
    let document:unknown;
    const bindings=new DefaultDirectMediaTaskBindingStore({load:async()=>document,update:async transform=>{document=structuredClone(transform(document));}},{isDurable:async()=>true});
    const requestDigest=createHash("sha256").update(canonicalProviderJson(request)).digest("hex");
    const bound=await bindings.withOutputHandoff({task_id:request.task_id,call_id:`provider_${"a".repeat(48)}`,request_digest:requestDigest,provider_snapshot_digest:createHash("sha256").update(canonicalProviderJson(snapshot)).digest("hex")},()=>bindings.bind({task_id:request.task_id,external_task_ref:"original-image-job",snapshot,profile,model:selectedModel,protocol:binding.protocol,credential_ref:profile.credential_ref!,request_digest:requestDigest}));
    const output={kind:"image" as const,task_id:request.task_id,width:1280,height:1280,mime_type:"image/png",artifact:artifactRefSchema.parse({schema_version:1,id:`art_${"a".repeat(26)}`,digest:"b".repeat(64),kind:"image",task_id:request.task_id})};
    await bindings.complete({identity:bound.identity,expected_state:"submitted",observation:{kind:"output",artifact:output.artifact},output});
    const composition=createUtilityDirectMediaComposition({bindings,clock:providerClock(),createMaterializer:()=>materializer(),media:{request:async()=>{throw Error("No provider I/O");}},observations:{observeFailure:async()=>{throw Error("No failure");}},poll_interval_ms:1,recovery:{discoverForTaskSnapshot:async()=>{throw Error("Do not guess task-only identity");}},resources:{resolve:async()=>{throw Error("No resource read");}},sleeper:{sleep:async()=>{}}});
    const host=new UtilityProviderHost({clock:providerClock(),credentialResolver:{resolve:async()=>{throw Error("No credential read");}},directMedia:composition,ids:{preparedProviderRegistryId:()=>`provider_prepared_${"a".repeat(26)}`}});
    try{await host.acknowledgeDirectMediaResult({snapshot,request,output});expect(await bindings.findRecoverableByTaskSnapshot({snapshot,task_id:request.task_id})).toEqual([]);}finally{host.dispose();}
  });
  it("exposes only reviewed retained Token Plan image and silent Wan3 production routes without I/O",()=>{
    const profile=tokenPlanProfile(),snapshot=providerSnapshot(profile,88),request=vi.fn(),registration=compositionFixture().createRegistration({profile:snapshot.profiles[0]!,snapshot,concurrency:new ProviderConcurrencyRegistry(providerClock()),http:{request} as unknown as ProviderHttpTransport});
    const capabilities=registration.production_capabilities??{};
    expect(capabilities["wan3.0-video"]).toMatchObject({adapter:profile.adapter,model_id:"wan3.0-video",model_version:profile.models.find(row=>row.model_id==="wan3.0-video")!.version,capability:"video",routes:[{id:"first-frame",output_sizes:[{width:1920,height:1080},{width:1080,height:1920},{width:1280,height:720},{width:720,height:1280}],lip_sync:"none",inputs:[{role:"first_frame",min:1,max:1}],duration_parameter:"duration",duration_seconds:Array.from({length:29},(_,index)=>index+2)}]});
    for(const [id,count]of [["qwen-image-3.0-pro",3],["wan2.7-image",9],["wan2.7-image-pro",9]] as const){expect(capabilities[id]).toMatchObject({adapter:profile.adapter,model_id:id,capability:"image",routes:[{id:"reference-image",reference_derivation:true,lip_sync:"none",inputs:[{role:"reference_image",min:0,max:count}]}]});expect(registration.image_configurations?.[id]?.dimensions).toMatchObject({kind:"range",min_pixels:768*768,max_pixels:2048*2048,max_aspect_ratio:8});}
    expect(request).not.toHaveBeenCalled();
  });
  it.each(["text-only","unknown-version","unverified"])("does not upgrade a retained %s Wan3 descriptor into a production route",mode=>{
    const profile=tokenPlanProfile(),original=profile.models.find(row=>row.model_id==="wan3.0-video")!;
    const stale={...original,...(mode==="text-only"?{input_modalities:["text" as const],parameter_schema:listTokenPlanReviewedModelDescriptors().find(row=>row.model_id==="happyhorse-1.1-t2v")!.parameter_schema}:mode==="unknown-version"?{version:"unreviewed"}:{verified:false})};
    const snapshot=providerSnapshot({...profile,models:profile.models.map(row=>row.model_id===stale.model_id?stale:row)},89),request=vi.fn(),create=()=>compositionFixture().createRegistration({profile:snapshot.profiles[0]!,snapshot,concurrency:new ProviderConcurrencyRegistry(providerClock()),http:{request} as unknown as ProviderHttpTransport});
    if(mode==="text-only")expect(create().production_capabilities?.[stale.model_id]).toBeUndefined();else expect(create).toThrow("Token Plan registration is invalid");expect(request).not.toHaveBeenCalled();
  });

  it.each([false, true])("composes documented Agent Plan model capabilities without submitting media (enabled=%s)", enabled => {
    const created = createProfileFromTemplate({ alias: "Agent Plan", profile_id: PROFILE_ID, template_id: "volcengine-agent-plan" });
    const p = { ...created, enabled, ...(enabled ? { credential_ref: CREDENTIAL_REF } : {}) };
    const snapshot = providerSnapshot(p, 30);
    const clock = providerClock();
    const concurrency = new ProviderConcurrencyRegistry(clock);
    const http = { request: vi.fn() } as unknown as ProviderHttpTransport;
    const registration = compositionFixture().createRegistration({ profile: snapshot.profiles[0]!, snapshot, concurrency, http });
    expect(registration.descriptor.capabilities).toEqual(["text", "vision", "image", "video", "speech", "transcription"]);
    expect(registration.directMediaBindings?.map(({ protocol }) => [protocol.capability, protocol.model_id]))
      .toEqual([
        ["vision", "doubao-seed-2.1-pro"],
        ["vision", "doubao-seed-2.0-mini"],
        ["vision", "doubao-seed-2.1-lite"],
        ["vision", "doubao-seed-evolving"],
        ["vision", "deepseek-v4.1-flash"],
        ["vision", "deepseek-v4.1-flash-1214"],
        ["vision", "deepseek-v4.1-flash-economy"],
        ["vision", "glm-5.3-flash"],
        ["vision", "kimi-k2.8-preview"],
        ["vision", "kimi-k3.1-pro"],
        ["vision", "glm-5.4"],
        ["vision", "minimax-m4"],
        ["image", "doubao-seedream-5-0-pro"],
        ["image", "doubao-seedream-5.0-flash"],
        ["image", "doubao-seedream-5.0-pro"],
        ["image", "doubao-seedream-5.5"],
        ["video", "doubao-seedance-2.5"],
        ["video", "doubao-seedance-2.5-flash"],
        ["video", "doubao-seedance-2.0"],
        ["video", "doubao-seedance-2.0-fast"],
        ["video", "doubao-seedance-2.0-mini"],
      ]);
    expect(registration.connection.mode).toBe(enabled ? "remote-safe" : "local-validation");
    if (enabled) {
      const context = { profile: snapshot.profiles[0]!, snapshot_id: snapshot.snapshot_id, concurrency, http };
      expect(registration.createText!(p.models.find(m => m.capabilities.includes("text"))!, context)).toBeDefined();
      expect(registration.createVision!(p.models.find(m => m.model_id === "glm-5.4")!, context)).toBeDefined();
      expect(registration.createImage!(p.models.find(m => m.capabilities.includes("image"))!, context)).toBeDefined();
      expect(registration.createVideo!(p.models.find(m => m.capabilities.includes("video"))!, context)).toBeDefined();
      expect(() => registration.createText!(p.models.find(m => m.capabilities.includes("image"))!, context)).toThrow();
    }
    expect(http.request).not.toHaveBeenCalled();
  });

  it("composes a verified Agent Plan text model with its image resource resolver", () => {
    const created = createProfileFromTemplate({ alias: "Agent Plan", profile_id: PROFILE_ID, template_id: "volcengine-agent-plan" });
    const profile = { ...created, enabled: true, credential_ref: CREDENTIAL_REF };
    const selected = profile.models.find(model => model.capabilities.includes("text"))!;
    const snapshot = providerSnapshot({
      ...profile,
      models: profile.models.map(model => model !== selected ? model : {
        ...model,
        capability_observations: [{
          schema_version: 1, feature: "vision", state: "supported", source: "probe", reason: "verified-image-input",
          observed_at: "2026-10-22T00:00:00.000Z", execution_fingerprint: modelCapabilityFingerprint(profile, model),
        }],
      }),
    }, 31);
    const pinned = snapshot.profiles[0]!;
    const model = pinned.models.find(entry => entry.model_id === selected.model_id)!;
    const concurrency = new ProviderConcurrencyRegistry(providerClock());
    const http = { request: vi.fn() } as unknown as ProviderHttpTransport;
    const registration = compositionFixture().createRegistration({ profile: pinned, snapshot, concurrency, http });
    const text = registration.createText!(model, { profile: pinned, snapshot_id: snapshot.snapshot_id, concurrency, http });
    expect(text.generateWithImages).toBeTypeOf("function");
    expect(http.request).not.toHaveBeenCalled();
  });

  it("constructs all exact production registrations without network I/O", () => {
    const profiles = [
      openAiProfile(),
      dashScopeProfile(),
      arkProfile(),
      klingProfile(),
      tokenPlanProfile(),
    ] as const;
    const policies: string[] = [];
    const request = vi.fn();
    const composition = createUtilityDirectMediaComposition({
      bindings: bindingStore(),
      clock: providerClock(),
      createMaterializer(_profile, policyId) {
        policies.push(policyId);
        return materializer();
      },
      media: { request } as unknown as ProviderMediaHttpTransport,
      observations: {
        async observeFailure() {
          throw new Error("not called during registration");
        },
      },
      poll_interval_ms: 1,
      recovery: {
        async discoverForTaskSnapshot() {
          return undefined;
        },
      },
      resources: {
        async resolve() {
          throw new Error("not called during registration");
        },
      },
      sleeper: {
        async sleep() {},
      },
    });

    const registrations = profiles.map((source, index) => {
      const selectedSnapshot = providerSnapshot(source, index + 1);
      const profile = selectedSnapshot.profiles[0]!;
      const registration = composition.createRegistration({
        concurrency: new ProviderConcurrencyRegistry(providerClock()),
        http: { request } as unknown as ProviderHttpTransport,
        profile,
        snapshot: selectedSnapshot,
      });
      composition.validate(profile, selectedSnapshot);
      return registration;
    });

    expect(registrations.map(({ descriptor }) => descriptor.provider_id)).toEqual([
      "openai-image",
      "dashscope",
      "volcengine-ark",
      "kling",
      "aliyun-token-plan",
    ]);
    expect(registrations.map(({ connection }) => connection.mode)).toEqual([
      "remote-safe",
      "local-validation",
      "local-validation",
      "local-validation",
      "remote-safe",
    ]);
    expect(registrations.map(({ directMediaBindings }) =>
      directMediaBindings?.map(({ protocol }) => protocol.capability)
    )).toEqual([
      ["image"],
      ["vision", "image", "video"],
      ["image", "video"],
      ["video"],
      [
        ...profiles[4].models.filter(model => model.capabilities.includes("vision")).map(() => "vision"),
        "image", "image", "image",
        "video", "video", "video", "video", "video",
      ],
    ]);
    expect(registrations.at(-1)?.createTranscription).toBeTypeOf("function");
    expect(policies).toEqual([
      "base64-only",
      "base64-only",
      "dashscope-managed",
      "dashscope-managed",
      "ark-managed",
      "ark-managed",
      "kling-managed",
      "kling-managed",
      "dashscope-managed",
    ]);
    expect(request).not.toHaveBeenCalled();
  });

  it("keeps a disabled exact profile catalogued but non-runnable", () => {
    const disabled: SafeProviderProfileV4 = { ...openAiProfile(), enabled: false };
    const selectedSnapshot = providerSnapshot(disabled, 10);
    const composition = compositionFixture();

    const registration = composition.createRegistration({
      concurrency: {} as never,
      http: {} as ProviderHttpTransport,
      profile: selectedSnapshot.profiles[0]!,
      snapshot: selectedSnapshot,
    });

    expect(registration.directMediaBindings).toHaveLength(1);
    expect(registration.createImage).toBeTypeOf("function");
    expect(() => composition.validate(
      selectedSnapshot.profiles[0]!,
      selectedSnapshot,
    )).toThrow(TypeError);
  });

  it("resolves each configured OpenAI Image model with its own image constraints", async () => {
    const base = openAiProfile();
    const [prototype] = base.models;
    const configured = [
      ["chatgpt-image-latest", "sizes"],
      ["gpt-image-2.6-sunburst", "range"],
      ["gpt-image-2.6-flare", "range"],
      ["gpt-image-1.5", "sizes"],
      ["gpt-image-1-mini", "sizes"],
    ] as const;
    const models = configured.map(([model_id]) => ({ ...prototype!, model_id }));
    const snapshot = providerSnapshot({ ...base, models }, 94);
    const unexpected = async (): Promise<never> => { throw new Error("Image port resolution made an external call"); };
    const host = new UtilityProviderHost({
      clock: providerClock(), credentialResolver: { resolve: unexpected }, directMedia: compositionFixture(),
      ids: { preparedProviderRegistryId: () => `provider_prepared_${"e".repeat(26)}` },
    });
    try {
      await host.applyStartupSnapshot(snapshot);
      const lease = host.retainCurrent();
      try {
        for (const [model_id, kind] of configured) {
          const selection = { profile_id: PROFILE_ID, provider_id: "openai-image", model_id };
          expect(lease.resolveImage(selection)).toBeDefined();
          expect(lease.imageConfiguration?.(selection)?.dimensions.kind).toBe(kind);
          expect(lease.productionCapabilities?.(selection, "image")).toMatchObject({
            model_id, routes: [{ id: "reference-image", inputs: [{ role: "reference_image", max: 16 }] }],
          });
        }
        expect(() => lease.resolveImage({
          profile_id: PROFILE_ID, provider_id: "openai-image", model_id: "gpt-image-2",
        })).toThrow();
      } finally { lease.release(); }
    } finally { host.dispose(); }
  });

  it.each([false, true])("activates an empty OpenAI Image profile (enabled=%s)", async (enabled) => {
    const { credential_ref, ...base } = openAiProfile();
    const snapshot = providerSnapshot({
      ...base,
      enabled,
      models: [],
      ...(enabled ? { credential_ref } : {}),
    }, 93);
    const unexpected = async (): Promise<never> => { throw new Error("Empty profile made an external call"); };
    const composition = createUtilityDirectMediaComposition({
      bindings: noWriteBindingStore(), clock: providerClock(),
      createMaterializer() { throw new Error("Empty profile constructed a materializer"); },
      media: { request: unexpected }, observations: { observeFailure: unexpected },
      poll_interval_ms: 1, recovery: { discoverForTaskSnapshot: unexpected },
      resources: { resolve: unexpected }, sleeper: { sleep: unexpected },
    });
    const host = new UtilityProviderHost({
      clock: providerClock(), credentialResolver: { resolve: unexpected }, directMedia: composition,
      ids: { preparedProviderRegistryId: () => `provider_prepared_${"d".repeat(26)}` },
    });
    try {
      await expect(host.applyStartupSnapshot(snapshot)).resolves.toEqual({ snapshot_id: snapshot.snapshot_id });
      const lease = host.retainCurrent();
      try {
        expect(lease.snapshot.profiles[0]?.models).toEqual([]);
        expect(() => lease.resolveImage({
          profile_id: PROFILE_ID, provider_id: "openai-image", model_id: "gpt-image-2",
        })).toThrow();
      } finally { lease.release(); }
      if (enabled) {
        await expect(host.testConnection(PROFILE_ID, new AbortController().signal)).resolves.toEqual({
          mode: "local-validation", provider_id: "openai-image",
        });
      }
    } finally { host.dispose(); }
  });

  it.each(["dashscope-media", "kling-video", "volcengine-ark-media", "wavespeed"])(
    "activates empty %s without constructing a media port",
    async (template_id) => {
      const base = createProfileFromTemplate({ alias: "Editable media", profile_id: PROFILE_ID, template_id });
      const videoModel = base.models.find(({ capabilities }) => capabilities.includes("video"))!;
      const snapshot = providerSnapshot({ ...base, credential_ref: CREDENTIAL_REF, enabled: true, models: [] }, 96);
      const unexpected = async (): Promise<never> => { throw new Error("Empty media profile made an external call"); };
      const composition = createUtilityDirectMediaComposition({
        bindings: noWriteBindingStore(), clock: providerClock(),
        createMaterializer() { throw new Error("Empty profile constructed a materializer"); },
        issueWaveSpeedUploadAuthority() { throw new Error("Empty profile issued upload authority"); },
        media: { request: unexpected }, observations: { observeFailure: unexpected },
        poll_interval_ms: 1, recovery: { discoverForTaskSnapshot: unexpected },
        resources: { resolve: unexpected }, sleeper: { sleep: unexpected },
      });
      const host = new UtilityProviderHost({
        clock: providerClock(), credentialResolver: { resolve: unexpected }, directMedia: composition,
        ids: { preparedProviderRegistryId: () => `provider_prepared_${"d".repeat(26)}` },
      });
      try {
        await expect(host.applyStartupSnapshot(snapshot)).resolves.toEqual({ snapshot_id: snapshot.snapshot_id });
        const lease = host.retainCurrent();
        try {
          expect(() => lease.resolveVideo({
            profile_id: PROFILE_ID, provider_id: base.provider_id, model_id: videoModel.model_id,
          })).toThrow();
        } finally { lease.release(); }
        await expect(host.testConnection(PROFILE_ID, new AbortController().signal)).resolves.toEqual({
          mode: "local-validation", provider_id: base.provider_id,
        });
      } finally { host.dispose(); }
    },
  );

  it("resolves discovered Token Plan vision and video defaults on the desktop task path", async () => {
    const models = parseTokenPlanOpenAiModelCatalog(new TextEncoder().encode(JSON.stringify({
      object: "list",
      data: ["qwen4-max", "deepseek-v4.1-flash", "deepseek-v4-pro"].map(id => ({ object: "model", id })),
    })));
    const profile = { ...tokenPlanProfile(), models };
    const selection = (model_id: string) => ({ model_id, profile_id: PROFILE_ID, provider_id: profile.provider_id });
    const defaults = { vision: selection("deepseek-v4.1-flash"), video: selection("happywan") };
    const snapshot = createProviderConfigSnapshot({ schema_version: 6, revision: 1, profiles: [profile], defaults, agent_defaults: {} });
    const host = new UtilityProviderHost({
      clock: providerClock(), credentialResolver: { async resolve() { throw new Error("Unexpected credential access"); } },
      directMedia: compositionFixture(),
      ids: { preparedProviderRegistryId: () => `provider_prepared_${"e".repeat(26)}` },
    });
    try {
      await host.applyStartupSnapshot(snapshot);
      const lease = host.retainCurrent();
      try {
        expect(lease.defaults).toMatchObject(defaults);
        expect(lease.resolveVision(defaults.vision).analyze).toBeTypeOf("function");
        expect(lease.resolveVision(selection("qwen4-max")).analyze).toBeTypeOf("function");
        expect(lease.resolveText(defaults.vision).generateWithImages).toBeTypeOf("function");
        expect(lease.resolveText(selection("qwen4-max")).generateWithImages).toBeTypeOf("function");
        expect(lease.resolveText(selection("deepseek-v4-pro")).generateWithImages).toBeUndefined();
        expect(lease.resolveVideo(defaults.video).generate).toBeTypeOf("function");
      } finally { lease.release(); }
    } finally { host.dispose(); }
  });

  it("activates a DashScope profile that keeps only its vision model", async () => {
    const base = dashScopeProfile();
    const model = base.models.find(({ capabilities }) => capabilities.includes("vision"))!;
    const snapshot = providerSnapshot({ ...base, models: [model] }, 97);
    const unexpected = async (): Promise<never> => { throw new Error("Vision port resolution made an external call"); };
    const host = new UtilityProviderHost({
      clock: providerClock(), credentialResolver: { resolve: unexpected }, directMedia: compositionFixture(),
      ids: { preparedProviderRegistryId: () => `provider_prepared_${"e".repeat(26)}` },
    });
    try {
      await host.applyStartupSnapshot(snapshot);
      const lease = host.retainCurrent();
      try {
        expect(lease.resolveVision({ profile_id: PROFILE_ID, provider_id: base.provider_id, model_id: model.model_id })).toBeDefined();
      } finally { lease.release(); }
    } finally { host.dispose(); }
  });

  it.each([false, true])("refreshes documented image models for an empty OpenAI Image profile (enabled=%s)", async (enabled) => {
    const base = createProfileFromTemplate({ alias: "OpenAI Image", profile_id: PROFILE_ID, template_id: "openai-image" });
    const proxy = { origin: "http://127.0.0.1:10808" };
    const snapshot = providerSnapshot({
      ...base,
      credential_ref: CREDENTIAL_REF,
      enabled,
      endpoint: { kind: "https", origin: "https://api.openai.com", proxy },
      models: [],
    }, 95);
    const mixedCatalog = [
      "gpt-image-2.6-sunburst",
      "gpt-6.1-sol",
      "gpt-4o-mini-transcribe",
      "text-embedding-3-small",
      "dall-e-3",
      "gpt-image-1",
      "unreviewed-image-model",
      "chatgpt-image-latest",
      "gpt-image-2.6-flare",
      "gpt-image-2.6-sunburst",
    ];
    const request = vi.fn(async (_input: ProviderHttpRequestInput) => ({
      body: new TextEncoder().encode(JSON.stringify({
        object: "list",
        data: mixedCatalog.map((id) => ({ id, object: "model", shutdown_date: null })),
      })),
      headers: {},
      status: 200,
    }));
    const unexpected = async (): Promise<never> => { throw new Error("Unexpected model refresh dependency"); };
    const host = new UtilityProviderHost({
      clock: providerClock(),
      createHttpTransport: () => ({ request }) as unknown as ProviderHttpTransport,
      credentialResolver: { resolve: unexpected },
      directMedia: compositionFixture(),
      ids: { preparedProviderRegistryId: () => `provider_prepared_${"f".repeat(26)}` },
    });
    try {
      await host.applyStartupSnapshot(snapshot);
      expect(request).not.toHaveBeenCalled();
      const refreshed = await host.refreshModels(PROFILE_ID, new AbortController().signal);
      expect(refreshed).toEqual({
        models: ["chatgpt-image-latest", "gpt-image-2.6-flare", "gpt-image-2.6-sunburst"].map((model_id) => ({
          ...base.models[0]!, model_id,
        })),
        profile_id: PROFILE_ID,
        stale: false,
      });
      expect(request).toHaveBeenCalledTimes(1);
      expect(request.mock.calls[0]?.[0]).toMatchObject({
        credential: {
          credential_ref: CREDENTIAL_REF,
          placements: [{ kind: "bearer" }],
          purpose: { authorization: "bearer", kind: "provider-http", profile_id: PROFILE_ID, provider_id: "openai-image" },
        },
        method: "GET",
        operation: "read",
        origin: "https://api.openai.com",
        path: "/v1/models",
        proxy,
        redirectPolicy: "reject",
      });
      const lease = host.retainCurrent();
      try {
        expect(lease.snapshot.profiles[0]?.models).toEqual([]);
      } finally { lease.release(); }
    } finally { host.dispose(); }
  });

  it("keeps a disabled Token Plan profile dormant without constructing media resources", () => {
    const profile = createProfileFromTemplate({
      alias: "Token Plan",
      profile_id: PROFILE_ID,
      template_id: "aliyun-token-plan-personal",
    });
    const selectedSnapshot = providerSnapshot(profile, 11);
    const createMaterializer = vi.fn(() => materializer());
    const composition = createUtilityDirectMediaComposition({
      bindings: bindingStore(),
      clock: providerClock(),
      createMaterializer,
      media: { async request() { throw new Error("unexpected HTTP"); } },
      observations: {
        async observeFailure() {
          throw new Error("unexpected observation");
        },
      },
      poll_interval_ms: 1,
      recovery: { async discoverForTaskSnapshot() { return undefined; } },
      resources: {
        async resolve() {
          throw new Error("unexpected resource resolution");
        },
      },
      sleeper: { async sleep() {} },
    });

    const registration = composition.createRegistration({
      concurrency: new ProviderConcurrencyRegistry(providerClock()),
      http: {
        async request() { throw new Error("unexpected HTTP"); },
      } as unknown as ProviderHttpTransport,
      profile: selectedSnapshot.profiles[0]!,
      snapshot: selectedSnapshot,
    });

    expect(registration.directMediaBindings).toHaveLength(0);
    expect(createMaterializer).not.toHaveBeenCalled();
  });

  it("defers enabled Token Plan media materialization until a provider result exists", () => {
    const selectedSnapshot = providerSnapshot(tokenPlanProfile(), 12);
    const createMaterializer = vi.fn(() => materializer());
    const composition = createUtilityDirectMediaComposition({
      bindings: bindingStore(),
      clock: providerClock(),
      createMaterializer,
      media: { async request() { throw new Error("unexpected HTTP"); } },
      observations: {
        async observeFailure() {
          throw new Error("unexpected observation");
        },
      },
      poll_interval_ms: 1,
      recovery: { async discoverForTaskSnapshot() { return undefined; } },
      resources: {
        async resolve() {
          throw new Error("unexpected resource resolution");
        },
      },
      sleeper: { async sleep() {} },
    });

    const registration = composition.createRegistration({
      concurrency: new ProviderConcurrencyRegistry(providerClock()),
      http: { async request() { throw new Error("unexpected HTTP"); } } as unknown as ProviderHttpTransport,
      profile: selectedSnapshot.profiles[0]!,
      snapshot: selectedSnapshot,
    });

    const expectedIds = selectedSnapshot.profiles[0]!.models.filter(model =>
      model.capabilities.some(capability => ["vision", "image", "video"].includes(capability)),
    ).map(model => model.model_id);
    expect(registration.directMediaBindings?.map(({ protocol }) => protocol.model_id).sort()).toEqual(expectedIds.sort());
    expect(registration.directMediaBindings?.find(({protocol}) => protocol.model_id === "happywan")?.protocol)
      .toMatchObject({capability:"video",protocol:"dashscope-video-happywan"});
    expect(registration.directMediaBindings?.filter(({ protocol }) =>
      protocol.model_id === "wan3.0-video"
    )).toHaveLength(1);
    expect(createMaterializer).not.toHaveBeenCalled();
  });

  it("constructs the concrete Token Plan output resources used by Utility", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-token-plan-media-"));
    const tasksRoot = join(root, "tasks");
    const mediaRoot = join(root, "media");
    await mkdir(tasksRoot, { recursive: true });
    await mkdir(mediaRoot, { recursive: true });
    try {
      const profile = tokenPlanProfile();
      const urlRetriever = createVerifiedDirectMediaOutputRetriever({
        outputPolicy: {
          endpoint_origin: profile.endpoint.origin,
          policy_id: "dashscope-managed",
          result_origins: profile.result_origins,
        },
        utilityRoot: mediaRoot,
      });

      expect(() => createUtilityDirectMediaResultMaterializer({
        artifactStore: new FsArtifactStore(tasksRoot, { now: () => new Date(0) }),
        ids: {
          nextArtifactId: () => "art_01j00000000000000000000000",
          nextCorrelationId: () => "correlation_01j00000000000000000000000",
        },
        async resolveRuntime(): Promise<never> {
          throw new Error("runtime resolution is outside construction");
        },
        urlRetriever,
        utilityRoot: mediaRoot,
      })).not.toThrow();
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("delegates restart discovery with the complete original snapshot", async () => {
    const selectedSnapshot = providerSnapshot(klingProfile(), 20);
    const discover = vi.fn(async () => undefined);
    const composition = compositionFixture(discover);

    await expect(composition.recover(
      "task_01j00000000000000000000000",
      selectedSnapshot,
    )).resolves.toBeUndefined();
    expect(discover).toHaveBeenCalledWith({
      snapshot: selectedSnapshot,
      task_id: "task_01j00000000000000000000000",
    });
  });
});

function compositionFixture(
  discoverForTaskSnapshot = async () => undefined,
  createMaterializer: (profile: SafeProviderProfileV4) => DirectMediaResultMaterializer = () => materializer(),
) {
  return createUtilityDirectMediaComposition({
    bindings: bindingStore(),
    clock: providerClock(),
    createMaterializer,
    media: { async request() { throw new Error("unexpected HTTP"); } },
    observations: {
      async observeFailure() {
        throw new Error("unexpected observation");
      },
    },
    poll_interval_ms: 1,
    recovery: { discoverForTaskSnapshot },
    resources: {
      async resolve() {
        throw new Error("unexpected resource resolution");
      },
    },
    sleeper: { async sleep() {} },
  });
}

function providerClock(): ProviderSemaphoreClock {
  return {
    clearTimeout() {},
    now: () => 0,
    setTimeout: () => 1,
  };
}

function noWriteBindingStore(): DirectMediaTaskBindingStore {
  return new DefaultDirectMediaTaskBindingStore({
    load: async () => undefined,
    update: async () => { throw new Error("unexpected binding write"); },
  }, { isDurable: async () => false });
}

function bindingStore(): DirectMediaTaskBindingStore {
  const unexpected = async (): Promise<never> => {
    throw new Error("unexpected binding operation");
  };
  return {
    bind: unexpected,
    complete: unexpected,
    require: unexpected,
    transition: unexpected,
  };
}

function materializer(): DirectMediaResultMaterializer {
  return {
    async materialize() {
      throw new Error("unexpected materialization");
    },
  };
}

function providerSnapshot(
  profile: SafeProviderProfileV4,
  revision: number,
): ProviderConfigSnapshot {
  return createProviderConfigSnapshot({
    defaults: {},
    profiles: [profile],
    revision,
    agent_defaults: {},
    schema_version: 6,
  });
}

function model(input: Omit<ModelDescriptor, "verified">): ModelDescriptor {
  return { ...input, verified: true };
}

function tokenPlanProfile(): SafeProviderProfileV4 {
  const created = createProfileFromTemplate({
    alias: "Token Plan",
    profile_id: PROFILE_ID,
    template_id: "aliyun-token-plan-personal",
  });
  return assertProfileMatchesTemplate({
    ...created,
    credential_ref: CREDENTIAL_REF,
    enabled: true,
    models: listTokenPlanReviewedModelDescriptors(),
  });
}

function openAiProfile(): SafeProviderProfileV4 {
  const adapter = { id: "openai-image", version: "1.0.0" } as const;
  return {
    adapter,
    alias: "OpenAI Image",
    config: {},
    credential_kind: "bearer",
    credential_ref: CREDENTIAL_REF,
    display_name: "OpenAI Image",
    enabled: true,
    endpoint: { kind: "https", origin: "https://api.openai.com", proxy: null },
    limits: LIMITS,
    models: [model({
      adapter,
      capabilities: ["image"],
      input_modalities: ["text", "image"],
      model_id: "gpt-image-2",
      output_modalities: ["image"],
      parameter_schema: openAiImageParameterValidator.parameter_schema,
      provider_id: "openai-image",
      version: "2026-04-21",
    })],
    profile_id: PROFILE_ID,
    provider_id: "openai-image",
    result_origins: [],
    template_id: "openai-image",
    template_version: 1,
  };
}

function dashScopeProfile(): SafeProviderProfileV4 {
  const adapter = { id: "dashscope-media", version: "1.0.0" } as const;
  const visionParameters = dashScopeVisionParameterValidator(
    "qwen3.5-plus-2026-02-15",
  )!;
  const imageParameters = dashScopeImageParameterValidator("wan2.7-image")!;
  const videoParameters = dashScopeVideoParameterValidator(
    "wan2.7-t2v-2026-06-12",
  )!;
  return {
    adapter,
    alias: "DashScope",
    config: {},
    credential_kind: "bearer",
    credential_ref: CREDENTIAL_REF,
    display_name: "DashScope",
    enabled: true,
    endpoint: {
      kind: "https",
      origin: "https://dashscope.aliyuncs.com",
      proxy: null,
    },
    limits: LIMITS,
    models: [
      model({
        adapter,
        capabilities: ["vision"],
        input_modalities: ["text", "image", "video"],
        model_id: "qwen3.5-plus-2026-02-15",
        output_modalities: ["text", "json"],
        parameter_schema: visionParameters.parameter_schema,
        provider_id: "dashscope",
        version: "2026-02-15",
      }),
      model({
        adapter,
        capabilities: ["image"],
        input_modalities: ["text", "image"],
        model_id: "wan2.7-image",
        output_modalities: ["image"],
        parameter_schema: imageParameters.parameter_schema,
        provider_id: "dashscope",
        version: "2026-01-01",
      }),
      model({
        adapter,
        capabilities: ["video"],
        input_modalities: ["text", "audio"],
        model_id: "wan2.7-t2v-2026-06-12",
        output_modalities: ["video"],
        parameter_schema: videoParameters.parameter_schema,
        provider_id: "dashscope",
        version: "2026-06-12",
      }),
    ],
    profile_id: PROFILE_ID,
    provider_id: "dashscope",
    result_origins: ["https://dashscope-result.oss-cn-hangzhou.aliyuncs.com"],
    template_id: "dashscope-media",
    template_version: 1,
  };
}

function arkProfile(): SafeProviderProfileV4 {
  const adapter = { id: "volcengine-ark-media", version: "1.0.0" } as const;
  return {
    adapter,
    alias: "Volcengine Ark",
    config: {},
    credential_kind: "bearer",
    credential_ref: CREDENTIAL_REF,
    display_name: "Volcengine Ark",
    enabled: true,
    endpoint: {
      kind: "https",
      origin: "https://ark.cn-beijing.volces.com",
      proxy: null,
    },
    limits: LIMITS,
    models: [
      model({
        adapter,
        capabilities: ["image"],
        input_modalities: ["text", "image"],
        model_id: "doubao-seedream-5-0-260128",
        output_modalities: ["image"],
        parameter_schema: seedreamImageParameterValidator.parameter_schema,
        provider_id: "volcengine-ark",
        version: "260128",
      }),
      model({
        adapter,
        capabilities: ["video"],
        input_modalities: ["text", "image"],
        model_id: "doubao-seedance-2-0-260128",
        output_modalities: ["video"],
        parameter_schema: seedanceVideoParameterValidator.parameter_schema,
        provider_id: "volcengine-ark",
        version: "260128",
      }),
    ],
    profile_id: PROFILE_ID,
    provider_id: "volcengine-ark",
    result_origins: ["https://ark.cn-beijing.volces.com"],
    template_id: "volcengine-ark-media",
    template_version: 1,
  };
}

function klingProfile(): SafeProviderProfileV4 {
  const adapter = { id: "kling-video", version: "1.0.0" } as const;
  return {
    adapter,
    alias: "Kling Video",
    config: {},
    credential_kind: "kling-access-secret",
    credential_ref: CREDENTIAL_REF,
    display_name: "Kling Video",
    enabled: true,
    endpoint: {
      kind: "https",
      origin: "https://api-beijing.klingai.com",
      proxy: null,
    },
    limits: LIMITS,
    models: [model({
      adapter,
      capabilities: ["video"],
      input_modalities: ["text", "image"],
      model_id: "kling-v3",
      output_modalities: ["video"],
      parameter_schema: klingVideoParameterValidator.parameter_schema,
      provider_id: "kling",
      version: "2026-01-01",
    })],
    profile_id: PROFILE_ID,
    provider_id: "kling",
    result_origins: ["https://cdn.klingai.com"],
    template_id: "kling-video",
    template_version: 1,
  };
}
