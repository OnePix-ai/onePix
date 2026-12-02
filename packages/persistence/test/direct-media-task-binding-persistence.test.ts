import { storageContractCommitPort } from "./fixtures/binding-commit-port.js";
import {createHash} from "node:crypto";
import {
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { FsDirectMediaTaskBindingPersistence } from "@onepix/persistence";
import type {
  ModelDescriptor,
  ProviderConfigSnapshot,
  SafeProviderProfileV4,
} from "@onepix/model-ports";
import {
  createDirectMediaParameterValidator,
  canonicalProviderJson,
  createDirectMediaProtocolBinding,
  createProviderConfigSnapshot,
  createDirectMediaTaskRecovery,
  createDirectMediaTaskBindingDocument,
  directMediaMaterializedResultSchema,
  executeAsyncDirectMedia,
  DefaultDirectMediaTaskBindingStore,
  type DirectMediaTaskBindInput,
} from "@onepix/provider-adapters";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const BINDINGS_FILE = "direct-media-bindings.json";
const ADAPTER = { id: "dashscope-media", version: "1.0.0" } as const;
const CREDENTIAL_REF = "credential_01j00000000000000000000000" as const;
const PROFILE_ID = "provider_profile_01j00000000000000000000000" as const;

function model(): ModelDescriptor {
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
  };
}

function profile(selectedModel: ModelDescriptor): SafeProviderProfileV4 {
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
  };
}

