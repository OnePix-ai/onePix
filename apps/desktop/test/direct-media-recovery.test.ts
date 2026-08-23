import type {
  ModelDescriptor,
  ProviderConfigSnapshot,
  SafeProviderProfileV4,
} from "@onepix/model-ports";
import {
  createDirectMediaParameterValidator,
  createDirectMediaProtocolBinding,
  createDirectMediaTaskRecovery,
  createProviderConfigSnapshot,
  transitionDirectMediaTaskRecovery,
  type DirectMediaTaskBindingStore,
  type DirectMediaTaskIdentity,
  type DirectMediaTaskRecovery,
} from "@onepix/provider-adapters";
import { describe, expect, it } from "vitest";

import { UtilityDirectMediaRecoveryService } from "../src/utility/provider/direct-media-recovery.js";

const ADAPTER = { id: "dashscope-media", version: "1.0.0" } as const;
const CREDENTIAL_REF = "credential_01j00000000000000000000000" as const;
const PROFILE_ID = "provider_profile_01j00000000000000000000000" as const;
const TASK_ID = "task_direct_media_recovery" as const;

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
    alias: "Retired DashScope",
    config: {},
    credential_kind: "bearer",
    credential_ref: CREDENTIAL_REF,
    display_name: "Retired DashScope",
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

function recovery(): DirectMediaTaskRecovery {
  const selectedModel = model();
  const selectedProfile = profile(selectedModel);
  return createDirectMediaTaskRecovery({
    credential_ref: CREDENTIAL_REF,
    external_task_ref: "dashscope/task-recovery",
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
    task_id: TASK_ID,
  });
}

function service(returned: DirectMediaTaskRecovery): UtilityDirectMediaRecoveryService {
  const bindings: DirectMediaTaskBindingStore = {
    bind: async () => returned,
    complete: async () => returned,
    findRecoverableByTaskSnapshot: async () => Object.freeze([returned]),
    require: async () => returned,
    transition: async () => returned,
  };
  return new UtilityDirectMediaRecoveryService({ bindings });
}

function discoveryService(
  returned: readonly DirectMediaTaskRecovery[],
): UtilityDirectMediaRecoveryService {
  return new UtilityDirectMediaRecoveryService({
    bindings: {
      findRecoverableByTaskSnapshot: async () => returned,
      require: async () => {
        throw new Error("exact recovery must not be used for discovery");
      },
    },
  });
}

function retiredSnapshot(): ProviderConfigSnapshot {
  const selectedModel = model();
  return snapshot(profile(selectedModel));
}

function klingRecovery(
  operation?: "kling-text-video" | "kling-image-video",
): DirectMediaTaskRecovery {
  const adapter = { id: "kling-video", version: "1.0.0" } as const;
  const selectedModel: ModelDescriptor = {
    adapter,
    capabilities: ["video"],
    input_modalities: ["text", "image"],
    model_id: "kling-v2-6",
    output_modalities: ["video"],
    parameter_schema: createDirectMediaParameterValidator({}).parameter_schema,
    provider_id: "kling",
    verified: true,
    version: "2.6",
  };
  const selectedProfile = profile(selectedModel);
  const klingProfile: SafeProviderProfileV4 = {
    ...selectedProfile,
    adapter,
    alias: "Retired Kling",
    display_name: "Retired Kling",
    models: [selectedModel],
    provider_id: "kling",
    result_origins: ["https://storage.klingai.com"],
    template_id: "kling-video",
  };
  const oldSnapshot = createProviderConfigSnapshot({
    defaults: {
      video: {
        model_id: selectedModel.model_id,
        profile_id: klingProfile.profile_id,
        provider_id: "kling",
      },
    },
    profiles: [klingProfile],
    revision: 4,
    agent_defaults: {},
    schema_version: 5,
  });
  return createDirectMediaTaskRecovery({
    credential_ref: CREDENTIAL_REF,
    external_task_ref: "kling/task-recovery",
    model: selectedModel,
    ...(operation === undefined ? {} : { operation }),
    profile: klingProfile,
    protocol: createDirectMediaProtocolBinding({
      adapter,
      capability: "video",
      input_roles: operation === "kling-image-video" ? ["first_frame"] : [],
      model_id: selectedModel.model_id,
      model_version: selectedModel.version,
      operation: operation ?? "kling-text-video",
      output_policy: "kling-managed",
      protocol: "kling-video-2.6-async",
      provider_id: "kling",
      submission: "async-task",
      supports_cancel: true,
      version: "1.0.0",
    }),
    snapshot: oldSnapshot,
    task_id: TASK_ID,
  });
}

