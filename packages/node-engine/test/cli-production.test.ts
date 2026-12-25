import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createAssetBasedInput } from "@onepix/application";
import { pipelineRequestSchema, templateBundleRefSchema } from "@onepix/domain";
import { arkAgentPlanPendingModelDescriptor, createDashScopeBindings, createProfileFromTemplate } from "@onepix/provider-adapters";
import { resolve } from "node:path";
import { expect, it, vi } from "vitest";

import { canonicalCliStartRequest, createCliProductionPorts, type CliProductionOptions } from "../src/cli-production.js";
import { loadProviderSettingsCatalog } from "../src/internal/main/provider-settings-catalog.js";

const taskId = `task_${"1".repeat(26)}`;
const selection = { model_id: "video-test", profile_id: `provider_profile_${"2".repeat(26)}`, provider_id: "local-test" };
const credentialRef = `credential_${"3".repeat(26)}`;
const reference = { schema_version: 1 as const, task_id: taskId, id: `res_${"4".repeat(26)}`, digest: "5".repeat(64) };
const still = new Uint8Array([1, 2]);

function fixture(modelSelection = selection) {
  const selection = modelSelection;
  const release = vi.fn();
  const profile = { profile_id: selection.profile_id, provider_id: selection.provider_id, credential_kind: "bearer", credential_ref: credentialRef, enabled: true, endpoint: { origin: "https://private.invalid" } };
  const defaults = { video: selection };
  const lease = {
    defaults,
    snapshot_id: "snapshot-test",
    snapshot: { profiles: [profile], agent_defaults: {}, defaults },
    catalog: [{ profile_id: profile.profile_id, alias: "Local", model: {
      model_id: selection.model_id, provider_id: selection.provider_id, verified: true, version: "1", capabilities: ["video"],
      input_modalities: ["image"], output_modalities: ["video"], parameter_schema: {},
    } }],
    workflow_catalog: [],
    release,
    resolveVideo: vi.fn(),
    resolveTranscription: vi.fn(),
  };
  const ffmpeg = vi.fn(async () => ({ metadata: { target: "darwin-x64", ffmpegVersion: "8.0.1" } }));
  const configured = vi.fn(async () => true);
  async function withStream(_reference: unknown, consume: (source: unknown) => Promise<unknown>) {
    return consume({ mediaType: "image/png", size: still.length, chunks: (async function* () { yield still; })() });
  }
  const stream = vi.fn(withStream);
  const options = {
    isEpisodeBatch: async () => false,
    canRender: vi.fn(async () => false),
    credentials: { configured },
    host: {
      layout: { configRoot: resolve("unused-tests") },
      providerHost: {
        retainCurrent: () => lease,
        listImageToVideoCapabilities: vi.fn(async () => [{ selection, source: "direct" }]),
      },
      projectRepository: { get: vi.fn(async () => undefined) },
      taskWorkspaceStore: { load: vi.fn(async () => undefined) },
      taskSessions: { get: vi.fn(async () => undefined) },
      taskResourceStore: { withStream: stream },
      resolveFfmpegRuntime: ffmpeg,
    },
  } as unknown as CliProductionOptions;
  const api = createCliProductionPorts(options);
  const request = {
    input: { schema_version: 1 as const, pipeline_id: "image-to-video", pipeline_version: "1.0.0", input: {
      schema_version: 2, parameters: {}, images: [reference], prompt: "Subtle motion", selection, height: 720, width: 1280,
    } },
    task_id: taskId,
    workspace: { display_title: "Test task", output_policy: "global" as const },
  };
  return { api, configured, ffmpeg, lease, release, request, stream, options };
}

const page = { schema_version: 1 as const, limit: 20 };

