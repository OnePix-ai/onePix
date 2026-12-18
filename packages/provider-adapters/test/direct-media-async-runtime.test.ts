import { describe, expect, it } from "vitest";
import {createHash} from "node:crypto";
import {canonicalProviderJson} from "@onepix/provider-adapters";

import type {
  ModelDescriptor,
  ProviderConfigSnapshot,
  ProviderFailureCode,
  ProviderFailurePhase,
  SafeProviderProfileV4,
} from "@onepix/model-ports";
import { ProviderOperationError } from "@onepix/model-ports";
import {
  createDirectMediaParameterValidator,
  createDirectMediaProtocolBinding,
  createDirectMediaTaskRecovery,
  createProviderConfigSnapshot,
  DefaultDirectMediaTaskBindingStore,
  FairProviderSemaphore,
  directMediaMaterializedResultSchema,
  directMediaTaskIdentityKey,
  executeAsyncDirectMedia,
  transitionDirectMediaTaskRecovery,
  type AsyncDirectMediaProtocol,
  type DirectMediaTaskBindInput,
  type DirectMediaTaskBindingStore,
  type DirectMediaTaskCompletion,
  type DirectMediaTaskIdentity,
  type DirectMediaTaskRecovery,
  type DirectMediaTaskTransition,
  type DirectMediaMaterializedResult,
} from "@onepix/provider-adapters";

const ADAPTER = { id: "dashscope-media", version: "1.0.0" } as const;
const CREDENTIAL_REF = "credential_01j00000000000000000000000" as const;
const PROFILE_ID = "provider_profile_01j00000000000000000000000" as const;
const TASK_ID = "task_direct_media_a" as const;
const FAILURE_CONTEXT = {
  adapter: ADAPTER,
  correlation_id: "correlation_0123456789abcdefghijklmnop",
  model_id: "wan2.7-image",
  provider_id: "dashscope",
} as const;

function model(overrides: Partial<ModelDescriptor> = {}): ModelDescriptor {
  const parameters = createDirectMediaParameterValidator({
    quality: { kind: "enum", values: ["standard", "high"] },
  });
  return {
    adapter: ADAPTER,
    capabilities: ["image"],
    input_modalities: ["text", "image"],
    model_id: "wan2.7-image",
    output_modalities: ["image"],
    parameter_schema: parameters.parameter_schema,
    provider_id: "dashscope",
    verified: true,
    version: "2026-01-01",
    ...overrides,
  };
}

function profile(
  selectedModel: ModelDescriptor = model(),
  overrides: Partial<SafeProviderProfileV4> = {},
): SafeProviderProfileV4 {
  return {
    adapter: ADAPTER,
    alias: "dashscope",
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
    limits: {
      concurrency: 2,
      connect_timeout_ms: 5_000,
      first_byte_timeout_ms: 30_000,
      idle_timeout_ms: 30_000,
      max_attempts: 3,
      retry_base_delay_ms: 250,
      retry_max_delay_ms: 2_000,
      total_timeout_ms: 120_000,
    },
    models: [selectedModel],
    profile_id: PROFILE_ID,
    provider_id: "dashscope",
    result_origins: ["https://dashscope-result.oss-cn-hangzhou.aliyuncs.com"],
    template_id: "dashscope-media",
    template_version: 1,
    ...overrides,
  };
}

function snapshot(selectedProfile: SafeProviderProfileV4 = profile()): ProviderConfigSnapshot {
  return createProviderConfigSnapshot({
    defaults: {
      image: {
        model_id: selectedProfile.models[0]!.model_id,
        profile_id: selectedProfile.profile_id,
        provider_id: selectedProfile.provider_id,
      },
    },
    profiles: [selectedProfile],
    revision: 7,
    agent_defaults: {},
    schema_version: 6,
  });
}

function bindInput(
  overrides: Partial<DirectMediaTaskBindInput> = {},
): DirectMediaTaskBindInput {
  const selectedModel = model();
  const selectedProfile = profile(selectedModel);
  return {
    credential_ref: CREDENTIAL_REF,
    external_task_ref: "dashscope/task-0001",
    model: selectedModel,
    profile: selectedProfile,
    protocol: asyncProtocolBinding(selectedModel),
    snapshot: snapshot(selectedProfile),
    task_id: TASK_ID,
    request_digest: "c".repeat(64),
    ...overrides,
  };
}

function asyncProtocolBinding(
  selectedModel: ModelDescriptor = model(),
  supportsCancel = true,
) {
  return createDirectMediaProtocolBinding({
    adapter: ADAPTER,
    capability: "image",
    input_roles: ["reference_image"],
    model_id: selectedModel.model_id,
    model_version: selectedModel.version,
    operation: "dashscope-image",
    output_policy: "dashscope-managed",
    protocol: "dashscope-image-2.7-async",
    provider_id: selectedModel.provider_id,
    submission: "async-task",
    supports_cancel: supportsCancel,
    version: "1.0.0",
  });
}

function recovery(overrides: Partial<DirectMediaTaskBindInput> = {}): DirectMediaTaskRecovery {
  return createDirectMediaTaskRecovery(bindInput(overrides));
}

function providerError(
  code: ProviderFailureCode,
  retryable: boolean,
  phase: ProviderFailurePhase = "poll",
): ProviderOperationError {
  return new ProviderOperationError({
    ...FAILURE_CONTEXT,
    code,
    detail: "Async direct media operation failed",
    phase,
    retryable,
  });
}

function materialized(): DirectMediaMaterializedResult {
  return directMediaMaterializedResultSchema.parse({
    artifact: {
      digest: "a".repeat(64),
      id: "art_01j00000000000000000000000",
      kind: "image",
      schema_version: 1,
      task_id: TASK_ID,
    },
    height: 2,
    kind: "image",
    mime_type: "image/png",
    task_id: TASK_ID,
    width: 3,
  });
}

function ownedStore(...args:ConstructorParameters<typeof DefaultDirectMediaTaskBindingStore>) {
  const store=new DefaultDirectMediaTaskBindingStore(...args);
  const withOwner=<T>(input:Omit<DirectMediaTaskBindInput,"external_task_ref">,run:()=>Promise<T>)=>store.withOutputHandoff({task_id:input.task_id,call_id:`provider_${"a".repeat(48)}`,request_digest:input.request_digest!,provider_snapshot_digest:createHash("sha256").update(canonicalProviderJson(input.snapshot)).digest("hex")},run);
  const bind=store.bind.bind(store),reserve=store.reserveSubmission.bind(store),accept=store.acceptSubmission.bind(store);
  store.bind=input=>withOwner(input,()=>bind(input));
  store.reserveSubmission=input=>withOwner(input,()=>reserve(input));
  store.acceptSubmission=(reservation,input)=>withOwner(input,()=>accept(reservation,input));
  return store;
}