describe("UtilityDirectMediaRecoveryService", () => {
  it("returns the exact retired recovery envelope without current settings", async () => {
    const stored = recovery();

    const result = await service(stored).recover(stored.identity);

    expect(result).toBe(stored);
    expect(result.profile.value.display_name).toBe("Retired DashScope");
    expect(result.credential_ref).toBe(CREDENTIAL_REF);
  });

  it("rejects a store result that does not match the full requested identity", async () => {
    const stored = recovery();
    const crossTask: DirectMediaTaskIdentity = {
      ...stored.identity,
      task_id: "task_direct_media_other",
    };

    await expect(service(stored).recover(crossTask)).rejects.toThrow(
      "Direct media recovery failed",
    );
  });

  it("rejects missing credential references and tampered recovery data generically", async () => {
    const stored = recovery();
    const tampered = structuredClone(stored) as unknown as Record<string, unknown>;
    delete tampered.credential_ref;

    const bindings = {
      require: async () => tampered as unknown as DirectMediaTaskRecovery,
    } as Pick<DirectMediaTaskBindingStore, "require">;
    const recoveryService = new UtilityDirectMediaRecoveryService({ bindings });

    const failure = recoveryService.recover(stored.identity);
    await expect(failure).rejects.toThrow("Direct media recovery failed");
    await expect(failure).rejects.not.toThrow(CREDENTIAL_REF);
  });

  it("discovers zero, one, or duplicate recoveries without selecting ambiguously", async () => {
    const stored = recovery();
    const oldSnapshot = retiredSnapshot();
    const second = createDirectMediaTaskRecovery({
      credential_ref: stored.credential_ref,
      external_task_ref: "dashscope/task-recovery-duplicate",
      model: stored.model.value,
      profile: stored.profile.value,
      protocol: stored.protocol,
      snapshot: oldSnapshot,
      task_id: TASK_ID,
    });

    await expect(discoveryService([]).discoverForTaskSnapshot({
      snapshot: oldSnapshot,
      task_id: TASK_ID,
    })).resolves.toBeUndefined();
    await expect(discoveryService([stored]).discoverForTaskSnapshot({
      snapshot: oldSnapshot,
      task_id: TASK_ID,
    })).resolves.toBe(stored);
    await expect(discoveryService([stored, second]).discoverForTaskSnapshot({
      snapshot: oldSnapshot,
      task_id: TASK_ID,
    })).rejects.toThrow("Direct media recovery failed");
  });

  it("rejects detached and cross-snapshot candidates", async () => {
    const stored = recovery();
    const detached = transitionDirectMediaTaskRecovery(stored, {
      expected_state: "submitted",
      identity: stored.identity,
      next_state: "detached",
    });
    const otherModel = model();
    const otherProfile = profile(otherModel);
    const otherSnapshot = createProviderConfigSnapshot({
      defaults: {
        image: {
          model_id: otherModel.model_id,
          profile_id: otherProfile.profile_id,
          provider_id: "dashscope",
        },
      },
      profiles: [{ ...otherProfile, display_name: "Different snapshot" }],
      revision: 8,
      agent_defaults: {},
      schema_version: 5,
    });

    for (const [candidate, oldSnapshot] of [
      [detached, retiredSnapshot()],
      [stored, otherSnapshot],
    ] as const) {
      await expect(discoveryService([candidate]).discoverForTaskSnapshot({
        snapshot: oldSnapshot,
        task_id: TASK_ID,
      })).rejects.toThrow("Direct media recovery failed");
    }
  });

  it("cross-validates the persisted profile, model, protocol, and credential", async () => {
    const stored = recovery();
    const candidates: DirectMediaTaskRecovery[] = [];
    for (const mutate of [
      (value: Record<string, unknown>) => {
        (value.profile as { value: { display_name: string } }).value.display_name = "Drift";
      },
      (value: Record<string, unknown>) => {
        (value.model as { value: { version: string } }).value.version = "2027-01-01";
      },
      (value: Record<string, unknown>) => {
        (value.protocol as { operation: string }).operation = "dashscope-video";
      },
      (value: Record<string, unknown>) => {
        value.credential_ref = "credential_01j00000000000000000000001";
      },
    ]) {
      const candidate = structuredClone(stored) as unknown as Record<string, unknown>;
      mutate(candidate);
      candidates.push(candidate as unknown as DirectMediaTaskRecovery);
    }

    for (const candidate of candidates) {
      await expect(discoveryService([candidate]).discoverForTaskSnapshot({
        snapshot: retiredSnapshot(),
        task_id: TASK_ID,
      })).rejects.toThrow("Direct media recovery failed");
    }
  });

  it("requires exact persisted operation for Kling recovery", async () => {
    const missing = klingRecovery();
    const exact = klingRecovery("kling-text-video");
    const opposite = structuredClone(exact) as unknown as {
      operation: "kling-image-video";
    };
    opposite.operation = "kling-image-video";
    const oldSnapshot = createProviderConfigSnapshot({
      defaults: {
        video: {
          model_id: exact.model.value.model_id,
          profile_id: exact.profile.value.profile_id,
          provider_id: exact.profile.value.provider_id,
        },
      },
      profiles: [exact.profile.value],
      revision: 4,
      agent_defaults: {},
      schema_version: 5,
    });

    await expect(discoveryService([missing]).discoverForTaskSnapshot({
      snapshot: oldSnapshot,
      task_id: TASK_ID,
    })).rejects.toThrow("Direct media recovery failed");
    await expect(discoveryService([exact]).discoverForTaskSnapshot({
      snapshot: oldSnapshot,
      task_id: TASK_ID,
    })).resolves.toBe(exact);
    await expect(discoveryService([
      opposite as unknown as DirectMediaTaskRecovery,
    ]).discoverForTaskSnapshot({
      snapshot: oldSnapshot,
      task_id: TASK_ID,
    })).rejects.toThrow("Direct media recovery failed");
  });

  it("rejects accessor, proxy, and symbol-bearing store results without invoking getters", async () => {
    const stored = recovery();
    let getterCalls = 0;
    const accessor = structuredClone(stored) as object;
    Object.defineProperty(accessor, "state", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return "submitted";
      },
    });
    const symbolRecord = Object.assign(structuredClone(stored), {
      [Symbol("hidden")]: true,
    });

    for (const candidate of [
      accessor,
      new Proxy(structuredClone(stored), {}),
      symbolRecord,
    ]) {
      await expect(discoveryService([
        candidate as DirectMediaTaskRecovery,
      ]).discoverForTaskSnapshot({
        snapshot: retiredSnapshot(),
        task_id: TASK_ID,
      })).rejects.toThrow("Direct media recovery failed");
    }
    expect(getterCalls).toBe(0);
  });
});
