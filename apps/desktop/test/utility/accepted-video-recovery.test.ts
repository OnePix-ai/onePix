import { expect, it } from "vitest";
import { createHash } from "node:crypto";
import { canonicalProviderJson } from "@onepix/provider-adapters";
import { createDirectMediaProtocolBinding, createProfileFromTemplate, createProviderConfigSnapshot, createTokenPlanVideoBindings, createArkAgentPlanBindings, listTokenPlanReviewedModelDescriptors, DefaultDirectMediaTaskBindingStore, type DirectMediaTaskBindingDocument } from "@onepix/provider-adapters";
import type { ProviderHttpTransport } from "@onepix/provider-adapters/node";
import { artifactRefSchema } from "@onepix/domain";
import type { VideoGenerationRequest } from "@onepix/model-ports";
import { UtilityProviderHost } from "../../src/utility/provider/host.js";
import { createUtilityDirectMediaComposition } from "../../src/utility/provider/direct-media-composition.js";
import { UtilityDirectMediaRecoveryService,createUtilityDirectMediaSnapshotRetention } from "../../src/utility/provider/direct-media-recovery.js";

async function fixture(provider: boolean | "wavespeed" | "ark-2.0" = false) {
  const waveSpeed = provider === "wavespeed", plan = provider === true || provider === "ark-2.0";
  const created = createProfileFromTemplate({ template_id: waveSpeed ? "wavespeed" : plan ? "volcengine-agent-plan" : "aliyun-token-plan-personal", profile_id: `provider_profile_${"a".repeat(26)}`, alias: "Recovery" });
  const profile = { ...created,
    enabled: true, credential_ref: `credential_${"a".repeat(26)}`,
    models: waveSpeed || plan ? created.models : listTokenPlanReviewedModelDescriptors().filter(model => model.model_id === "happyhorse-1.1-t2v") };
  const modelId = waveSpeed ? "wavespeed-ai/longcat-avatar-1.5/multi"
    : provider === "ark-2.0" ? "doubao-seedance-2.0"
    : plan ? "doubao-seedance-2.5" : "happyhorse-1.1-t2v";
  const model = profile.models.find(model => model.model_id === modelId)!;
  const protocol = waveSpeed ? createDirectMediaProtocolBinding({
    adapter: profile.adapter, capability: "video", input_roles: ["first_frame", "driving_audio_left", "driving_audio_right"],
    model_id: model.model_id, model_version: "2026-11-05", operation: "wavespeed-avatar", output_policy: "wavespeed-managed",
    protocol: "wavespeed-avatar-v3-async", provider_id: "wavespeed", submission: "async-task", supports_cancel: false, version: "1.0.0",
  }) : (plan ? createArkAgentPlanBindings(profile).find(b => b.protocol.model_id === model.model_id)! : createTokenPlanVideoBindings(profile)[0]!).protocol;
  const selection = { provider_id: profile.provider_id, profile_id: profile.profile_id, model_id: model.model_id };
  const snapshot = createProviderConfigSnapshot({ schema_version: 6, revision: 1, agent_defaults: {}, defaults: {}, profiles: [profile] });
  let stored: unknown;
  const bindings = new DefaultDirectMediaTaskBindingStore({ load: async () => stored, update: async transform => { stored = transform(stored); } }, { isDurable: async () => true });
  const request: VideoGenerationRequest = { task_id: "task_original_video", correlation_id: `correlation_${"a".repeat(26)}`, selection,
    prompt: "Original rabbit", width: 1280, height: 720,
    inputs: waveSpeed ? (["first_frame", "driving_audio_left", "driving_audio_right"] as const).map((kind, index) => ({
      kind, resource: artifactRefSchema.parse({ schema_version: 1, id: `art_${String.fromCharCode(97 + index).repeat(26)}`,
        digest: String(index + 1).repeat(64), kind: index === 0 ? "image" : "audio", task_id: "task_original_video" }),
    })) : [], parameters: waveSpeed ? { duration_seconds: 5, resolution: "720p" } : {} };
  const ownerFor=(request:VideoGenerationRequest)=>({task_id:request.task_id,call_id:`provider_${createHash("sha256").update(canonicalProviderJson({task_id:request.task_id,capability:"video",correlation_id:request.correlation_id})).digest("hex").slice(0,48)}`,request_digest:createHash("sha256").update(canonicalProviderJson(request)).digest("hex"),provider_snapshot_digest:createHash("sha256").update(canonicalProviderJson(snapshot)).digest("hex")});
  const binding = await bindings.withOutputHandoff(ownerFor(request),()=>bindings.bind({ snapshot, profile, model, credential_ref: profile.credential_ref,
    task_id: "task_original_video", external_task_ref: "original-job", protocol,
    request_digest: createHash("sha256").update(canonicalProviderJson(request)).digest("hex") }));
  const methods: string[] = [];
  const paths: string[] = [];
  let pending = false;
  let onSleep = () => {};
  let onMaterialize = () => {};
  const http = { async request(input: {method:string;path?:string}) {
    methods.push(input.method);
    if (input.path !== undefined) paths.push(input.path);
    if (input.method !== "GET") throw Error("Unexpected paid or cancellation POST");
    return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify(waveSpeed
      ? { code: 200, message: "success", data: { id: "original-job", model: model.model_id, status: pending ? "processing" : "completed", ...(pending ? {} : { outputs: ["https://static.wavespeed.ai/original.mp4"] }) } }
      : plan
      ? { id: "original-job", model: model.model_id, status: pending ? "queued" : "succeeded", ...(pending ? {} : { content: { video_url: "https://result-01.tos-cn-beijing.volces.com/original.mp4" } }) }
      : { output: { task_id: "original-job", task_status: pending ? "PENDING" : "SUCCEEDED", ...(pending ? {} : { video_url: "https://dashscope-a717.oss-accelerate.aliyuncs.com/original.mp4" }) } })) };
  } };
  const clock = { now: Date.now, setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms), clearTimeout: (timer: unknown) => clearTimeout(timer as NodeJS.Timeout) };
  const directMedia = createUtilityDirectMediaComposition({ bindings, clock, media: http, resources: { resolve: async () => { throw Error("Recovery cannot resolve new inputs"); } },
    poll_interval_ms: 1, sleeper: { sleep: async () => { onSleep(); } }, recovery: new UtilityDirectMediaRecoveryService({ bindings }),
    observations: { observeFailure: async ({ recovery }) => ({ kind: "safe-failure", digest: "f".repeat(64), task_id: recovery.identity.task_id }) },
    createMaterializer: () => ({ materialize: async input => {onMaterialize();return ({ kind: "video", task_id: input.task_id,
      artifact: artifactRefSchema.parse({ schema_version: 1, id: `art_${"a".repeat(26)}`, digest: "b".repeat(64), kind: "video", task_id: input.task_id }),
      width: 1280, height: 720, duration_seconds: 5, mime_type: "video/mp4" });} }) });
  const host = new UtilityProviderHost({ clock, credentialResolver: { resolve: async () => { throw Error("No network credential"); } }, directMedia,
    directSpeech: {
      finalizer: { async finalize() { throw Error("Video recovery must not finalize speech"); } },
      http: { async request() { throw Error("Video recovery must not call speech"); } },
    },
    createHttpTransport: () => http as unknown as ProviderHttpTransport, ids: { preparedProviderRegistryId: () => `provider_prepared_${"a".repeat(26)}` } });
  return { host, profile, snapshot, request, binding, methods, paths, bindings,
    ambiguous: (other=request) => bindings.withOutputHandoff(ownerFor(other),()=>bindings.bind({ snapshot, profile, model, credential_ref: profile.credential_ref,
      task_id: other.task_id, external_task_ref: "another-job", protocol,request_digest:ownerFor(other).request_digest })),
    pending: (callback: () => void) => { pending = true; onSleep = callback; },
    duringMaterialize: (callback: () => void) => {onMaterialize=callback;},
    clear: () => { stored = { schema_version: 2, bindings: [] } satisfies DirectMediaTaskBindingDocument; } };
}