class MemoryStore implements DirectMediaTaskBindingStore {
  current: DirectMediaTaskRecovery | undefined;
  readonly events: string[] = [];
  readonly completions: DirectMediaTaskCompletion[] = [];

  constructor(current?: DirectMediaTaskRecovery) {
    this.current = current;
  }

  async bind(input: DirectMediaTaskBindInput): Promise<DirectMediaTaskRecovery> {
    this.events.push("bind:submitted");
    const value = createDirectMediaTaskRecovery(input);
    this.current = value;
    return value;
  }

  async require(input: DirectMediaTaskIdentity): Promise<DirectMediaTaskRecovery> {
    this.events.push("require");
    if (
      this.current === undefined ||
      directMediaTaskIdentityKey(this.current) !== directMediaTaskIdentityKey(input)
    ) throw providerError("CONFIG_INVALID", false);
    return this.current;
  }

  async transition(input: DirectMediaTaskTransition): Promise<DirectMediaTaskRecovery> {
    this.events.push(`state:${input.next_state}`);
    if (this.current === undefined) throw providerError("CONFIG_INVALID", false);
    this.current = transitionDirectMediaTaskRecovery(this.current, input);
    return this.current;
  }

  async complete(input: DirectMediaTaskCompletion): Promise<DirectMediaTaskRecovery> {
    this.events.push("complete");
    if (this.current === undefined) throw providerError("CONFIG_INVALID", false);
    this.completions.push(input);
    const completed = this.current;
    this.current = undefined;
    return completed;
  }
}

class SubstitutingBindStore extends MemoryStore {
  constructor(private readonly replacement: DirectMediaTaskRecovery) {
    super();
  }

  override async bind(_input: DirectMediaTaskBindInput): Promise<DirectMediaTaskRecovery> {
    this.events.push("bind:submitted");
    this.current = this.replacement;
    return this.replacement;
  }
}

function retry() {
  return {
    clock: { now: () => 0 },
    policy: {
      deadline_at_ms: 10_000,
      initial_delay_ms: 1,
      max_attempts: 3,
      max_delay_ms: 4,
    },
    sleeper: { sleep: async () => undefined },
  } as const;
}

function newExecution(store: DirectMediaTaskBindingStore) {
  const {external_task_ref:_external,...reservation_input}=bindInput();
  return {
    execution: {
      reservation_input,
      bind_input: (accepted: { readonly external_task_ref: string }) => bindInput({
        external_task_ref: accepted.external_task_ref,
      }),
      kind: "new" as const,
    },
    failure_context: FAILURE_CONTEXT,
    materialize: async () => materialized(),
    observe_failure: async () => ({
      digest: "b".repeat(64),
      kind: "safe-failure" as const,
      task_id: TASK_ID,
    }),
    poll_interval_ms: 1,
    retry: retry(),
    store,
  };
}

function recoveryExecution(
  store: DirectMediaTaskBindingStore,
  persisted: DirectMediaTaskRecovery,
) {
  return {
    execution: { kind: "recovery" as const, recovery: persisted },
    failure_context: FAILURE_CONTEXT,
    materialize: async () => materialized(),
    observe_failure: async () => ({
      digest: "b".repeat(64),
      kind: "safe-failure" as const,
      task_id: TASK_ID,
    }),
    poll_interval_ms: 1,
    retry: retry(),
    store,
  };
}

function protocol(
  overrides: Partial<AsyncDirectMediaProtocol<"result">> = {},
): AsyncDirectMediaProtocol<"result"> {
  return {
    poll: async () => ({ kind: "succeeded", result: "result" }),
    submit: async () => ({ external_task_ref: "dashscope/task-0001" }),
    ...overrides,
  };
}