it("records schema defaults before a new Standard admission and preserves the exact original on replay", () => {
  const draft = {
    schema_version: 1 as const, pipeline_id: "standard", pipeline_version: "1.0.0",
    input: {
      schema_version: 2, mode: "fixed", split_mode: "paragraph", title: "Local production", text: "One shot.",
      authoring: { schema_version: 1, narration: false, visual_kind: "graphic", shots: [
        { id: "local-graphic", visual_kind: "graphic", duration_frames: 60 },
      ] },
      text_selection: selection,
      template: { id: "onepix.1080x1920.image-default", version: "1.0.0", digest: "a".repeat(64) },
      template_params: null, video_fps: 30, bgm: { mode: "none", music: null, volume: 0 },
      execution: { runninghub_concurrency: 1 },
      visual: { mode: "none", min_prompt_words: 30, max_prompt_words: 60 }, speech: null,
    },
  };
  const normalized = canonicalCliStartRequest(draft);
  expect(normalized.input.production_phase).toMatchObject({ schema_version: 1, policy_version: "production-phase-v1" });
  expect(canonicalCliStartRequest(draft, normalized)).toEqual(normalized);
  expect(canonicalCliStartRequest(draft, draft)).toEqual(draft);
});

it("describes actual one-click input schemas and projects safe installed model choices", async () => {
  const { api, ffmpeg, release } = fixture();
  const pipelines = await api.catalog({ ...page, section: "pipelines" });
  expect(pipelines.value.items).toEqual(expect.arrayContaining([expect.objectContaining({
    pipeline_id: "image-to-video", pipeline_version: "1.0.0", input_schema: expect.objectContaining({
      required: expect.arrayContaining(["images", "selection", "prompt"]),
    }),
  })]));
  expect(pipelines.value.items).toEqual(expect.arrayContaining(
    ["creation.compose", "short-drama", "series-production"].map(pipeline_id => expect.objectContaining({
      pipeline_id, input_schema: expect.any(Object), requires_template_rendering: false,
    })),
  ));
  const models = await api.catalog({ ...page, section: "models" });
  expect(models.value).toMatchObject({ defaults: { execution: { video: selection } }, items: [expect.objectContaining({
    selection, capabilities: ["video"], credential_available: true,
  })] });
  expect(JSON.stringify(models)).not.toMatch(/credential_[a-z0-9]{26}|private\.invalid/u);
  expect(release).toHaveBeenCalledOnce();
  expect(ffmpeg).not.toHaveBeenCalled();
});

it("reports registered image reference roles and limits without guessing from model names", async () => {
  const image = { ...selection, provider_id: "dashscope", model_id: "qwen-image-2.1-pro" };
  const profile = createProfileFromTemplate({ alias: "Bailian", template_id: "dashscope-media", profile_id: image.profile_id });
  const model = profile.models.find(entry => entry.model_id === image.model_id)!;
  const binding = createDashScopeBindings({ ...profile, models: [model] })[0]!;
  const { api, lease } = fixture(image);
  Object.assign(lease.catalog[0]!, { model });
  const production = {
    capability: "image", model_id: image.model_id, model_version: model.version, adapter: model.adapter,
    schema_version: 1, mapping_version: "production-routes-1",
    routes: [{ id: "reference-image", subjects: ["scene"],
      inputs: [{ role: "reference_image", min: 0, max: 10, media_types: ["image/png"], max_bytes: 10485760, streaming: false }],
      max_total_bytes: 31457280, reference_derivation: true, lip_sync: "none", duration_seconds: [] }],
  };
  const roles = vi.fn(() => binding.protocol.input_roles);
  const descriptors = vi.fn(() => production);
  Object.assign(lease, { imageInputRoles: roles, productionCapabilities: descriptors });
  const read = async () => (await api.catalog({ ...page, section: "models" })).value.items[0];
  expect(await read()).toMatchObject({
    selection: image, capabilities: ["image"], image_input_roles: ["reference_image"],
    production_capabilities: [production], parameter_schema: model.parameter_schema,
  });
  expect(roles).toHaveBeenCalledWith(image);
  expect(descriptors).toHaveBeenCalledWith(image, "image");
  roles.mockImplementation(() => { throw new Error("Unavailable"); });
  descriptors.mockImplementation(() => { throw new Error("Unavailable"); });
  const unavailable = await read();
  expect(unavailable).not.toHaveProperty("image_input_roles");
  expect(unavailable).not.toHaveProperty("production_capabilities");
});

