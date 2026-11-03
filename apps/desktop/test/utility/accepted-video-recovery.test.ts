import { expect, it } from "vitest";
import { createDirectMediaProtocolBinding, createProfileFromTemplate, createProviderConfigSnapshot, createTokenPlanVideoBindings, createArkAgentPlanBindings, listTokenPlanReviewedModelDescriptors, DefaultDirectMediaTaskBindingStore, type DirectMediaTaskBindingDocument } from "@onepix/provider-adapters";
import type { ProviderHttpTransport } from "@onepix/provider-adapters/node";
import { artifactRefSchema } from "@onepix/domain";
import type { VideoGenerationRequest } from "@onepix/model-ports";
import { UtilityProviderHost } from "../../src/utility/provider/host.js";
import { createUtilityDirectMediaComposition } from "../../src/utility/provider/direct-media-composition.js";
import { UtilityDirectMediaRecoveryService } from "../../src/utility/provider/direct-media-recovery.js";

async function fixture(plan = false) {
  const created = createProfileFromTemplate({ template_id: plan ? "volcengine-agent-plan" : "aliyun-token-plan-personal", profile_id: `provider_profile_${"a".repeat(26)}`, alias: "Recovery" });
  const profile = { ...created,
    enabled: true, credential_ref: `credential_${"a".repeat(26)}`,
    models: plan ? created.models : listTokenPlanReviewedModelDescriptors().filter(model => model.model_id === "happyhorse-1.1-t2v") };
  const model = profile.models.find(model => model.model_id === (plan ? "doubao-seedance-2.5" : "happyhorse-1.1-t2v"))!;
  const protocol = (plan ? createArkAgentPlanBindings(profile).find(b => b.protocol.model_id === model.model_id)! : createTokenPlanVideoBindings(profile)[0]!).protocol;
  const selection = { provider_id: profile.provider_id, profile_id: profile.profile_id, model_id: model.model_id };
  const snapshot = createProviderConfigSnapshot({ schema_version: 6, revision: 1, agent_defaults: {}, defaults: {}, profiles: [profile] });
  let stored: unknown;
  const bindings = new DefaultDirectMediaTaskBindingStore({ load: async () => stored, update: async transform => { stored = transform(stored); } }, { isDurable: async () => true });
  const binding = await bindings.bind({ snapshot, profile, model, credential_ref: profile.credential_ref,
    task_id: "task_original_video", external_task_ref: "original-job", protocol });
  const request: VideoGenerationRequest = { task_id: "task_original_video", correlation_id: `correlation_${"a".repeat(26)}`, selection,
    prompt: "Original rabbit", width: 1280, height: 720, inputs: [], parameters: {} };
  const methods: string[] = [];
  let pending = false;
  let onSleep = () => {};
  let onMaterialize = () => {};
  const http = { async request(input: {method:string}) {
    methods.push(input.method);
    if (input.method !== "GET") throw Error("Unexpected paid or cancellation POST");
    return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify(plan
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
    createHttpTransport: () => http as unknown as ProviderHttpTransport, ids: { preparedProviderRegistryId: () => `provider_prepared_${"a".repeat(26)}` } });
  return { host, profile, snapshot, request, binding, methods, bindings,
    ambiguous: () => bindings.bind({ snapshot, profile, model: profile.models[0]!, credential_ref: profile.credential_ref,
      task_id: request.task_id, external_task_ref: "another-job", protocol: createTokenPlanVideoBindings(profile)[0]!.protocol }),
    pending: (callback: () => void) => { pending = true; onSleep = callback; },
    duringMaterialize: (callback: () => void) => {onMaterialize=callback;},
    clear: () => { stored = { schema_version: 2, bindings: [] } satisfies DirectMediaTaskBindingDocument; } };
}

it.each([false, true])("recovers one accepted video through its original binding with GET only (Plan=%s)", async plan => {
  const f = await fixture(plan);
  try {
    const recovery = await f.host.prepareAcceptedVideoRecovery({ snapshot: f.snapshot, request: f.request, scope: "direct" }, new AbortController().signal);
    const result = await recovery.execute(new AbortController().signal);
    expect(result).toMatchObject({ task_id: "task_original_video", width: 1280, height: 720 });
    expect(f.methods).toEqual(["GET"]);
    expect(await f.bindings.findRecoverableByTaskSnapshot({ snapshot: f.snapshot, task_id: f.request.task_id })).toEqual([]);
  } finally { f.host.dispose(); }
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
  protocol:mode==="foreign-protocol"?createDirectMediaProtocolBinding({...protocol,operation:"ark-video"}):f.binding.protocol,...(mode==="operation-mismatch"?{operation:"dashscope-video" as const}:{})});
 try{
  await expect(f.host.prepareAcceptedVideoRecovery({snapshot:f.snapshot,request:f.request,scope:"direct"},new AbortController().signal)).rejects.toBeDefined();expect(f.methods).toEqual([]);
 }finally{f.host.dispose();}
});

it.each([false, true])("stops local recovery cancellation without issuing a remote cancellation request (Plan=%s)", async plan => {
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

it.each(["missing", "foreign-task", "foreign-model"] as const)("never falls back to a new submission for %s binding", async mode => {
  const f = await fixture();
  if (mode === "missing") f.clear();
  const request = mode === "foreign-task" ? { ...f.request, task_id: "task_foreign" } : mode === "foreign-model" ? { ...f.request, selection: { ...f.request.selection, model_id: "foreign" } } : f.request;
  try {
    await expect(f.host.prepareAcceptedVideoRecovery({ snapshot: f.snapshot, request, scope: "direct" }, new AbortController().signal)).rejects.toBeDefined();
    expect(f.methods).toEqual([]);
  } finally { f.host.dispose(); }
});