describe("async direct media runtime", () => {
  it.each(["DOWNLOAD_FAILED", "TIMEOUT", "NETWORK_UNAVAILABLE", "UPSTREAM_UNAVAILABLE"] as const)(
    "retains a verified, task-scoped binding after %s while downloading and hands off the recovered output once",
    async code => {
      let saved: unknown;
      const persistence = {
        load: async () => saved,
        update: async (transform: (value: unknown) => unknown) => { saved = structuredClone(transform(saved)); },
      };
      const events: string[] = [];
      const observer = {
        isDurable: async () => true,
        recordCloudTask: async (row: DirectMediaTaskRecovery, status: string) => {
          events.push(status);
          expect(row.identity.external_task_ref).toBe("paid-job");
        },
      };
      const store = ownedStore(persistence, observer);
      const paid = protocol({ submit: async () => ({external_task_ref: "paid-job"}) });
      await expect(executeAsyncDirectMedia({
        ...newExecution(store), protocol: paid,
        materialize: async () => { throw providerError(code, code !== "DOWNLOAD_FAILED", "download"); },
      }, new AbortController().signal)).rejects.toMatchObject({failure: {code, phase: "download"}});
      expect(events).toEqual(["accepted", "download_failed"]);
      const restarted = ownedStore(persistence, observer);
      expect(await restarted.listForTask("task_another")).toEqual([]);
      const rows = await restarted.listForTask(TASK_ID);
      expect(rows).toMatchObject([{
        state: "polling", download_failed: true, identity: {external_task_ref: "paid-job"},
        output_owner: {task_id: TASK_ID, request_digest: "c".repeat(64)},
      }]);
      const preserved = saved;
      saved = structuredClone(saved);
      delete (saved as {bindings: {download_failed?: boolean}[]}).bindings[0]!.download_failed;
      await expect(restarted.listForTask(TASK_ID)).rejects.toMatchObject({failure: {code: "CONFIG_INVALID"}});
      saved = preserved;
      const result = await executeAsyncDirectMedia({
        ...recoveryExecution(restarted, rows[0]!),
        protocol: protocol({ submit: async () => { throw new Error("must never resubmit"); } }),
      }, new AbortController().signal);
      expect(events).toEqual(["accepted", "download_failed", "downloaded"]);
      const [completed] = await restarted.listForTask(TASK_ID);
      expect(completed).toMatchObject({state: "completed", output: result, output_owner: rows[0]!.output_owner});
      expect(completed).not.toHaveProperty("download_failed");
      await restarted.acknowledge({identity: rows[0]!.identity, request_digest: rows[0]!.request_digest!, output: result});
      expect(await restarted.listForTask(TASK_ID)).toEqual([]);
    },
  );

  it("isolates journal failures and never marks a remote rejection, cancellation or invalid output as a download failure", async () => {
    let saved: unknown;
    const events: string[] = [];
    const store = ownedStore({
      load: async () => saved,
      update: async transform => { saved = structuredClone(transform(saved)); },
    }, {
      isDurable: async () => true,
      recordCloudTask: async (_row, status) => {
        events.push(status);
        throw new Error("journal unavailable");
      },
    });
    const controller = new AbortController();
    await expect(executeAsyncDirectMedia({
      ...newExecution(store),
      protocol: protocol({poll: async () => ({kind: "failed", failure: providerError("UPSTREAM_REJECTED", false).failure})}),
    }, controller.signal)).rejects.toMatchObject({failure: {code: "UPSTREAM_REJECTED"}});
    await expect(executeAsyncDirectMedia({
      ...newExecution(store), protocol: protocol(),
      materialize: async () => { throw providerError("OUTPUT_INVALID", false, "download"); },
    }, controller.signal)).rejects.toMatchObject({failure: {code: "OUTPUT_INVALID"}});
    expect(await store.listForTask(TASK_ID)).toEqual([]);
    await expect(executeAsyncDirectMedia({
      ...newExecution(store),
      protocol: protocol({poll: async () => { controller.abort(); return {kind: "pending", status: "running"}; }}),
    }, controller.signal)).rejects.toMatchObject({failure: {code: "CANCEL_UNSAFE"}});
    expect(events).toEqual(["accepted", "failed", "accepted", "failed", "accepted", "detached"]);
    expect((await store.listForTask(TASK_ID))[0]).not.toHaveProperty("download_failed");
  });

  it("preserves a newly accepted job under explicit local-only cancellation when no remote cancellation exists", async () => {
    const store = new MemoryStore(), controller = new AbortController();
    const binding = bindInput({ protocol: asyncProtocolBinding(model(), false) });
    const { external_task_ref: _external, ...reservation_input } = binding;
    let submits = 0;
    await expect(executeAsyncDirectMedia({
      ...newExecution(store), local_cancel_only: true,
      execution: {
        kind: "new", reservation_input,
        bind_input: accepted => ({ ...binding, external_task_ref: accepted.external_task_ref }),
      },
      protocol: protocol({
        submit: async () => { submits++; return { external_task_ref: binding.external_task_ref }; },
        poll: async () => { controller.abort(); return { kind: "pending", status: "running" }; },
      }),
    }, controller.signal)).rejects.toMatchObject({ failure: { code: "CANCELLED" } });
    expect(submits).toBe(1);
    expect(store.current?.state).toBe("polling");
    expect(store.events).not.toContain("state:detached");
    const retained = store.current!;
    const result = await executeAsyncDirectMedia({
      ...recoveryExecution(store, retained), local_cancel_only: true,
      protocol: protocol({ submit: async () => { throw Error("must_not_resubmit"); } }),
    }, new AbortController().signal);
    expect(result).toEqual(materialized());
  });

  it("rejects a contradictory new local-only cancellation policy before submitting", async () => {
    for (const explicitCancel of [false, true]) {
      let submits = 0;
      const store = new MemoryStore();
      const binding = bindInput({ protocol: asyncProtocolBinding(model(), !explicitCancel) });
      const { external_task_ref: _external, ...reservation_input } = binding;
      await expect(executeAsyncDirectMedia({
        ...newExecution(store), local_cancel_only: true,
        execution: {
          kind: "new", reservation_input,
          bind_input: accepted => ({ ...binding, external_task_ref: accepted.external_task_ref }),
        },
        protocol: protocol({
          submit: async () => { submits++; return { external_task_ref: "dashscope/task-0001" }; },
          ...(explicitCancel ? { cancel: async () => "cancelled" as const } : {}),
        }),
      }, new AbortController().signal)).rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });
      expect(submits).toBe(0);
      expect(store.current).toBeUndefined();
    }
  });

  it.each(["cancel","deadline"]as const)("persists an actually observed accepted job when %s arrives as submit returns",async stop=>{
    let document:unknown,now=0,submits=0,reconciles=0;
    const controller=new AbortController();
    const store=ownedStore({load:async()=>document,update:async transform=>{document=structuredClone(transform(document));}},{isDurable:async()=>true});
    await expect(executeAsyncDirectMedia({...newExecution(store),retry:{...retry(),clock:{now:()=>now}},protocol:protocol({submit:async()=>{submits++;if(stop==="cancel")controller.abort();else now=10000;return {external_task_ref:"observed-real-job"};},reconcile:async()=>{reconciles++;return "unknown";}})},controller.signal)).rejects.toMatchObject({failure:{code:stop==="cancel"?"CANCELLED":"TIMEOUT"}});
    expect(submits).toBe(1);expect(reconciles).toBe(0);expect(document).toMatchObject({bindings:[{identity:{external_task_ref:"observed-real-job"},state:stop==="cancel"?"detached":"polling"}]});
  });

  it.each([[false,true],[true,false],[true,true]])("keeps enqueue-time original owners through a real semaphore queue (A=%s B=%s)",async(aOwned,bOwned)=>{
    let document:unknown;const store=new DefaultDirectMediaTaskBindingStore({load:async()=>document,update:async transform=>{document=structuredClone(transform(document));}},{isDurable:async()=>true});
    const semaphore=new FairProviderSemaphore(1,{now:()=>0,setTimeout:()=>1,clearTimeout(){}});
    let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
    const run=(suffix:"a"|"b",owned:boolean)=>{
      const input=bindInput({task_id:`task_queue_${suffix}`,request_digest:suffix.repeat(64)}),{external_task_ref:_ref,...reservation_input}=input;
      const invoke=()=>semaphore.run({deadline_at_ms:10000,signal:new AbortController().signal},async()=>{
        if(suffix==="a")await gate;
        return executeAsyncDirectMedia({...newExecution(store),execution:{kind:"new",reservation_input,bind_input:accepted=>({...input,external_task_ref:accepted.external_task_ref})},materialize:async()=>({...materialized(),task_id:input.task_id,artifact:{...materialized().artifact,task_id:input.task_id}}),protocol:protocol({submit:async()=>({external_task_ref:`job-${suffix}`})})},new AbortController().signal);
      });
      return owned?store.withOutputHandoff({task_id:input.task_id,call_id:`provider_${suffix.repeat(48)}`,request_digest:input.request_digest!,provider_snapshot_digest:createHash("sha256").update(canonicalProviderJson(input.snapshot)).digest("hex")},invoke):invoke();
    };
    const a=run("a",aOwned),b=run("b",bOwned);expect(semaphore.queued).toBe(1);release();await Promise.all([a,b]);
    for(const [suffix,owned]of [["a",aOwned],["b",bOwned]]as const){const records=await store.findRecoverableByTaskSnapshot({snapshot:snapshot(),task_id:`task_queue_${suffix}`});expect(records).toHaveLength(owned?1:0);if(owned){expect(records[0]!.output_owner?.call_id).toBe(`provider_${suffix.repeat(48)}`);await store.acknowledge({identity:records[0]!.identity,request_digest:suffix.repeat(64),output:records[0]!.output!});}}
  });

  it.each(["cancel","deadline"] as const)("releases a provably unsent reservation when %s arrives during persistence",async stop=>{
    let document:unknown,now=0,submits=0,reconciles=0;
    const controller=new AbortController();
    const store=new DefaultDirectMediaTaskBindingStore({load:async()=>document,update:async transform=>{document=structuredClone(transform(document));if((document as {reservations?:unknown[]}).reservations?.length){if(stop==="cancel")controller.abort();else now=10000;}}},{isDurable:async()=>true});
    await expect(executeAsyncDirectMedia({...newExecution(store),retry:{...retry(),clock:{now:()=>now}},protocol:protocol({submit:async()=>{submits++;return {external_task_ref:"no-job"};},reconcile:async()=>{reconciles++;return "unknown";}})},controller.signal)).rejects.toMatchObject({failure:{code:stop==="cancel"?"CANCELLED":"TIMEOUT"}});
    expect(submits).toBe(0);expect(reconciles).toBe(0);expect(document).toEqual({schema_version:2,bindings:[]});
  });

  it("retains a local reservation after an ambiguous submit and never resubmits the original request",async()=>{
    let document:unknown,submits=0;
    const persistence={load:async()=>document,update:async(transform:(current:unknown)=>unknown)=>{document=structuredClone(transform(document));}};
    const invoke=()=>executeAsyncDirectMedia({...newExecution(ownedStore(persistence,{isDurable:async()=>true})),protocol:protocol({submit:async()=>{submits++;throw Error("Transmitted response lost");}})},new AbortController().signal);
    await expect(invoke()).rejects.toMatchObject({failure:{code:"SUBMISSION_UNKNOWN"}});
    expect(document).toMatchObject({bindings:[],reservations:[{task_id:TASK_ID,request_digest:"c".repeat(64)}]});
    expect(JSON.stringify(document)).not.toContain("external_task_ref");
    await expect(invoke()).rejects.toMatchObject({failure:{code:"CONFIG_INVALID"}});expect(submits).toBe(1);
  });

  it("releases only a definite pre-acceptance refusal reservation",async()=>{
    let document:unknown;
    const store=ownedStore({load:async()=>document,update:async transform=>{document=structuredClone(transform(document));}},{isDurable:async()=>true});
    await expect(executeAsyncDirectMedia({...newExecution(store),protocol:protocol({submit:async()=>{throw providerError("PERMISSION_DENIED",false,"submit");}})},new AbortController().signal)).rejects.toMatchObject({failure:{code:"PERMISSION_DENIED"}});
    expect(document).toEqual({schema_version:2,bindings:[]});
  });

  it("does not retain a creation handoff for an unowned standalone operation",async()=>{
    let document:unknown;
    const store=new DefaultDirectMediaTaskBindingStore({load:async()=>document,update:async transform=>{document=structuredClone(transform(document));}},{isDurable:async()=>true});
    await executeAsyncDirectMedia({...newExecution(store),protocol:protocol()},new AbortController().signal);
    expect(await store.findRecoverableByTaskSnapshot({snapshot:snapshot(),task_id:TASK_ID})).toEqual([]);
  });
  it("rejects a newly bound result substituted from a different original request", async () => {
    const store = new SubstitutingBindStore(recovery({request_digest:"d".repeat(64)}));
    let polls = 0;
    await expect(executeAsyncDirectMedia({...newExecution(store),protocol:protocol({poll:async()=>{polls++;return {kind:"succeeded",result:"result"};}})},new AbortController().signal)).rejects.toMatchObject({failure:{code:"SUBMISSION_UNKNOWN"}});
    expect(polls).toBe(0);
  });

  it("retains the last accepted identity if the completed handoff cannot be written", async () => {
    let document: unknown;
    const store = ownedStore({
      load: async () => document,
      update: async transform => {
        const next = transform(document);
        if (JSON.stringify(next).includes('"completed"')) throw Error("Disk write failed");
        document = structuredClone(next);
      },
    }, { isDurable: async () => true });
    await expect(executeAsyncDirectMedia({ ...newExecution(store), protocol: protocol() }, new AbortController().signal)).rejects.toBeDefined();
    expect(await store.findRecoverableByTaskSnapshot({snapshot:snapshot(),task_id:TASK_ID})).toMatchObject([{state:"polling",identity:{external_task_ref:"dashscope/task-0001"}}]);
  });

  it("refuses completed output with missing media without polling or resubmitting", async () => {
    let document: unknown, durable = true;
    const store = ownedStore({load:async()=>document,update:async transform=>{document=structuredClone(transform(document));}}, {isDurable:async()=>durable});
    await executeAsyncDirectMedia({...newExecution(store),protocol:protocol()},new AbortController().signal);
    const original=(await store.findRecoverableByTaskSnapshot({snapshot:snapshot(),task_id:TASK_ID}))[0]!;
    durable=false;
    await expect(executeAsyncDirectMedia({...recoveryExecution(store,original),protocol:protocol({submit:async()=>{throw Error("No submit");},poll:async()=>{throw Error("No poll");}})},new AbortController().signal)).rejects.toBeDefined();
    expect(await store.findRecoverableByTaskSnapshot({snapshot:snapshot(),task_id:TASK_ID})).toMatchObject([{state:"completed"}]);
  });

  it("persists materialized output when cancellation arrives after durable materialization", async () => {
    let document: unknown;
    const controller=new AbortController();
    const store=ownedStore({load:async()=>document,update:async transform=>{document=structuredClone(transform(document));}},{isDurable:async()=>true});
    await expect(executeAsyncDirectMedia({...newExecution(store),materialize:async()=>{controller.abort();return materialized();},protocol:protocol()},controller.signal)).resolves.toEqual(materialized());
    expect(await store.findRecoverableByTaskSnapshot({snapshot:snapshot(),task_id:TASK_ID})).toMatchObject([{state:"completed"}]);
  });

  it("does not submit when the binding store refuses admission", async () => {
    const store=new MemoryStore();let submissions=0;
    const guarded={...store,bind:store.bind.bind(store),require:store.require.bind(store),transition:store.transition.bind(store),complete:store.complete.bind(store),assertCanBind:async()=>{throw providerError("CONFIG_INVALID",false);}};
    await expect(executeAsyncDirectMedia({...newExecution(guarded),protocol:protocol({submit:async()=>{submissions++;return {external_task_ref:"paid"};}})},new AbortController().signal)).rejects.toBeDefined();
    expect(submissions).toBe(0);
  });

  it("recovers durable completed output after the original caller crashes before accounting", async () => {
    let document: unknown;
    const persistence = {
      load: async () => structuredClone(document),
      update: async (transform: (current: unknown) => unknown) => {
        document = structuredClone(transform(document));
      },
    };
    const store = ownedStore(persistence, { isDurable: async () => true });
    await executeAsyncDirectMedia({ ...newExecution(store), protocol: protocol() }, new AbortController().signal);
    // A fresh process has no in-memory return value and only the original task JSON.
    const restarted = ownedStore(persistence, { isDurable: async () => true });
    const candidates = await restarted.findRecoverableByTaskSnapshot({ snapshot: snapshot(), task_id: TASK_ID });
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({ state: "completed", output: materialized() });
    await expect(executeAsyncDirectMedia({
      ...recoveryExecution(restarted, candidates[0]!),
      materialize: async () => { throw Error("Completed output cannot be downloaded again"); },
      protocol: protocol({
        submit: async () => { throw Error("No second paid request"); },
        poll: async () => { throw Error("Completed output cannot poll again"); },
      }),
    }, new AbortController().signal)).resolves.toEqual(materialized());
  });
  it("submits once, persists the accepted task, then materializes a terminal result", async () => {
    const store = new MemoryStore();
    let submissions = 0;
    const result = await executeAsyncDirectMedia({
      ...newExecution(store),
      protocol: protocol({ submit: async () => {
        submissions += 1;
        return { external_task_ref: "dashscope/task-0001" };
      } }),
    }, new AbortController().signal);

    expect(submissions).toBe(1);
    expect(store.events).toEqual(["bind:submitted", "state:polling", "complete"]);
    expect(result.artifact.task_id).toBe(TASK_ID);
    expect(store.completions[0]?.observation).toMatchObject({ kind: "output" });
  });

  it("restarts from the persisted recovery envelope without submitting again", async () => {
    const persisted = recovery();
    const store = new MemoryStore(persisted);
    let submissions = 0;
    const result = await executeAsyncDirectMedia({
      ...recoveryExecution(store, persisted),
      protocol: protocol({ submit: async () => {
        submissions += 1;
        throw new Error("recovery must never submit");
      } }),
    }, new AbortController().signal);

    expect(submissions).toBe(0);
    expect(store.events).toEqual(["require", "state:polling", "complete"]);
    expect(result.artifact.task_id).toBe(TASK_ID);
  });

  it.each([
    ["a missing operation", undefined],
    ["a different operation", "dashscope-video"],
  ] as const)(
    "rejects persisted recovery substitution with %s before polling",
    async (_label, persistedOperation) => {
      const expected = recovery({ operation: "dashscope-image" });
      const persisted = persistedOperation === undefined
        ? recovery()
        : recovery({ operation: persistedOperation });
      const store = new MemoryStore(persisted);
      let materializations = 0;
      let polls = 0;

      await expect(executeAsyncDirectMedia({
        ...recoveryExecution(store, expected),
        materialize: async () => {
          materializations += 1;
          return materialized();
        },
        protocol: protocol({ poll: async () => {
          polls += 1;
          return { kind: "succeeded", result: "result" };
        } }),
      }, new AbortController().signal)).rejects.toMatchObject({
        failure: { code: "CANCEL_UNSAFE", retryable: false },
      });

      expect(store.events).toEqual(["require"]);
      expect(polls).toBe(0);
      expect(materializations).toBe(0);
    },
  );

  it("keeps legacy recovery compatibility when no operation was expected", async () => {
    const expected = recovery();
    const persisted = recovery({ operation: "dashscope-image" });
    const store = new MemoryStore(persisted);

    const result = await executeAsyncDirectMedia({
      ...recoveryExecution(store, expected),
      protocol: protocol(),
    }, new AbortController().signal);

    expect(store.events).toEqual(["require", "state:polling", "complete"]);
    expect(result.artifact.task_id).toBe(TASK_ID);
  });

  it.each([
    ["a missing operation", undefined],
    ["a different operation", "dashscope-video"],
  ] as const)(
    "rejects a newly bound recovery with %s before polling",
    async (_label, persistedOperation) => {
      const persisted = persistedOperation === undefined
        ? recovery()
        : recovery({ operation: persistedOperation });
      const store = new SubstitutingBindStore(persisted);
      const execution = newExecution(store);
      let materializations = 0;
      let polls = 0;

      await expect(executeAsyncDirectMedia({
        ...execution,
        execution: {
          ...execution.execution,
          bind_input: (accepted) => bindInput({
            external_task_ref: accepted.external_task_ref,
            operation: "dashscope-image",
          }),
        },
        materialize: async () => {
          materializations += 1;
          return materialized();
        },
        protocol: protocol({ poll: async () => {
          polls += 1;
          return { kind: "succeeded", result: "result" };
        } }),
      }, new AbortController().signal)).rejects.toMatchObject({
        failure: { code: "SUBMISSION_UNKNOWN", retryable: false },
      });

      expect(store.events).toEqual(["bind:submitted"]);
      expect(polls).toBe(0);
      expect(materializations).toBe(0);
    },
  );

  it("returns non-retryable SUBMISSION_UNKNOWN after a transmitted submit times out", async () => {
    const store = new MemoryStore();
    let submissions = 0;

    await expect(executeAsyncDirectMedia({
      ...newExecution(store),
      protocol: protocol({ submit: async () => {
        submissions += 1;
        throw providerError("TIMEOUT", true, "submit");
      } }),
    }, new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "SUBMISSION_UNKNOWN", retryable: false },
    });

    expect(submissions).toBe(1);
    expect(store.events).toEqual([]);
  });

  it("preserves a definite pre-acceptance rejection without binding or reconciliation", async () => {
    const store = new MemoryStore();
    let reconciliations = 0;

    await expect(executeAsyncDirectMedia({
      ...newExecution(store),
      protocol: protocol({
        reconcile: async () => {
          reconciliations += 1;
          return { external_task_ref: "dashscope/task-0001" };
        },
        submit: async () => { throw providerError("UPSTREAM_REJECTED", false, "submit"); },
      }),
    }, new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "UPSTREAM_REJECTED" },
    });

    expect(reconciliations).toBe(0);
    expect(store.events).toEqual([]);
  });

  it("preserves a definite submit-side rate limit without binding or reconciliation", async () => {
    const store = new MemoryStore();
    let reconciliations = 0;

    await expect(executeAsyncDirectMedia({
      ...newExecution(store),
      protocol: protocol({
        reconcile: async () => {
          reconciliations += 1;
          return { external_task_ref: "dashscope/task-0001" };
        },
        submit: async () => { throw providerError("RATE_LIMITED", true, "submit"); },
      }),
    }, new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "RATE_LIMITED", phase: "submit", retryable: true },
    });

    expect(reconciliations).toBe(0);
    expect(store.events).toEqual([]);
  });

  it("uses exact external-ID reconciliation after an ambiguous submit without resubmitting", async () => {
    const store = new MemoryStore();
    let submissions = 0;
    let reconciliations = 0;
    const result = await executeAsyncDirectMedia({
      ...newExecution(store),
      protocol: protocol({
        reconcile: async () => {
          reconciliations += 1;
          return { external_task_ref: "dashscope/task-0001" };
        },
        submit: async () => {
          submissions += 1;
          throw providerError("NETWORK_UNAVAILABLE", true, "submit");
        },
      }),
    }, new AbortController().signal);

    expect(submissions).toBe(1);
    expect(reconciliations).toBe(1);
    expect(store.events).toEqual(["bind:submitted", "state:polling", "complete"]);
    expect(result.artifact.task_id).toBe(TASK_ID);
  });

  it("retries transient polling but never the accepted submission", async () => {
    const store = new MemoryStore();
    let submissions = 0;
    let polls = 0;
    const delays: number[] = [];
    const result = await executeAsyncDirectMedia({
      ...newExecution(store),
      protocol: protocol({
        poll: async () => {
          polls += 1;
          if (polls === 1) throw providerError("RATE_LIMITED", true);
          return { kind: "succeeded", result: "result" };
        },
        submit: async () => {
          submissions += 1;
          return { external_task_ref: "dashscope/task-0001" };
        },
      }),
      retry: { ...retry(), sleeper: { sleep: async (delay: number) => { delays.push(delay); } } },
    }, new AbortController().signal);

    expect(submissions).toBe(1);
    expect(polls).toBe(2);
    expect(delays).toEqual([1]);
    expect(result.artifact.task_id).toBe(TASK_ID);
  });

  it("paces a successful pending poll before polling again", async () => {
    const store = new MemoryStore();
    const delays: number[] = [];
    let polls = 0;
    const result = await executeAsyncDirectMedia({
      ...newExecution(store),
      poll_interval_ms: 4,
      protocol: protocol({
        poll: async () => {
          polls += 1;
          return polls === 1
            ? { kind: "pending", status: "queued" }
            : { kind: "succeeded", result: "result" };
        },
      }),
      retry: { ...retry(), sleeper: { sleep: async (delay: number) => { delays.push(delay); } } },
    }, new AbortController().signal);

    expect(polls).toBe(2);
    expect(delays).toEqual([4]);
    expect(result.artifact.task_id).toBe(TASK_ID);
  });

  it("stops before a second pending poll when its interval reaches the deadline", async () => {
    const store = new MemoryStore();
    let polls = 0;

    await expect(executeAsyncDirectMedia({
      ...newExecution(store),
      poll_interval_ms: 10,
      protocol: protocol({
        poll: async () => {
          polls += 1;
          return polls === 1
            ? { kind: "pending", status: "queued" }
            : { kind: "succeeded", result: "result" };
        },
      }),
      retry: {
        ...retry(),
        policy: { ...retry().policy, deadline_at_ms: 10, max_delay_ms: 10 },
      },
    }, new AbortController().signal)).rejects.toMatchObject({ failure: { code: "TIMEOUT" } });

    expect(polls).toBe(1);
    expect(store.current?.state).toBe("polling");
    expect(store.events).toEqual(["bind:submitted", "state:polling"]);
  });

  it("honors abort during pending pacing by cancelling the last owned queued task", async () => {
    const store = new MemoryStore();
    const controller = new AbortController();
    let cancels = 0;
    let polls = 0;
    const result = executeAsyncDirectMedia({
      ...newExecution(store),
      poll_interval_ms: 4,
      protocol: protocol({
        cancel: async () => { cancels += 1; return "cancelled"; },
        poll: async () => {
          polls += 1;
          return polls === 1
            ? { kind: "pending", status: "queued" }
            : { kind: "succeeded", result: "result" };
        },
      }),
      retry: {
        ...retry(),
        sleeper: {
          sleep: async () => {
            controller.abort();
            throw providerError("CANCELLED", false, "poll");
          },
        },
      },
    }, controller.signal);

    await expect(result).rejects.toMatchObject({ failure: { code: "CANCELLED" } });
    expect(cancels).toBe(1);
    expect(store.events).toEqual(["bind:submitted", "state:polling", "complete"]);
  });

  it("keeps a polling binding recoverable after exhausted retryable poll failures", async () => {
    const store = new MemoryStore();
    let observed = 0;

    await expect(executeAsyncDirectMedia({
      ...newExecution(store),
      observe_failure: async () => {
        observed += 1;
        return { digest: "b".repeat(64), kind: "safe-failure", task_id: TASK_ID };
      },
      protocol: protocol({
        poll: async () => { throw providerError("NETWORK_UNAVAILABLE", true); },
      }),
      retry: { ...retry(), policy: { ...retry().policy, max_attempts: 1 } },
    }, new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "NETWORK_UNAVAILABLE", retryable: true },
    });

    expect(observed).toBe(0);
    expect(store.current?.state).toBe("polling");
    expect(store.events).toEqual(["bind:submitted", "state:polling"]);
  });

  it("keeps a polling binding recoverable after retryable materialization failure", async () => {
    const store = new MemoryStore();
    let observed = 0;

    await expect(executeAsyncDirectMedia({
      ...newExecution(store),
      materialize: async () => { throw providerError("DOWNLOAD_FAILED", true, "download"); },
      observe_failure: async () => {
        observed += 1;
        return { digest: "b".repeat(64), kind: "safe-failure", task_id: TASK_ID };
      },
      protocol: protocol(),
    }, new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "DOWNLOAD_FAILED", retryable: true },
    });

    expect(observed).toBe(0);
    expect(store.current?.state).toBe("polling");
    expect(store.events).toEqual(["bind:submitted", "state:polling"]);
  });

  it.each([
    ["DOWNLOAD_FAILED", false],
    ["OUTPUT_REJECTED", false],
    ["OUTPUT_INVALID", false],
  ] as const)("durably completes and preserves nonretryable %s materialization failure", async (code, retryable) => {
    const store = new MemoryStore();
    const sourceFailure = providerError(code, retryable, "download").failure;
    const observed: ProviderFailureCode[] = [];

    const error = await executeAsyncDirectMedia({
      ...newExecution(store),
      materialize: async () => { throw new ProviderOperationError(sourceFailure); },
      observe_failure: async ({ failure }) => {
        observed.push(failure.code);
        return { digest: "b".repeat(64), kind: "safe-failure" as const, task_id: TASK_ID };
      },
      protocol: protocol(),
    }, new AbortController().signal).then(() => undefined, (value: unknown) => value);

    expect(error).toBeInstanceOf(ProviderOperationError);
    expect((error as ProviderOperationError).failure).toEqual(sourceFailure);
    expect(observed).toEqual([code]);
    expect(store.events).toEqual(["bind:submitted", "state:polling", "complete"]);
  });

  it("cancels a task aborted after its accepted binding and before the first poll", async () => {
    const store = new MemoryStore();
    const controller = new AbortController();
    const bind = store.bind.bind(store);
    store.bind = async (input) => {
      const persisted = await bind(input);
      controller.abort();
      return persisted;
    };
    const cancels: string[] = [];
    let polls = 0;

    await expect(executeAsyncDirectMedia({
      ...newExecution(store),
      protocol: protocol({
        cancel: async (ref) => { cancels.push(ref); return "cancelled"; },
        poll: async () => { polls += 1; return { kind: "succeeded", result: "result" }; },
      }),
    }, controller.signal)).rejects.toMatchObject({ failure: { code: "CANCELLED" } });

    expect(cancels).toEqual(["dashscope/task-0001"]);
    expect(polls).toBe(0);
    expect(store.events).toEqual(["bind:submitted", "state:polling", "complete"]);
  });

  it("detaches an unsafe task aborted after binding without polling it", async () => {
    const store = new MemoryStore();
    const controller = new AbortController();
    const bind = store.bind.bind(store);
    store.bind = async (input) => {
      const persisted = await bind(input);
      controller.abort();
      return persisted;
    };
    const cancels: string[] = [];
    let polls = 0;

    await expect(executeAsyncDirectMedia({
      ...newExecution(store),
      protocol: protocol({
        cancel: async (ref) => { cancels.push(ref); return "unsafe"; },
        poll: async () => { polls += 1; return { kind: "succeeded", result: "result" }; },
      }),
    }, controller.signal)).rejects.toMatchObject({ failure: { code: "CANCEL_UNSAFE" } });

    expect(cancels).toEqual(["dashscope/task-0001"]);
    expect(polls).toBe(0);
    expect(store.events).toEqual(["bind:submitted", "state:polling", "state:detached"]);
  });

  it("never cancels an accepted task whose ownership binding failed", async () => {
    const store = new MemoryStore();
    const controller = new AbortController();
    store.bind = async () => {
      controller.abort();
      throw providerError("CONFIG_INVALID", false, "configure");
    };
    let cancels = 0;
    let polls = 0;

    await expect(executeAsyncDirectMedia({
      ...newExecution(store),
      protocol: protocol({
        cancel: async () => { cancels += 1; return "cancelled"; },
        poll: async () => { polls += 1; return { kind: "succeeded", result: "result" }; },
      }),
    }, controller.signal)).rejects.toMatchObject({
      failure: { code: "SUBMISSION_UNKNOWN", retryable: false },
    });

    expect(cancels).toBe(0);
    expect(polls).toBe(0);
    expect(store.events).toEqual([]);
  });

  it("cancels an owned queued task and completes only after a durable safe failure", async () => {
    const store = new MemoryStore();
    const controller = new AbortController();
    const cancels: string[] = [];
    const observed: ProviderFailureCode[] = [];

    await expect(executeAsyncDirectMedia({
      ...newExecution(store),
      observe_failure: async ({ failure }) => {
        observed.push(failure.code);
        return { digest: "b".repeat(64), kind: "safe-failure", task_id: TASK_ID };
      },
      protocol: protocol({
        cancel: async (ref) => { cancels.push(ref); return "cancelled"; },
        poll: async () => {
          controller.abort();
          return { kind: "pending", status: "queued" };
        },
      }),
    }, controller.signal)).rejects.toMatchObject({ failure: { code: "CANCELLED" } });

    expect(cancels).toEqual(["dashscope/task-0001"]);
    expect(observed).toEqual(["CANCELLED"]);
    expect(store.events).toEqual(["bind:submitted", "state:polling", "complete"]);
    expect(store.completions[0]?.observation).toEqual({
      digest: "b".repeat(64),
      kind: "safe-failure",
      task_id: TASK_ID,
    });
  });

  it("detaches a running task and reports CANCEL_UNSAFE", async () => {
    const store = new MemoryStore();
    const controller = new AbortController();
    let cancels = 0;

    await expect(executeAsyncDirectMedia({
      ...newExecution(store),
      protocol: protocol({
        cancel: async () => { cancels += 1; return "unsafe"; },
        poll: async () => {
          controller.abort();
          return { kind: "pending", status: "running" };
        },
      }),
    }, controller.signal)).rejects.toMatchObject({ failure: { code: "CANCEL_UNSAFE" } });

    expect(cancels).toBe(0);
    expect(store.events).toEqual(["bind:submitted", "state:polling", "state:detached"]);
  });

  it("detaches and reports CANCEL_UNSAFE when queued cancellation rejects the exact target", async () => {
    const store = new MemoryStore();
    const controller = new AbortController();

    await expect(executeAsyncDirectMedia({
      ...newExecution(store),
      protocol: protocol({
        cancel: async () => "unsafe",
        poll: async () => {
          controller.abort();
          return { kind: "pending", status: "queued" };
        },
      }),
    }, controller.signal)).rejects.toMatchObject({ failure: { code: "CANCEL_UNSAFE" } });

    expect(store.events).toEqual(["bind:submitted", "state:polling", "state:detached"]);
  });

  it("detaches an owned queued task when the protocol has no characterized cancellation", async () => {
    const persisted = recovery({ protocol: asyncProtocolBinding(model(), false) });
    const store = new MemoryStore(persisted);
    const controller = new AbortController();

    await expect(executeAsyncDirectMedia({
      ...recoveryExecution(store, persisted),
      protocol: protocol({
        poll: async () => {
          controller.abort();
          return { kind: "pending", status: "queued" };
        },
      }),
    }, controller.signal)).rejects.toMatchObject({ failure: { code: "CANCELLED" } });

    expect(store.events).toEqual(["require", "state:polling", "state:detached"]);
  });

  it("prevents submission when cancellation arrives before the request", async () => {
    const store = new MemoryStore();
    const controller = new AbortController();
    controller.abort();
    let submissions = 0;

    await expect(executeAsyncDirectMedia({
      ...newExecution(store),
      protocol: protocol({ submit: async () => {
        submissions += 1;
        return { external_task_ref: "dashscope/task-0001" };
      } }),
    }, controller.signal)).rejects.toMatchObject({ failure: { code: "CANCELLED" } });

    expect(submissions).toBe(0);
    expect(store.events).toEqual([]);
  });

  it("fails closed without polling or cancelling when stored ownership differs from recovery", async () => {
    const owned = recovery();
    const different = recovery({ task_id: "task_direct_media_b" });
    const store = new MemoryStore(different);
    store.require = async () => {
      store.events.push("require");
      return different;
    };
    let polls = 0;
    let cancels = 0;

    await expect(executeAsyncDirectMedia({
      ...recoveryExecution(store, owned),
      protocol: protocol({
        cancel: async () => { cancels += 1; return "cancelled"; },
        poll: async () => { polls += 1; return { kind: "pending", status: "queued" }; },
      }),
    }, new AbortController().signal)).rejects.toMatchObject({ failure: { code: "CANCEL_UNSAFE" } });

    expect(polls).toBe(0);
    expect(cancels).toBe(0);
    expect(store.events).toEqual(["require"]);
  });

  it.each(Array.from({ length: 20 }, (_, index) => index + 1))(
    "never duplicates a transmitted non-reconcilable submit in deterministic case %i",
    async (caseNumber) => {
      const store = new MemoryStore();
      let submissions = 0;
      const causes: readonly ProviderFailureCode[] = [
        "TIMEOUT",
        "NETWORK_UNAVAILABLE",
        "UPSTREAM_UNAVAILABLE",
      ];

      await expect(executeAsyncDirectMedia({
        ...newExecution(store),
        protocol: protocol({ submit: async () => {
          submissions += 1;
          throw providerError(causes[(caseNumber - 1) % causes.length]!, true, "submit");
        } }),
      }, new AbortController().signal)).rejects.toMatchObject({
        failure: { code: "SUBMISSION_UNKNOWN", retryable: false },
      });

      expect(submissions).toBe(1);
      expect(store.events).toEqual([]);
    },
  );
  it("retains accepted polling identity on opted-in actionable observation failure", async () => {
    const persisted = recovery(), store = new MemoryStore(persisted);
    await expect(executeAsyncDirectMedia({ ...recoveryExecution(store, persisted), preserve_accepted_observation_failures: true, protocol: protocol({ poll: async () => { throw providerError("AUTHENTICATION_FAILED", false); } }) }, new AbortController().signal)).rejects.toMatchObject({ failure: { code: "AUTHENTICATION_FAILED", retryable: false } });
    expect(store.current?.state).toBe("polling");expect(store.completions).toHaveLength(0);
  });
  it.each(["malformed response", "unrecognized status"] as const)(
    "recovers the original accepted task after a %s without a second submission or a terminal failure receipt",
    async (reason) => {
      let document: unknown;
      const persistence = {
        load: async () => document,
        update: async (transform: (previous: unknown) => unknown) => { document = structuredClone(transform(document)); },
      };
      const store = ownedStore(persistence, { isDurable: async () => true });
      let submissions = 0;
      let failures = 0;
      const submit = async () => { submissions++; return { external_task_ref: "original-paid-job" }; };
      const request = newExecution(store);
      await expect(executeAsyncDirectMedia({
        ...request,
        observe_failure: async () => { failures++; return request.observe_failure(); },
        protocol: protocol({ submit, poll: async (id) => {
          expect(id).toBe("original-paid-job");
          const error = providerError("OUTPUT_INVALID", false, "decode");
          if (reason === "malformed response") throw error;
          return { kind: "failed", failure: error.failure };
        } }),
      }, new AbortController().signal)).rejects.toMatchObject({ failure: { code: "OUTPUT_INVALID", phase: "decode" } });

      const restarted = ownedStore(persistence, { isDurable: async () => true });
      const retained = await restarted.findRecoverableByTaskSnapshot({ snapshot: snapshot(), task_id: TASK_ID });
      expect(retained).toMatchObject([{ state: "polling", identity: { external_task_ref: "original-paid-job" } }]);
      expect(failures).toBe(0);
      await expect(executeAsyncDirectMedia({ ...newExecution(restarted), protocol: protocol({ submit }) },
        new AbortController().signal)).rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });
      const result = await executeAsyncDirectMedia({
        ...recoveryExecution(restarted, retained[0]!),
        protocol: protocol({ submit, poll: async (id) => {
          expect(id).toBe("original-paid-job");
          return { kind: "succeeded", result: "result" };
        } }),
      }, new AbortController().signal);
      expect(result).toEqual(materialized());
      expect(submissions).toBe(1);
    },
  );
  it("retains accepted identity on opted-in local download cancellation", async () => {
    const persisted = recovery(), store = new MemoryStore(persisted), controller = new AbortController();
    await expect(executeAsyncDirectMedia({ ...recoveryExecution(store, persisted), local_cancel_only: true, preserve_accepted_observation_failures: true, materialize: async () => { controller.abort();throw providerError("CANCELLED", false, "download"); }, protocol: protocol({ poll: async () => ({ kind: "succeeded", result: "result" }) }) }, controller.signal)).rejects.toMatchObject({ failure: { code: "CANCELLED", retryable: false } });
    expect(store.current?.state).toBe("polling");expect(store.completions).toHaveLength(0);
  });
  it("still terminalizes matching remote failure with observation retention enabled", async () => {
    const persisted = recovery(), store = new MemoryStore(persisted);
    await expect(executeAsyncDirectMedia({ ...recoveryExecution(store, persisted), preserve_accepted_observation_failures: true, protocol: protocol({ poll: async () => ({ kind: "failed", failure: providerError("UPSTREAM_REJECTED", false).failure }) }) }, new AbortController().signal)).rejects.toMatchObject({ failure: { code: "UPSTREAM_REJECTED" } });
    expect(store.completions).toHaveLength(1);expect(store.current).toBeUndefined();
  });

});