it("recovers an accounting-owned WaveSpeed job using only its original result GET", async () => {
  const f = await fixture("wavespeed");
  try {
    const original = await f.host.prepareAcceptedVideoRecovery({ snapshot: f.snapshot, request: f.request, scope: "agent-interactive" }, new AbortController().signal);
    const output = await original.execute(new AbortController().signal);
    expect(output).toMatchObject({ task_id: "task_original_video", width: 1280, height: 720 });
    expect(f.methods).toEqual(["GET"]);
    expect(f.paths).toEqual(["/api/v3/predictions/original-job/result"]);
    f.duringMaterialize(() => { throw Error("WaveSpeed original output already retained"); });
    const replay = await f.host.prepareAcceptedVideoRecovery({ snapshot: f.snapshot, request: f.request, scope: "agent-interactive" }, new AbortController().signal);
    expect(await replay.execute(new AbortController().signal)).toEqual(output);
    expect(f.methods).toEqual(["GET"]);
    await f.host.acknowledgeDirectMediaResult({ snapshot: f.snapshot, request: f.request, output });
    expect(await f.bindings.findRecoverableByTaskSnapshot({ snapshot: f.snapshot, task_id: f.request.task_id })).toEqual([]);
  } finally { f.host.dispose(); }
});

it.each(["foreign-request", "foreign-protocol", "detached"] as const)("rejects %s WaveSpeed recovery without creating another job", async mode => {
  const f = await fixture("wavespeed");
  let request = f.request;
  if (mode === "foreign-request") request = { ...request, prompt: "Unapproved replacement" };
  if (mode === "foreign-protocol") {
    f.clear();
    const { digest: _digest, ...protocol } = f.binding.protocol;
    await f.bindings.bind({
      snapshot: f.snapshot, profile: f.profile, model: f.profile.models[0]!, credential_ref: f.profile.credential_ref,
      task_id: request.task_id, external_task_ref: "original-job",
      request_digest: createHash("sha256").update(canonicalProviderJson(request)).digest("hex"),
      protocol: createDirectMediaProtocolBinding({ ...protocol, protocol: "unreviewed-wavespeed-v3" }),
    });
  }
  if (mode === "detached") await f.bindings.transition({ identity: f.binding.identity, expected_state: "submitted", next_state: "detached" });
  try {
    await expect(f.host.prepareAcceptedVideoRecovery({ snapshot: f.snapshot, request, scope: "direct" }, new AbortController().signal))
      .rejects.toMatchObject({ code: "CONFIG_INVALID" });
    expect(f.methods).toEqual([]);
  } finally { f.host.dispose(); }
});