it("exposes a previously pending Agent Plan DeepSeek 1214 as text and vision in the CLI model catalog", async () => {
  const model = { ...selection, provider_id: "volcengine-agent-plan", model_id: "deepseek-v4.1-flash-1214" };
  const profile = createProfileFromTemplate({ alias: "Plan", template_id: model.provider_id, profile_id: model.profile_id });
  const settings = loadProviderSettingsCatalog({
    schema_version: 6, revision: 1, defaults: {}, agent_defaults: {},
    profiles: [{ ...profile, enabled: true, credential_ref: credentialRef, models: [arkAgentPlanPendingModelDescriptor(model.model_id)] }],
  });
  const { api, lease } = fixture(model);
  Object.assign(lease.catalog[0]!, { model: settings.profiles[0]!.models[0] });
  const result = await api.catalog({ ...page, section: "models" });
  expect(result.value.items).toMatchObject([{
    selection: model, verified: true, capabilities: ["text", "vision"], input_modalities: ["text", "image"],
  }]);
});

it("preflights an exact scoped video request with no provider or render effects", async () => {
  const { api, ffmpeg, lease, release, request, stream, options } = fixture();
  expect(await api.preflight(request)).toMatchObject({ status: "ready", value: { ready: true, issues: [] } });
  expect(stream).toHaveBeenCalledWith(reference, expect.any(Function), expect.any(AbortSignal));
  expect(ffmpeg).toHaveBeenCalledOnce();
  expect(lease.resolveVideo).toHaveBeenCalledWith(selection);
  expect(options.canRender).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledOnce();
});

it.each([
  ["aliyun-token-plan", "qwen-audio-3.0-asr-flash"],
  ["dashscope", "qwen-audio-3.1-asr-flash"],
])("catalogs and preflights task-owned %s transcription without invoking render or FFmpeg", async (provider_id, model_id) => {
  const transcription = { ...selection, provider_id, model_id };
  const { api, configured, ffmpeg, lease, request, stream, options } = fixture(transcription);
  const wav = await readFile(new URL("../../../tests/fixtures/media/spoken-input-139.wav", import.meta.url));
  const audio = { ...reference, digest: createHash("sha256").update(wav).digest("hex") };
  stream.mockImplementationOnce(async (_reference, consume) =>
    consume({ mediaType: "audio/wav", size: wav.length, chunks: (async function* () { yield wav; })() }));
  const { value: catalog } = await api.catalog({ ...page, section: "pipelines" });
  expect(catalog.items).toContainEqual(expect.objectContaining({
    pipeline_id: "audio-transcription", pipeline_version: "1.0.0", requires_template_rendering: false,
    input_schema: expect.objectContaining({ required: expect.arrayContaining(["audio", "language_hints", "selection"]) }),
  }));
  expect(await api.preflight({
    ...request, input: { schema_version: 1, pipeline_id: "audio-transcription", pipeline_version: "1.0.0", input: {
      schema_version: 1, audio, language_hints: ["zh"], selection: transcription,
    } },
  })).toMatchObject({ status: "ready", value: { ready: true, issues: [] } });
  expect(stream).toHaveBeenCalledWith(audio, expect.any(Function), expect.any(AbortSignal));
  expect(lease.resolveTranscription).toHaveBeenCalledWith(transcription);
  expect(configured).toHaveBeenCalledWith(credentialRef);
  expect(options.canRender).not.toHaveBeenCalled();
  expect(ffmpeg).not.toHaveBeenCalled();
});

it.each([
  ["qwen3-asr-flash", "audio/wav", 8 * 1024 ** 2, "ASSET_MEDIA_LIMIT"],
  ["qwen3-asr-flash", "audio/mp4", 50, "ASSET_MEDIA_TYPE"],
  ["qwen-audio-3.1-asr-flash", "audio/flac", 16 * 1024 ** 2 + 1, "ASSET_MEDIA_LIMIT"],
] as const)("preflights the %s local input boundary for %s", async (model_id, mediaType, size, code) => {
  const model = { ...selection, provider_id: "dashscope", model_id };
  const { api, request, stream } = fixture(model);
  stream.mockImplementationOnce(async (_reference, consume) =>
    consume({ mediaType, size, chunks: (async function* () { yield Uint8Array.of(1); })() }));
  const result = await api.preflight({
    ...request, input: { schema_version: 1, pipeline_id: "audio-transcription", pipeline_version: "1.0.0", input: {
      schema_version: 1, audio: reference, language_hints: [], selection: model,
    } },
  });
  expect(result.value.issues).toContainEqual(expect.objectContaining({ code }));
});

