import type {
  ModelDescriptor,
  ProviderConfigSnapshot,
  SafeProviderProfile,
} from "@onepix/model-ports";
import {
  createDirectMediaParameterValidator,
  createDirectMediaProtocolBinding,
  createDirectMediaTaskRecovery,
  createProviderConfigSnapshot,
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

function profile(selectedModel: ModelDescriptor): SafeProviderProfile {
  return {
    adapter: ADAPTER,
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
  };
}

function snapshot(selectedProfile: SafeProviderProfile): ProviderConfigSnapshot {
  return createProviderConfigSnapshot({
    defaults: {
      image: {
        model_id: selectedProfile.models[0]!.model_id,
        provider_id: selectedProfile.provider_id,
      },
    },
    profiles: [selectedProfile],
    revision: 7,
    schema_version: 3,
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
    require: async () => returned,
    transition: async () => returned,
  };
  return new UtilityDirectMediaRecoveryService({ bindings });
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
});