it.each([false, true, "ark-2.0"] as const)("recovers one accepted video through its original binding with GET only (provider=%s)", async plan => {
  const f = await fixture(plan);
  try {
    const recovery = await f.host.prepareAcceptedVideoRecovery({ snapshot: f.snapshot, request: f.request, scope: "direct" }, new AbortController().signal);
    const result = await recovery.execute(new AbortController().signal);
    expect(result).toMatchObject({ task_id: "task_original_video", width: 1280, height: 720 });
    expect(f.methods).toEqual(["GET"]);
    expect(await f.bindings.findRecoverableByTaskSnapshot({ snapshot: f.snapshot, task_id: f.request.task_id })).toMatchObject([{state:"completed"}]);
    // A restarted original caller uses the persisted output without GET or materialization.
    f.duringMaterialize(()=>{throw Error("Duplicate materialization");});
    const replay=await f.host.prepareAcceptedVideoRecovery({snapshot:f.snapshot,request:f.request,scope:"direct"},new AbortController().signal);
    expect(await replay.execute(new AbortController().signal)).toEqual(result);
    expect(f.methods).toEqual(["GET"]);
    await f.host.acknowledgeDirectMediaResult({snapshot:f.snapshot,request:f.request,output:result});
    expect(await f.bindings.findRecoverableByTaskSnapshot({snapshot:f.snapshot,task_id:f.request.task_id})).toEqual([]);
  } finally { f.host.dispose(); }
});

