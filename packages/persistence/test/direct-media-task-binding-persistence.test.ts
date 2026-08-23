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
  createDirectMediaProtocolBinding,
  createProviderConfigSnapshot,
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
    schema_version: 5,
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

  it("persists in the dedicated document without disturbing workflow bindings", async () => {
    const workflowPath = join(tasksRoot, "workflow-task-bindings.json");
    await writeFile(workflowPath, "workflow-owned\n", "utf8");
    const persistence = new FsDirectMediaTaskBindingPersistence(tasksRoot);

    await persistence.update(() => ({ bindings: [], schema_version: 1 }));

    await expect(persistence.load()).resolves.toEqual({
      bindings: [],
      schema_version: 1,
    });
    await expect(readFile(workflowPath, "utf8")).resolves.toBe("workflow-owned\n");
  });

  it("rejects duplicate JSON keys before a binding store can observe overwritten data", async () => {
    await writeFile(
      join(tasksRoot, BINDINGS_FILE),
      '{"bindings":[],"schema_version":0,"schema_version":1}\n',
      "utf8",
    );

    const failure = new FsDirectMediaTaskBindingPersistence(tasksRoot).load();

    await expect(failure).rejects.toMatchObject({ code: "STORAGE_FAILED" });
  });

  it("serializes updates across fresh instances without losing records", async () => {
    const rounds = Array.from({ length: 20 }, (_, index) => index);

    await Promise.all(rounds.map((index) =>
      new FsDirectMediaTaskBindingPersistence(tasksRoot).update((current) => {
        const document = current as { bindings?: number[] } | undefined;
        return {
          bindings: [...(document?.bindings ?? []), index],
          schema_version: 1,
        };
      })
    ));

    await expect(new FsDirectMediaTaskBindingPersistence(tasksRoot).load())
      .resolves.toEqual({ bindings: rounds, schema_version: 1 });
  });

  it("preserves 20 concurrent binding, transition, and observed completion rounds", async () => {
    const inputs = Array.from({ length: 20 }, (_, index) => bindInput(index));
    const createStore = () => new DefaultDirectMediaTaskBindingStore(
      new FsDirectMediaTaskBindingPersistence(tasksRoot),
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

    await expect(new FsDirectMediaTaskBindingPersistence(tasksRoot).load())
      .resolves.toEqual({ bindings: [], schema_version: 2 });
  }, 15_000);

  it("rejects symlink replacement without exposing outside content", async () => {
    const persistence = new FsDirectMediaTaskBindingPersistence(tasksRoot);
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
