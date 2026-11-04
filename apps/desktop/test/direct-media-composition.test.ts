import { createProviderMediaHttpBoundary } from "@onepix/provider-adapters/node/utility-media-http-boundary";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import {artifactRefSchema} from "@onepix/domain";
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
  verifyProviderConfigSnapshot,
  dashScopeImageParameterValidator,
  dashScopeVideoParameterValidator,
  dashScopeVisionParameterValidator,
  klingVideoParameterValidator,
  listTokenPlanReviewedModelDescriptors,
  openAiImageParameterValidator,
  ProviderConcurrencyRegistry,
  seedanceVideoParameterValidator,
  seedreamImageParameterValidator,
  type DirectMediaResultMaterializer,
  type DirectMediaTaskBindingStore,
  type ProviderSemaphoreClock,
} from "@onepix/provider-adapters";
import type {
  ProviderHttpTransport,
  ProviderMediaHttpTransport,
} from "@onepix/provider-adapters/node";
import { FsArtifactStore } from "@onepix/persistence";
import { describe, expect, it, vi } from "vitest";

import { createUtilityDirectMediaComposition } from "../src/utility/provider/direct-media-composition.js";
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

  it("routes both enabled WaveSpeed models through the native media policy without submitting", async () => {
    const base = createProfileFromTemplate({ alias: "WaveSpeed", profile_id: PROFILE_ID, template_id: "wavespeed" });
    const snapshot = providerSnapshot({ ...base, enabled: true, credential_ref: CREDENTIAL_REF }, 92);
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
        for (const model_id of ["wavespeed-ai/longcat-avatar-1.5/multi", "wavespeed-ai/infinitetalk/multi"]) {
          expect(lease.resolveVideo({ profile_id: PROFILE_ID, provider_id: "wavespeed", model_id })).toBeDefined();
          const descriptor=lease.productionCapabilities?.({profile_id:PROFILE_ID,provider_id:"wavespeed",model_id},"video");
          expect(descriptor?.model_id).toBe(model_id);
          expect(descriptor?.routes[0]?.inputs.map(row=>row.role)).toEqual(["first_frame","driving_audio_left","driving_audio_right"]);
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
    expect(registration.descriptor.capabilities).toEqual(["text", "image", "video", "speech", "transcription"]);
    expect(registration.directMediaBindings).toHaveLength(6);
    expect(registration.connection.mode).toBe(enabled ? "remote-safe" : "local-validation");
    if (enabled) {
      const context = { profile: snapshot.profiles[0]!, snapshot_id: snapshot.snapshot_id, concurrency, http };
      expect(registration.createText!(p.models.find(m => m.capabilities.includes("text"))!, context)).toBeDefined();
      expect(registration.createImage!(p.models.find(m => m.capabilities.includes("image"))!, context)).toBeDefined();
      expect(registration.createVideo!(p.models.find(m => m.capabilities.includes("video"))!, context)).toBeDefined();
      expect(() => registration.createText!(p.models.find(m => m.capabilities.includes("image"))!, context)).toThrow();
    }
    expect(http.request).not.toHaveBeenCalled();
  });

  it("retains video production bindings from a frozen Plan snapshot containing the unused vector descriptor", () => {
    const base = createProfileFromTemplate({ alias: "Existing Plan", profile_id: PROFILE_ID, template_id: "volcengine-agent-plan" });
    const profile = { ...base, enabled: true, credential_ref: CREDENTIAL_REF, models: [...base.models, {
      adapter: base.adapter, provider_id: base.provider_id, model_id: "doubao-embedding-vision", version: "2026-11-05",
      verified: true, capabilities: ["embedding"], input_modalities: ["text"], output_modalities: ["json"],
      parameter_schema: { type: "object", properties: {}, additionalProperties: false },
    }] };
    const body = { schema_version: 6, revision: 30, profiles: [profile], defaults: {}, agent_defaults: {} };
    const snapshot = verifyProviderConfigSnapshot({ ...body, snapshot_id: `provider_snapshot_${createHash("sha256").update(canonicalProviderJson(body)).digest("hex")}` });
    const clock = providerClock(), concurrency = new ProviderConcurrencyRegistry(clock), http = { request: vi.fn() } as unknown as ProviderHttpTransport;
    const registration = compositionFixture().createRegistration({ profile: snapshot.profiles[0]!, snapshot, concurrency, http });
    const selected = snapshot.profiles[0]!.models.find(model => model.capabilities.includes("video"))!;
    expect(registration.createVideo!(selected, { profile: snapshot.profiles[0]!, snapshot_id: snapshot.snapshot_id, concurrency, http })).toBeDefined();
    expect(registration.descriptor.capabilities).not.toContain("embedding");
    expect("createEmbedding" in registration).toBe(false);
    expect(registration.directMediaBindings).toHaveLength(6);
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
        "vision", "vision", "vision",
        "image", "image", "image",
        "video", "video", "video", "video",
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

    expect(registration.directMediaBindings).toHaveLength(10);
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
) {
  return createUtilityDirectMediaComposition({
    bindings: bindingStore(),
    clock: providerClock(),
    createMaterializer: () => materializer(),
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