it.each(["submitted","polling","completed"]as const)("retains the original snapshot for an owned %s job without electing it into a generic lease",async state=>{
 const f=await fixture();
 try{
  if(state==="polling")await f.bindings.transition({identity:f.binding.identity,expected_state:"submitted",next_state:"polling"});
  if(state==="completed"){const original=await f.host.prepareAcceptedVideoRecovery({snapshot:f.snapshot,request:f.request,scope:"direct"},new AbortController().signal);await original.execute(new AbortController().signal);}
  const service=new UtilityDirectMediaRecoveryService({bindings:f.bindings});
  expect(await service.discoverForTaskSnapshot({snapshot:f.snapshot,task_id:f.request.task_id})).toBeUndefined();
  const hasRecoverableTask=createUtilityDirectMediaSnapshotRetention(f.bindings);
  expect(await hasRecoverableTask(f.request.task_id,f.snapshot)).toBe(true);
  const outer=await f.host.restore(f.snapshot,f.request.task_id,"direct");outer.release();
 }finally{f.host.dispose();}
});

it("acknowledges one exact completed request while another job exists for the same task",async()=>{
 const f=await fixture();
 try{
  const prepared=await f.host.prepareAcceptedVideoRecovery({snapshot:f.snapshot,request:f.request,scope:"direct"},new AbortController().signal);
  const output=await prepared.execute(new AbortController().signal);
  await f.ambiguous({...f.request,correlation_id:`correlation_${"b".repeat(26)}`});
  await f.host.acknowledgeDirectMediaResult({snapshot:f.snapshot,request:f.request,output});
  expect(await f.bindings.findRecoverableByTaskSnapshot({snapshot:f.snapshot,task_id:f.request.task_id})).toMatchObject([{identity:{external_task_ref:"another-job"},state:"submitted"}]);
 }finally{f.host.dispose();}
});

it("recovers the exact unknown request while an older succeeded request awaits cleanup",async()=>{
 const f=await fixture();
 try{
  const original=await f.host.prepareAcceptedVideoRecovery({snapshot:f.snapshot,request:f.request,scope:"direct"},new AbortController().signal);
  await original.execute(new AbortController().signal);
  const request={...f.request,correlation_id:`correlation_${"b".repeat(26)}`,prompt:"Next original call"};
  await f.ambiguous(request);
  // The resumed kernel restores this outer task lease before accounting runs.
  const outer=await f.host.restore(f.snapshot,f.request.task_id,"direct");outer.release();
  const recovery=await f.host.prepareAcceptedVideoRecovery({snapshot:f.snapshot,request,scope:"direct"},new AbortController().signal);
  recovery.close();expect(f.methods).toEqual(["GET"]);
 }finally{f.host.dispose();}
});

it("keeps a stale accounting-owned completion out of a later generic task lease",async()=>{
 const f=await fixture();
 try{
  const original=await f.host.prepareAcceptedVideoRecovery({snapshot:f.snapshot,request:f.request,scope:"direct"},new AbortController().signal);
  await original.execute(new AbortController().signal);
  const outer=await f.host.restore(f.snapshot,f.request.task_id,"direct");
  try{await expect(outer.resolveVideo(f.request.selection).generate({...f.request,correlation_id:`correlation_${"b".repeat(26)}`,prompt:"Later authorized call"},new AbortController().signal)).rejects.toMatchObject({failure:{code:"SUBMISSION_UNKNOWN"}});}finally{outer.release();}
  expect(f.methods).toEqual(["GET","POST"]);
 }finally{f.host.dispose();}
});