it("reports missing FFmpeg before Ark transcription requires local audio normalization", async () => {
  const transcription = { ...selection, provider_id: "volcengine-agent-plan", model_id: "doubao-seed-asr-2.0" };
  const { api, ffmpeg, request, stream } = fixture(transcription);
  const wav = await readFile(new URL("../../../tests/fixtures/media/spoken-input-139.wav", import.meta.url));
  const audio = { ...reference, digest: createHash("sha256").update(wav).digest("hex") };
  stream.mockImplementationOnce(async (_reference, consume) =>
    consume({ mediaType: "audio/wav", size: wav.length, chunks: (async function* () { yield wav; })() }));
  ffmpeg.mockRejectedValueOnce(new Error("FFmpeg unavailable"));

  expect(await api.preflight({
    ...request, input: { schema_version: 1, pipeline_id: "audio-transcription", pipeline_version: "1.0.0", input: {
      schema_version: 1, audio, language_hints: ["zh"], selection: transcription,
    } },
  })).toMatchObject({ status: "failed", value: { ready: false, issues: [
    expect.objectContaining({ code: "FFMPEG_UNAVAILABLE", path: ["host", "ffmpeg"] }),
  ] } });
});

it("preflights an explicit 1080p landscape video request", async () => {
  const { api, request, lease } = fixture();
  request.input.input.width = 1_920;
  request.input.input.height = 1_080;
  expect(await api.preflight(request)).toMatchObject({ status: "ready", value: { ready: true, issues: [] } });
  expect(lease.resolveVideo).toHaveBeenCalledWith(selection);
});

it("rejects mismatched landscape dimensions before reading the first frame", async () => {
  const { api, request, lease, stream } = fixture();
  request.input.input.width = 1_920;
  expect(await api.preflight(request)).toMatchObject({ status: "failed", value: { ready: false, issues: [
    expect.objectContaining({ code: "INVALID_PIPELINE_INPUT", path: ["input", "input", "height"] }),
  ] } });
  expect(stream).not.toHaveBeenCalled();
  expect(lease.resolveVideo).not.toHaveBeenCalled();
});

it("rejects a generic envelope with wrong concrete dimensions before reading assets or probing runtimes", async () => {
  const { api, ffmpeg, request, stream } = fixture();
  request.input.input.width = 100;
  expect(await api.preflight(request)).toMatchObject({ status: "failed", value: { ready: false, issues: [
    expect.objectContaining({ code: "INVALID_PIPELINE_INPUT", path: ["input", "input", "width"] }),
  ] } });
  expect(stream).not.toHaveBeenCalled();
  expect(ffmpeg).not.toHaveBeenCalled();
});

it("leaves a foreign reference unread and reports safe setup diagnostics", async () => {
  const { api, configured, ffmpeg, request, stream } = fixture();
  request.input.input.images = [{ ...reference, task_id: `task_${"9".repeat(26)}` }];
  configured.mockRejectedValueOnce(new Error("private credential file path"));
  ffmpeg.mockRejectedValueOnce(new Error("private ffmpeg executable path"));
  const result = await api.preflight(request);
  expect(result).toMatchObject({ status: "failed", value: { ready: false, issues: expect.arrayContaining([
    expect.objectContaining({ code: "ASSET_SCOPE_MISMATCH" }),
    expect.objectContaining({ code: "CREDENTIAL_UNAVAILABLE" }),
    expect.objectContaining({ code: "FFMPEG_UNAVAILABLE" }),
  ]) } });
  expect(JSON.stringify(result)).not.toContain("private");
  expect(stream).not.toHaveBeenCalled();
});