function snapshot(selectedProfile: SafeProviderProfileV4): ProviderConfigSnapshot {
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

function bindInput(index: number): DirectMediaTaskBindInput {
  const selectedModel = model();
  const selectedProfile = profile(selectedModel);
  return {
    credential_ref: CREDENTIAL_REF,
    external_task_ref: `dashscope/task-${String(index).padStart(4, "0")}`,
    model: selectedModel,
    profile: selectedProfile,
    protocol: createDirectMediaProtocolBinding({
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
      supports_cancel: true,
      version: "1.0.0",
    }),
    snapshot: snapshot(selectedProfile),
    task_id: `task_direct_media_${String(index).padStart(2, "0")}`,
  };
}

describe("FsDirectMediaTaskBindingPersistence", () => {
  let tasksRoot = "";

  beforeEach(async () => {
    tasksRoot = await realpath(
      await mkdtemp(join(tmpdir(), "onepix-direct-media-bindings-")),
    );
  });

  afterEach(async () => {
    await rm(tasksRoot, { force: true, recursive: true });
  });

  it("reserves the final persistable UTF8 handoff capacity atomically before concurrent paid submissions",async()=>{
    const makeInput=(index:number)=>{
      const base=bindInput(index),selectedProfile={...base.profile,config:{capacity_hint:"兔".repeat(2000)}};
      return {...base,profile:selectedProfile,snapshot:snapshot(selectedProfile),request_digest:createHash("sha256").update(`request-${index}`).digest("hex")};
    };
    const persistence=new FsDirectMediaTaskBindingPersistence(tasksRoot,storageContractCommitPort());
    const createStore=()=>new DefaultDirectMediaTaskBindingStore(new FsDirectMediaTaskBindingPersistence(tasksRoot,storageContractCommitPort()),{isDurable:async()=>true});
    const sampleInput=makeInput(999),{external_task_ref:_external,...sampleSubmission}=sampleInput;
    const reservation=await createStore().reserveSubmission(sampleSubmission);
    await createStore().releaseSubmission(reservation);
    const records=[];
    const encoded=(value:unknown)=>Buffer.byteLength(`${JSON.stringify(value,undefined,2)}\n`,"utf8");
    while(encoded({schema_version:2,bindings:records,reservations:[reservation,{...reservation,token:"a".repeat(64)}]})<=1_048_576){
      records.push(createDirectMediaTaskRecovery(makeInput(records.length)));
    }
    const seed=createDirectMediaTaskBindingDocument(records);
    expect(encoded({...seed,reservations:[reservation]})).toBeLessThanOrEqual(1_048_576);
    const path=join(tasksRoot,BINDINGS_FILE);await writeFile(path,`${JSON.stringify(seed,undefined,2)}\n`);
    let paid=0;let release!:()=>void;const acceptedGate=new Promise<void>(resolve=>{release=resolve;});
    const run=(index:number)=>{
      const input=makeInput(index),{external_task_ref:_ref,...reservation_input}=input;
      const store=createStore();
      return store.withOutputHandoff({task_id:input.task_id,call_id:`provider_${"a".repeat(48)}`,request_digest:input.request_digest,provider_snapshot_digest:createHash("sha256").update(canonicalProviderJson(input.snapshot)).digest("hex")},()=>executeAsyncDirectMedia({execution:{kind:"new",reservation_input,bind_input:accepted=>({...input,external_task_ref:accepted.external_task_ref})},failure_context:{adapter:ADAPTER,correlation_id:`correlation_${"a".repeat(26)}`,provider_id:"dashscope",model_id:input.model.model_id},store,protocol:{submit:async()=>{paid++;await acceptedGate;return {external_task_ref:"x".repeat(256)};},poll:async()=>({kind:"succeeded",result:true})},materialize:async()=>directMediaMaterializedResultSchema.parse({kind:"image",reported_model_id:"x".repeat(128),mime_type:`image/${"x".repeat(122)}`,width:16384,height:16384,task_id:input.task_id,artifact:{schema_version:1,id:`art_${"a".repeat(26)}`,digest:"b".repeat(64),kind:"image",task_id:input.task_id}}),observe_failure:async()=>{throw Error("No safe failure");},poll_interval_ms:1,retry:{clock:{now:()=>0},policy:{deadline_at_ms:10000,initial_delay_ms:1,max_attempts:1,max_delay_ms:2},sleeper:{sleep:async()=>{}}}},new AbortController().signal));
    };
    const first=run(1000),second=run(1001);
    const rejected=await Promise.race([first.then(()=>{throw Error("Awaiting gate");},error=>error),second.then(()=>{throw Error("Awaiting gate");},error=>error)]);
    expect(rejected).toMatchObject({failure:{code:"CONFIG_INVALID"}});expect(paid).toBe(1);
    release();const outcomes=await Promise.allSettled([first,second]);
    expect(outcomes.filter(value=>value.status==="fulfilled")).toHaveLength(1);
    const final=await persistence.load() as {bindings:unknown[];reservations?:unknown[]};
    expect(final.bindings).toHaveLength(records.length+1);expect(final.reservations??[]).toEqual([]);
    expect(Buffer.byteLength(await readFile(path,"utf8"),"utf8")).toBeLessThanOrEqual(1_048_576);
  },30000);

  it("refuses binding document writes without the installed commit lease port", async () => {
    const original = '{"bindings":[],"schema_version":2}\n';
    const path = join(tasksRoot, "direct-media-bindings.json");
    await writeFile(path, original);
    const persistence = new FsDirectMediaTaskBindingPersistence(tasksRoot);

    await expect(persistence.update(() => ({ bindings: ["foreign"], schema_version: 2 })))
      .rejects.toMatchObject({ code: "STORAGE_FAILED" });
    expect(await readFile(path, "utf8")).toBe(original);
  });

  it("persists in the dedicated document without disturbing workflow bindings", async () => {
    const workflowPath = join(tasksRoot, "workflow-task-bindings.json");
    await writeFile(workflowPath, "workflow-owned\n", "utf8");
    const persistence = new FsDirectMediaTaskBindingPersistence(tasksRoot, storageContractCommitPort());

    await persistence.update(() => ({ bindings: [], schema_version: 1 }));

    await expect(persistence.load()).resolves.toEqual({
      bindings: [],
      schema_version: 1,
    });
    await expect(readFile(workflowPath, "utf8")).resolves.toBe("workflow-owned\n");
  });

  it("refuses lost commit admission and final synchronous authority without replacing the original", async () => {
    const path = join(tasksRoot, "direct-media-bindings.json");
    const original = '{"bindings":[],"schema_version":2}\n';
    await writeFile(path, original);
    for (const failure of ["admission", "final"] as const) {
      let verifications = 0;
      let assertions = 0;
      const port = storageContractCommitPort({
        verify: async () => { if (++verifications === 3 && failure === "admission") throw Error("lost_original_owner"); },
        assertActive: () => { if (++assertions === 3 && failure === "final") throw Error("lost_document_lease"); },
      });
      await expect(new FsDirectMediaTaskBindingPersistence(tasksRoot, port).update(() => ({ bindings: ["replacement"], schema_version: 2 })))
        .rejects.toMatchObject({ code: "STORAGE_FAILED" });
      expect(await readFile(path, "utf8")).toBe(original);
    }
  });

  it("rejects duplicate JSON keys before a binding store can observe overwritten data", async () => {
    await writeFile(
      join(tasksRoot, BINDINGS_FILE),
      '{"bindings":[],"schema_version":0,"schema_version":1}\n',
      "utf8",
    );

    const failure = new FsDirectMediaTaskBindingPersistence(tasksRoot, storageContractCommitPort()).load();

    await expect(failure).rejects.toMatchObject({ code: "STORAGE_FAILED" });
  });

  it("serializes updates across fresh instances without losing records", async () => {
    const rounds = Array.from({ length: 20 }, (_, index) => index);

    await Promise.all(rounds.map((index) =>
      new FsDirectMediaTaskBindingPersistence(tasksRoot, storageContractCommitPort()).update((current) => {
        const document = current as { bindings?: number[] } | undefined;
        return {
          bindings: [...(document?.bindings ?? []), index],
          schema_version: 1,
        };
      })
    ));

    await expect(new FsDirectMediaTaskBindingPersistence(tasksRoot, storageContractCommitPort()).load())
      .resolves.toEqual({ bindings: rounds, schema_version: 1 });
  });

  it("preserves 20 concurrent binding, transition, and observed completion rounds", async () => {
    const inputs = Array.from({ length: 20 }, (_, index) => bindInput(index));
    const createStore = () => new DefaultDirectMediaTaskBindingStore(
      new FsDirectMediaTaskBindingPersistence(tasksRoot, storageContractCommitPort()),
      { isDurable: async () => true },
    );

    const submitted = await Promise.all(inputs.map((input) => createStore().bind(input)));
    const polling = await Promise.all(submitted.map((record) => createStore().transition({
      expected_state: "submitted",
      identity: record.identity,
      next_state: "polling",
    })));
    await Promise.all(polling.map((record) => createStore().complete({
      expected_state: "polling",
      identity: record.identity,
      observation: {
        digest: "d".repeat(64),
        kind: "safe-failure",
        task_id: record.identity.task_id,
      },
    })));

    await expect(new FsDirectMediaTaskBindingPersistence(tasksRoot, storageContractCommitPort()).load())
      .resolves.toEqual({ bindings: [], schema_version: 2 });
  }, 45_000);

  it("rejects symlink replacement without exposing outside content", async () => {
    const persistence = new FsDirectMediaTaskBindingPersistence(tasksRoot, storageContractCommitPort());
    await persistence.update(() => ({ bindings: [], schema_version: 1 }));
    const path = join(tasksRoot, BINDINGS_FILE);
    const outside = join(tasksRoot, "outside.json");
    await writeFile(outside, "provider-secret-content", "utf8");
    await rm(path);
    await symlink(outside, path, "file");

    const failure = persistence.load();

    await expect(failure).rejects.toMatchObject({ code: "STORAGE_FAILED" });
    await expect(failure).rejects.not.toThrow("provider-secret-content");
  });
});