it("preserves a historical binding without request identity and refuses to guess its correlation",async()=>{
 const f=await fixture();f.clear();
 await f.bindings.bind({snapshot:f.snapshot,profile:f.profile,model:f.profile.models[0]!,credential_ref:f.profile.credential_ref,task_id:f.request.task_id,external_task_ref:"original-job",protocol:f.binding.protocol});
 try{
  await expect(f.host.prepareAcceptedVideoRecovery({snapshot:f.snapshot,request:f.request,scope:"direct"},new AbortController().signal)).rejects.toBeDefined();
  expect(f.methods).toEqual([]);
  expect(await f.bindings.findRecoverableByTaskSnapshot({snapshot:f.snapshot,task_id:f.request.task_id})).toHaveLength(1);
 }finally{f.host.dispose();}
});

it.each(["missing-after-prepare", "detached-after-prepare", "aborted-before-execute"] as const)("fails closed without submit when %s", async mode => {
  const f = await fixture(), controller = new AbortController();
  try {
    const recovery = await f.host.prepareAcceptedVideoRecovery({ snapshot: f.snapshot, request: f.request, scope: "direct" }, controller.signal);
    if (mode === "missing-after-prepare") f.clear();
    if (mode === "detached-after-prepare") await f.bindings.transition({identity:f.binding.identity,expected_state:"submitted",next_state:"detached"});
    if (mode === "aborted-before-execute") controller.abort();
    await expect(recovery.execute(controller.signal)).rejects.toBeDefined();
    expect(f.methods).toEqual([]);
    if (mode === "aborted-before-execute") expect(await f.bindings.findRecoverableByTaskSnapshot({snapshot:f.snapshot,task_id:f.request.task_id})).toHaveLength(1);
  } finally { f.host.dispose(); }
});

it.each(["snapshot", "profile", "ambiguous", "detached"] as const)("rejects %s recovery authority before any GET", async mode => {
  const f=await fixture();
  let snapshot=f.snapshot,request=f.request;
  if(mode==="snapshot"){const {snapshot_id:_id,...body}=f.snapshot;snapshot=createProviderConfigSnapshot({...body,revision:body.revision+1});}
  if(mode==="profile")request={...request,selection:{...request.selection,profile_id:`provider_profile_${"b".repeat(26)}`}};
  if(mode==="ambiguous")await f.ambiguous();
  if(mode==="detached")await f.bindings.transition({identity:f.binding.identity,expected_state:"submitted",next_state:"detached"});
  try{
    await expect(f.host.prepareAcceptedVideoRecovery({snapshot,request,scope:"direct"},new AbortController().signal)).rejects.toBeDefined();
    expect(f.methods).toEqual([]);
  }finally{f.host.dispose();}
});

it.each(["foreign-protocol", "operation-mismatch"] as const)("rejects a verified binding with %s before any GET",async mode=>{
 const f=await fixture();f.clear();
 const {digest:_digest,...protocol}=f.binding.protocol;
 await f.bindings.bind({snapshot:f.snapshot,profile:f.profile,model:f.profile.models[0]!,credential_ref:f.profile.credential_ref,task_id:f.request.task_id,external_task_ref:"original-job",
  request_digest:createHash("sha256").update(canonicalProviderJson(f.request)).digest("hex"),
  protocol:mode==="foreign-protocol"?createDirectMediaProtocolBinding({...protocol,operation:"ark-video"}):f.binding.protocol,...(mode==="operation-mismatch"?{operation:"dashscope-video" as const}:{})});
 try{
  await expect(f.host.prepareAcceptedVideoRecovery({snapshot:f.snapshot,request:f.request,scope:"direct"},new AbortController().signal)).rejects.toBeDefined();expect(f.methods).toEqual([]);
 }finally{f.host.dispose();}
});