it.each([
  ["kling/kling-v4-omni-reference-video-generation",["middle_frame","reference_image","first_clip"]],
  ["MiniMax/MiniMax-H3",["reference_video","reference_audio"]],
  ["pixverse/pixverse-v7-t2v",[]],
  ["vidu/viduq4-preview_reference2video",["reference_image"]],
] as const)("preflights Bailian motion for %s without fetching signed URLs",async(model_id,media_roles)=>{
  const target={...selection,provider_id:"dashscope",model_id};
  const {api,options,request,stream}=fixture(target);
  Object.assign(options.host.providerHost,{listImageToVideoCapabilities:async()=>[{selection:target,source:"direct",media_roles}]});
  const input={...request.input.input,images:[],media:media_roles.map(kind=>({kind,url:"https://example.org/item?signature=temporary"}))};
  expect(await api.preflight({...request,input:{...request.input,input}})).toMatchObject({status:"ready",value:{issues:[]}});
  expect(stream).not.toHaveBeenCalled();
});

it("advertises URL-only Wan 3 sources and preflights them without reading the URL", async () => {
  const target = {...selection, provider_id:"dashscope",model_id:"wan3.0-video"};
  const {api, options, request, stream} = fixture(target);
  const media_roles = ["first_frame","reference_video","file","link"];
  Object.assign(options.host.providerHost, { listImageToVideoCapabilities: async () => [{ selection:target,source:"direct",media_roles }] });
  const {value} = await api.catalog({...page,section:"models"});
  expect(value.items[0]).toMatchObject({media_roles});
  const input = {...request.input.input, images:[],prompt:"",media:[{kind:"link",url:"https://example.org/news"}]};
  expect(await api.preflight({...request,input:{...request.input,input}})).toMatchObject({status:"ready",value:{issues:[]}});
  expect(stream).not.toHaveBeenCalled();
  const local = {...input, media:[{kind:"reference_audio",resource:reference}]};
  expect(await api.preflight({...request,input:{...request.input,input:local}})).toMatchObject({
    status:"failed",value:{issues:expect.arrayContaining([expect.objectContaining({code:"AUDIO_URL_REQUIRED"})])},
  });
});

it("preflights HappyWan ordered source types and URLs without fetching a remote reference", async () => {
  const happyWan = { ...selection, provider_id: "dashscope", model_id: "happywan" };
  const { api, request, stream } = fixture(happyWan);
  const input = { ...request.input.input, prompt: "", images: [],
    media: [{ kind:"reference_video", url:"https://media.example.test/base.mp4" }, { kind:"reference_image", resource: reference }],
    parameters: { reference_task_type:"edit", duration:-1, ratio:"adaptive", output_format:"mov" } };
  expect(await api.preflight({...request,input:{...request.input,input}})).toMatchObject({status:"ready",value:{issues:[]}});
  expect(stream).toHaveBeenCalledOnce();
  const localVideo = {...input, media:[{kind:"reference_video",resource:reference}]};
  expect(await api.preflight({...request,input:{...request.input,input:localVideo}})).toMatchObject({status:"failed",value:{issues:expect.arrayContaining([expect.objectContaining({code:"VIDEO_URL_REQUIRED"})])}});
  stream.mockImplementationOnce(async (_ref,consume) => consume({mediaType:"image/png",size:31*1024*1024,chunks:(async function* () { yield still; })()}));
  expect(await api.preflight({...request,input:{...request.input,input}})).toMatchObject({status:"failed",value:{issues:[expect.objectContaining({code:"ASSET_MEDIA_LIMIT"})]}});
  const invalid = {...input,media:[{kind:"reference_audio",resource:reference}]};
  expect(await api.preflight({...request,input:{...request.input,input:invalid}})).toMatchObject({status:"failed",value:{issues:[expect.objectContaining({code:"INVALID_PIPELINE_INPUT"})]}});
  const wrongMediaKind = {...invalid, parameters:{ reference_task_type:"reference" }};
  expect(await api.preflight({...request,input:{...request.input,input:wrongMediaKind}})).toMatchObject({status:"failed",value:{issues:[expect.objectContaining({code:"ASSET_MEDIA_TYPE"})]}});
});

