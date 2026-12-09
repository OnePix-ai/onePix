import { describe, expect, it } from "vitest";
import { arkAgentPlanManualModelDescriptor } from "../src/ark-agent-plan/catalog.js";
import { ProviderHttpTransport } from "../src/node/http-transport.js";
import { ProviderEndpointPolicy } from "../src/http/endpoint-policy.js";
import { verifyDirectMediaModelBinding } from "../src/direct-media/model-binding.js";
import { ImmutableProviderRegistrySnapshot } from "../src/core/registry.js";
import type { ProviderAdapterContext } from "../src/index.js";
import { assertProfileMatchesTemplate, buildLlmChatRequest, createProfileFromTemplate, llmProtocolBindingForProfile, providerTemplateById, createArkAgentPlanRegistration, createArkAgentPlanBindings, createProviderConfigSnapshot, ProviderConcurrencyRegistry } from "../src/index.js";

const profile = () => createProfileFromTemplate({ alias: "Agent Plan", profile_id: "provider_profile_01j00000000000000000000000", template_id: "volcengine-agent-plan" });

describe("Ark Agent Plan catalog authority", () => {
  it("offers production Plan capabilities without an unused embedding integration", () => {
    const template = providerTemplateById("volcengine-agent-plan");
    expect(template.capabilities).toEqual(["text", "vision", "image", "video", "speech", "transcription"]);
    expect(template.profile_defaults.models.find(model=>model.model_id==="doubao-seed-tts-2.0")).toMatchObject({capabilities:["speech"],input_modalities:["text"],output_modalities:["audio"]});
    expect(template.profile_defaults.models.find(model=>model.model_id==="doubao-seed-asr-2.0")).toMatchObject({capabilities:["transcription"],input_modalities:["audio"],output_modalities:["text"]});
    expect(template.profile_defaults.models.some(model => model.model_id === "doubao-embedding-vision")).toBe(false);
    expect(template.model_catalog).toMatchObject({mode:"refreshable"});
    expect(template.profile_defaults.adapter).toEqual({ id: "volcengine-agent-plan", version: "1.0.0" });
    expect(template.profile_defaults.endpoint.origin).toBe("https://ark.cn-beijing.volces.com");
    expect(template.editable_fields.some(f => f.kind === "origin")).toBe(false);
    expect(profile().config.base_path).toBe("/api/plan/v3");
    expect(profile().credential_ref).toBeUndefined();
    expect(profile().models.filter(m => m.capabilities.includes("video")).map(m => m.model_id)).toEqual([
      "doubao-seedance-2.5", "doubao-seedance-2.5-flash", "doubao-seedance-2.0", "doubao-seedance-2.0-fast", "doubao-seedance-2.0-mini",
    ]);
    expect(profile().models.filter(m => m.capabilities.includes("image")).map(m => m.model_id)).toEqual([
      "doubao-seedream-5-0-pro", "doubao-seedream-5.0-flash", "doubao-seedream-5.0-pro", "doubao-seedream-5.5",
    ]);
  });

  it.each(["doubao-seed-2.1-pro", "glm-latest", "glm-5.4", "kimi-latest"])("pins %s calls to the plan path and separate credential purpose", (modelId) => {
    const p = { ...profile(), enabled: true, credential_ref: "credential_01j00000000000000000000000" };
    const req = buildLlmChatRequest(llmProtocolBindingForProfile(p), p, {
      correlation_id: "correlation_00000000000000000000000000", max_output_tokens: 512, prompt: "Write a short script", response_format: "text",
      selection: { profile_id: p.profile_id, provider_id: p.provider_id, model_id: modelId }, task_id: "20261027_000000_plan", temperature: 0.7,
    }, { now_ms: 0, deadline_at_ms: 5000 });
    expect("target" in req && String(req.target)).toBe("https://ark.cn-beijing.volces.com/api/plan/v3/chat/completions");
    expect(req.credential?.purpose.provider_id).toBe("volcengine-agent-plan");
    expect(req.redirectPolicy).toBe("reject");
    expect(JSON.parse(new TextDecoder().decode(req.body))).toMatchObject({ model: modelId });
    expect(() => assertProfileMatchesTemplate({ ...p, config: { ...p.config, base_path: "/api/v3" } })).toThrow();
    expect(() => assertProfileMatchesTemplate({ ...p, endpoint: { kind: "https", proxy: null, origin: "https://example.com" } })).toThrow();
  });

  it("retains the Standard video input and native audio capabilities of the exact Agent Plan binding", () => {
    const base = profile();
    const manual = arkAgentPlanManualModelDescriptor("manually-configured-video", "video");
    const p = {...base, enabled:true, credential_ref:"credential_01j00000000000000000000000", models:[...base.models, manual]};
    const snapshot = createProviderConfigSnapshot({schema_version:6,profiles:[p],defaults:{},agent_defaults:{},revision:1});
    const clock = { now: () => 0, setTimeout: () => 1, clearTimeout() {} };
    const unexpected = async (): Promise<never> => { throw Error("unexpected provider request"); };
    const http = new ProviderHttpTransport({clock,credentialResolver:{resolve:unexpected},endpointPolicy:new ProviderEndpointPolicy({lookup:unexpected})});
    const deps = {clock, concurrency:new ProviderConcurrencyRegistry(clock), http, snapshot_id:snapshot.snapshot_id};
    const bindings = createArkAgentPlanBindings(p);
    const registration = createArkAgentPlanRegistration(p,bindings,deps);
    const registry = new ImmutableProviderRegistrySnapshot({concurrency:deps.concurrency,http,snapshot,registrations:[registration],invocation_scopes_by_profile:{[p.profile_id]:["agent-interactive","direct"]}});
    const lease = registry.retain();
    const selection = (model_id:string) => ({profile_id:p.profile_id,provider_id:p.provider_id,model_id});
    const current = lease.directVideo!(selection("doubao-seedance-2.5"))!;
    for (const [id, maxVideos] of [["doubao-seedance-2.5", 10], ["doubao-seedance-2.5-flash", 5],
      ["doubao-seedance-2.0", 3], ["doubao-seedance-2.0-fast", 3], ["doubao-seedance-2.0-mini", 3]] as const) {
      expect(lease.directVideo!(selection(id))?.max_reference_videos).toBe(maxVideos);
      expect(registration.production_capabilities?.[id]?.routes.find(route => route.id === "reference-video"))
        .toMatchObject({ inputs: [{ role: "source_video", min: 1, max: maxVideos }] });
    }
    expect(current).toMatchObject({max_reference_images:30,max_reference_audio:10,frames_and_references:"separate",native_audio:true,default_generate_audio:true,
      min_duration_seconds:4,max_duration_seconds:30,last_frame_requires_first:true,audio_reference_requires_image:false});
    expect(current.output_sizes).toContainEqual({width:1920,height:1080});
    expect(Object.isFrozen(current.output_sizes[0])).toBe(true);
    expect(lease.directVideo!(selection("doubao-seedance-2.0"))).toMatchObject({max_reference_images:9,max_reference_audio:3,audio_reference_requires_image:true,max_duration_seconds:15});
    const flashSizes = lease.directVideo!(selection("doubao-seedance-2.5-flash"))!.output_sizes;
    expect(flashSizes).toHaveLength(4);
    expect(flashSizes).toEqual(expect.arrayContaining([
      { width: 1280, height: 720 }, { width: 720, height: 1280 },
      { width: 854, height: 480 }, { width: 480, height: 854 },
    ]));
    for (const modelId of ["doubao-seedance-2.5", "doubao-seedance-2.0", "doubao-seedance-2.0-fast", "doubao-seedance-2.0-mini", manual.model_id]) {
      expect(lease.directVideo!(selection(modelId))!.output_sizes).not.toContainEqual({ width: 854, height: 480 });
    }
    expect(lease.directVideo!(selection(manual.model_id))).toMatchObject({max_reference_images:0,max_reference_audio:0,native_audio:false,default_generate_audio:false,max_duration_seconds:12});
    expect(lease.videoInputRoles(selection(manual.model_id))).toEqual(["first_frame"]);
    expect(()=>verifyDirectMediaModelBinding({...bindings.find(binding=>binding.protocol.model_id===manual.model_id)!,directVideo:current})).toThrow();
    expect(()=>verifyDirectMediaModelBinding({...bindings.find(binding=>binding.protocol.capability==="image")!,directVideo:current})).toThrow();
    expect(()=>lease.directVideo!(selection("missing-model"))).toThrow();
    expect(()=>lease.directVideo!({...selection("doubao-seedance-2.5"),workflow_id:"test-flow"})).toThrow();
    expect(()=>createArkAgentPlanRegistration(p,bindings.map(binding=>binding.protocol.model_id==="doubao-seedance-2.5"?{...binding,directVideo:{...current,max_reference_images:31}}:binding),deps)).toThrow();
    lease.release();
    expect(()=>lease.directVideo!(selection("doubao-seedance-2.5"))).toThrow();
  });

  it("registers verified production routes for the models in the provider profile", () => {
    const p = { ...profile(), enabled: true, credential_ref: "credential_01j00000000000000000000000" };
    const snapshot = createProviderConfigSnapshot({ schema_version: 6, profiles: [p], defaults: {}, agent_defaults: {}, revision: 1 });
    const clock = { now: () => 0, setTimeout: () => 1, clearTimeout() {} };
    const http = { async request(): Promise<never> { throw Error("unexpected provider call"); } };
    const registration = createArkAgentPlanRegistration(p, createArkAgentPlanBindings(p), {
      clock, concurrency: new ProviderConcurrencyRegistry(clock), http, snapshot_id: snapshot.snapshot_id,
    });
    const production = registration.production_capabilities!;
    expect(Object.keys(production)).toEqual(p.models.filter(model =>
      model.capabilities.includes("image") || model.capabilities.includes("video")
    ).map(model => model.model_id));
    for (const model of p.models.filter(model => model.capabilities.includes("image"))) {
      expect(production[model.model_id]).toMatchObject({
        model_id: model.model_id, capability: "image",
        routes: [{ id: "image", inputs: [{ role: "reference_image", min: 0, max: 10 }], reference_derivation: true }],
      });
      expect(registration.image_configurations?.[model.model_id]?.dimensions).toMatchObject({
        min_pixels: 921_600, max_pixels: 4_624_220, max_aspect_ratio: 16,
      });
    }
    const video = production["doubao-seedance-2.5"]?.routes.find(route => route.id === "video");
    expect(video).toMatchObject({
      id: "video", inputs: [{ role: "first_frame", min: 1, max: 1 }], lip_sync: "none",
      output_sizes: [{ width: 1080, height: 1920 }],
      duration_parameter: "duration", request_parameters: { ratio: "adaptive", resolution: "1080p", generate_audio: false },
    });
    expect(video?.duration_seconds).toEqual(Array.from({ length: 27 }, (_, i) => i + 4));
    const flashRoutes = production["doubao-seedance-2.5-flash"]!.routes;
    expect(flashRoutes.every(route => route.request_parameters?.resolution === "720p")).toBe(true);
    expect(flashRoutes[0]?.duration_seconds).toEqual(Array.from({ length: 27 }, (_, i) => i + 4));
    const routes = production["doubao-seedance-2.0"]!.routes;
    expect(routes.some(route => route.request_parameters?.resolution === "4k")).toBe(false);
    const landscape = routes.find(route => route.output_sizes?.some(size => size.width === 1920 && size.height === 1080));
    expect(landscape?.request_parameters).toMatchObject({ resolution: "1080p", generate_audio: false });
    expect(landscape?.duration_seconds).toEqual(Array.from({ length: 12 }, (_, i) => i + 4));
    for (const modelId of ["doubao-seedance-2.0-fast", "doubao-seedance-2.0-mini"]) {
      const declared = production[modelId]!.routes;
      const portrait = declared.find(route => route.output_sizes?.some(size => size.width === 720 && size.height === 1280));
      expect(portrait?.request_parameters).toMatchObject({ resolution: "720p", generate_audio: false });
      expect(declared.some(route => route.request_parameters?.resolution === "1080p")).toBe(false);
    }
  });

  it("tests connection with a bounded dedicated text call without a models endpoint", async () => {
    const p = { ...profile(), enabled: true, credential_ref: "credential_01j00000000000000000000000" };
    const snapshot = createProviderConfigSnapshot({ schema_version: 6, profiles: [p], defaults: {}, agent_defaults: {}, revision: 1 });
    const clock = { now: () => 0, setTimeout: () => 1, clearTimeout() {} };
    const requests: unknown[] = [];
    const http = { async request(input: unknown) {
      requests.push(input);
      return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({ id: "chatcmpl-plan", object: "chat.completion", created: 1, model: p.models[0]!.model_id,
        choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "OK" } }], usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 } })) };
    } };
    const registration = createArkAgentPlanRegistration(p, createArkAgentPlanBindings(p), { clock, concurrency: new ProviderConcurrencyRegistry(clock), http, snapshot_id: snapshot.snapshot_id });
    expect(registration.connection.mode).toBe("remote-safe");
    if (registration.connection.mode !== "remote-safe") throw Error("Missing text probe");
    await expect(registration.connection.probe(new AbortController().signal)).resolves.toBeUndefined();
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ method: "POST" });
    expect(String((requests[0] as { target: URL }).target)).toBe("https://ark.cn-beijing.volces.com/api/plan/v3/chat/completions");
  });

  it("pins registration dependency slots against later caller mutation", () => {
    const p = { ...profile(), enabled: true, credential_ref: "credential_01j00000000000000000000000" };
    const snapshot = createProviderConfigSnapshot({ schema_version: 6, profiles: [p], defaults: {}, agent_defaults: {}, revision: 1 });
    const clock = { now: () => 0, setTimeout: () => 1, clearTimeout() {} };
    const concurrency = new ProviderConcurrencyRegistry(clock);
    const http = { async request(): Promise<never> { throw Error("unexpected request"); } };
    const dependencies = { clock, concurrency, http, snapshot_id: snapshot.snapshot_id,
      image: { media: http, materializer: { async materialize(): Promise<never> { throw Error("unexpected materialization"); } }, resources: { async resolve(): Promise<never> { throw Error("unexpected input"); } } },
    };
    const registration = createArkAgentPlanRegistration(p, createArkAgentPlanBindings(p), dependencies);
    Reflect.set(dependencies, "image", undefined);
    const context = { profile: p, snapshot_id: snapshot.snapshot_id, concurrency, http: http as unknown as ProviderAdapterContext["http"] };
    expect(() => registration.createImage!(p.models.find(m => m.capabilities.includes("image"))!, context)).not.toThrow();
  });
});