it.each([false, true, "wavespeed"] as const)("stops local recovery cancellation without issuing a remote cancellation request (provider=%s)", async plan => {
  const f = await fixture(plan), controller = new AbortController();
  f.pending(() => controller.abort());
  try {
    const recovery = await f.host.prepareAcceptedVideoRecovery({ snapshot: f.snapshot, request: f.request, scope: "direct" }, controller.signal);
    await expect(recovery.execute(controller.signal)).rejects.toBeDefined();
    expect(f.methods).toEqual(["GET"]);
    expect(await f.bindings.findRecoverableByTaskSnapshot({ snapshot: f.snapshot, task_id: f.request.task_id })).toHaveLength(1);
  } finally { f.host.dispose(); }
});

it("retains the original recoverable binding when a local stop interrupts materialization",async()=>{
 const f=await fixture(),controller=new AbortController();
 f.duringMaterialize(()=>{controller.abort();throw Error("Local materialization stopped");});
 try{
  const recovery=await f.host.prepareAcceptedVideoRecovery({snapshot:f.snapshot,request:f.request,scope:"direct"},controller.signal);
  await expect(recovery.execute(controller.signal)).rejects.toBeDefined();expect(f.methods).toEqual(["GET"]);
  expect(await f.bindings.findRecoverableByTaskSnapshot({snapshot:f.snapshot,task_id:f.request.task_id})).toHaveLength(1);
 }finally{f.host.dispose();}
});

it.each(["missing", "foreign-task", "foreign-model", "foreign-prompt", "foreign-correlation"] as const)("never falls back to a new submission for %s binding", async mode => {
  const f = await fixture();
  if (mode === "missing") f.clear();
  const request = mode === "foreign-task" ? { ...f.request, task_id: "task_foreign" } : mode === "foreign-model" ? { ...f.request, selection: { ...f.request.selection, model_id: "foreign" } } : mode === "foreign-prompt" ? {...f.request,prompt:"Different paid request"} : mode === "foreign-correlation" ? {...f.request,correlation_id:`correlation_${"b".repeat(26)}`} : f.request;
  try {
    await expect(f.host.prepareAcceptedVideoRecovery({ snapshot: f.snapshot, request, scope: "direct" }, new AbortController().signal)).rejects.toBeDefined();
    expect(f.methods).toEqual([]);
  } finally { f.host.dispose(); }
});

it.each(([false, true, "wavespeed"] as const).flatMap(provider =>
  [false, true].map(downloadFailed => ({provider, downloadFailed})),
))("downloads one original output via the host without running the pipeline (provider=$provider, failed=$downloadFailed)", async ({provider, downloadFailed}) => {
  const f = await fixture(provider);
  try {
    const signal = new AbortController().signal;
    await expect(f.host.downloadAcceptedMedia(f.snapshot, f.binding, signal)).rejects.toMatchObject({code:"CONFIG_INVALID"});
    expect(f.methods).toEqual([]);
    const polling = await f.bindings.transition({identity: f.binding.identity, expected_state:"submitted", next_state:"polling"});
    // A timed-out local waiter can leave a successful remote job in polling
    // before any transfer was attempted. Use only the current receipt.
    if (downloadFailed) {
      await f.bindings.markDownloadFailed(polling);
      await expect(f.host.downloadAcceptedMedia(f.snapshot, polling, signal)).rejects.toMatchObject({code:"CONFIG_INVALID"});
      expect(f.methods).toEqual([]);
    }
    const current = await f.bindings.require(polling.identity);
    expect(current.download_failed).toBe(downloadFailed ? true : undefined);
    const output = await f.host.downloadAcceptedMedia(f.snapshot, current, signal);
    expect(output.artifact).toMatchObject({kind:"video", task_id:f.request.task_id});
    expect(f.methods).toEqual(["GET"]);
    f.clear();
    await expect(f.host.downloadAcceptedMedia(f.snapshot, current, signal)).rejects.toMatchObject({code:"CONFIG_INVALID"});
    expect(f.methods).toEqual(["GET"]);
  } finally { f.host.dispose(); }
});