it("preflights Wan first clips against hosting availability, MIME and the model file limit", async () => {
  const model = {...selection,provider_id:"dashscope",model_id:"wan2.7-videoedit"};
  const {api, options, stream, request} = fixture(model);
  const input = {...request.input.input, images:[], media:[{kind:"first_clip",resource:reference}]};
  const preflight = () => api.preflight({...request,input:{...request.input,input}});
  stream.mockImplementation(async (_ref, consume) => consume({mediaType:"video/mp4",size:20*1024*1024,chunks:(async function*(){yield still;})()}));
  expect(await preflight()).toMatchObject({status:"failed",value:{issues:[expect.objectContaining({code:"VIDEO_URL_REQUIRED"})]}});
  vi.mocked(options.host.providerHost.listImageToVideoCapabilities).mockResolvedValue([{selection:model,source:"direct",display_name:"Wan",local_video_upload:true}]);
  expect(await preflight()).toMatchObject({status:"ready"});
  stream.mockImplementation(async (_ref, consume) => consume({mediaType:"video/mp4",size:100*1024*1024+1,chunks:(async function*(){yield still;})()}));
  expect(await preflight()).toMatchObject({status:"failed",value:{issues:[expect.objectContaining({code:"ASSET_MEDIA_LIMIT"})]}});
});

it("applies the Qwen asset-video preflight ceiling and consent to externally staged CLI resources", async () => {
  const configRoot = await mkdtemp(resolve(await realpath(tmpdir()), "onepix-cli-qwen-vision-"));
  try {
    const model = {...selection,provider_id:"dashscope",model_id:"qwen3.8-max"};
    const { options, stream, request } = fixture(model);
    const api = createCliProductionPorts({...options, host:{...options.host,layout:{...options.host.layout,configRoot},bundleLoader:{load:async () => {throw Error("test_template");}}} as unknown as CliProductionOptions["host"]});
    const input = createAssetBasedInput({schema_version:2, assets:[{display_name:"clip.mov",kind:"video",resource:reference}],analysis_selection:model,text_selection:model,speech:{mode:"direct",selection:model}}, {defaultTemplate:templateBundleRefSchema.parse({id:"onepix.1080x1920.fixture",version:"1.0.0",digest:"a".repeat(64)})});
    const check = async (size:number, mediaType:string) => {
      stream.mockImplementation(async (_ref, consume) => consume({mediaType,size,chunks:(async function*(){yield still;})()}));
      const result = await api.preflight({...request,input:pipelineRequestSchema.parse({schema_version:1,pipeline_id:"asset-based",pipeline_version:"1.0.0",input})});
      return result.value.issues.filter(issue => issue.code.startsWith("ASSET_")).map(issue => issue.code);
    };
    expect(await check(17*1024*1024,"video/quicktime")).toEqual(["ASSET_MEDIA_LIMIT"]);
    await writeFile(resolve(configRoot,"settings.json"), JSON.stringify({filebin_enabled:true}));
    expect(await check(17*1024*1024,"video/quicktime")).toEqual(["ASSET_MEDIA_LIMIT"]);
    await writeFile(resolve(configRoot,"settings.json"), JSON.stringify({beacon_enabled:true}));
    expect(await check(128*1024*1024,"video/quicktime")).toEqual([]);
    expect(await check(128*1024*1024+1,"video/mp4")).toEqual(["ASSET_MEDIA_LIMIT"]);
    expect(await check(17*1024*1024,"video/webm")).toEqual(["ASSET_MEDIA_TYPE"]);
  } finally { await rm(configRoot,{recursive:true,force:true}); }
});

it("explains the host credential boundary without exposing provider details", async()=>{
 const {options,request}=fixture();
 const {credentials:_,...node}=options;
 const outcome=await createCliProductionPorts(node).preflight(request);
 expect(outcome).toMatchObject({status:"failed",value:{issues:[expect.objectContaining({
   code:"CREDENTIAL_UNAVAILABLE",detail:expect.stringContaining("desktop")
 })]}});
 expect(JSON.stringify(outcome)).not.toContain("private.invalid");
});
