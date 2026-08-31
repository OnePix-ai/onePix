import { actionTransferCapabilityEntrySchema } from "@onepix/contracts";
import type {
  ModelDescriptor,
  ProviderRegistrySnapshot,
  WorkflowDescriptor,
} from "@onepix/model-ports";
import {
  createProviderConfigSnapshot,
  type RunningHubWorkflowBundle,
} from "@onepix/provider-adapters";
import { describe, expect, it } from "vitest";
import { ZodError } from "zod";

import {
  createActionTransferCapabilityCatalog,
  createActionTransferCapabilityRecords,
  isActionTransferRoles,
  parseActionTransferDurationPolicy,
  providerDurationSeconds,
} from "../src/utility/provider/action-transfer-catalog.js";
import type { UtilityWorkflowCatalog } from
  "../src/utility/provider/workflow-catalog.js";

const adapter = { id: "dashscope-media", version: "1.0.0" } as const;
const PROFILE_A = "provider_profile_01j00000000000000000000000";
const PROFILE_B = "provider_profile_01j00000000000000000000001";
const durationSchema = {
  additionalProperties: false,
  properties: {
    duration: { default: 0, enum: [0, 2, 3, 4, 5, 6, 7, 8, 9, 10] },
  },
  type: "object",
};
const actionModel: ModelDescriptor = {
  adapter,
  capabilities: ["video"],
  input_modalities: ["text", "image", "video", "audio"],
  model_id: "wan2.7-videoedit",
  output_modalities: ["video"],
  parameter_schema: durationSchema,
  provider_id: "dashscope",
  verified: true,
  version: "2026-01-01",
};
const i2vModel: ModelDescriptor = {
  ...actionModel,
  model_id: "wan2.7-i2v-2026-04-25",
  version: "2026-04-25",
};
const workflow: WorkflowDescriptor = {
  adapter: { id: "runninghub", version: "1.0.0" },
  capabilities: ["video"],
  digest: "a".repeat(64),
  display_name: "AF Scail",
  model_id: "workflow-runtime",
  parameter_schema: {},
  provider_id: "runninghub",
  supports_cancel: false,
  version: "1.0.0",
  workflow_id: "af-scail",
};

const snapshot = createProviderConfigSnapshot({
  defaults: {},
  profiles: [{
    adapter,
    alias: "Production",
    config: {},
    credential_kind: "bearer",
    credential_ref: "credential_01j00000000000000000000000",
    display_name: "DashScope Direct Media",
    enabled: true,
    endpoint: {
      kind: "https",
      origin: "https://dashscope.aliyuncs.com",
      proxy: null,
    },
    limits: {
      concurrency: 1,
      connect_timeout_ms: 1_000,
      first_byte_timeout_ms: 1_000,
      idle_timeout_ms: 1_000,
      max_attempts: 1,
      retry_base_delay_ms: 1,
      retry_max_delay_ms: 1,
      total_timeout_ms: 1_000,
    },
    models: [actionModel, i2vModel],
    profile_id: "provider_profile_01j00000000000000000000000",
    provider_id: "dashscope",
    result_origins: ["https://dashscope-result.example"],
    template_id: "dashscope-media",
    template_version: 1,
  }],
  revision: 1,
  agent_defaults: {},
  schema_version: 6,
});

const mapping: RunningHubWorkflowBundle = {
  descriptor: workflow,
  inputs: [
    {
      input_field: "video",
      media_kind: "video",
      node_id: "1",
      parameter: "video",
      required: true,
      source: "resource",
    },
    {
      input_field: "image",
      media_kind: "image",
      node_id: "2",
      parameter: "image",
      required: true,
      source: "resource",
    },
    {
      input_field: "prompt",
      node_id: "3",
      parameter: "prompt",
      required: true,
      source: "parameter",
    },
    {
      input_field: "second",
      node_id: "4",
      parameter: "second",
      required: true,
      source: "parameter",
    },
  ],
  kind: "runninghub",
  outputs: [{ media_kind: "video", node_id: "5", output: "video" }],
  provider_digest: "b".repeat(64),
  remote_workflow_ref: "123456",
  source_sha256: "c".repeat(64),
  source_workflow_digest: "d".repeat(64),
};

function registry(options: {
  actionRoles?: readonly ("first_clip" | "reference_image" | "reference_video")[];
  catalog?: ProviderRegistrySnapshot["catalog"];
  workflows?: ProviderRegistrySnapshot["workflow_catalog"];
} = {}): ProviderRegistrySnapshot {
  const unsupported = () => { throw new Error("unused"); };
  return {
    catalog: options.catalog ?? [
      { alias: "Production", model: i2vModel, profile_id: PROFILE_A },
      { alias: "Production", model: actionModel, profile_id: PROFILE_A },
    ],
    defaults: {},
    resolveImage: unsupported,
    resolveSpeech: unsupported,
    resolveTranscription: unsupported,
    resolveText: unsupported,
    resolveVideo: unsupported,
    resolveVision: unsupported,
    resolveWorkflow: unsupported,
    retain: unsupported,
    snapshot,
    snapshot_id: snapshot.snapshot_id,
    videoInputRoles(selection) {
      return selection.model_id === actionModel.model_id
        ? Object.freeze(options.actionRoles ?? ["first_clip", "reference_image"])
        : Object.freeze(["reference_image"]);
    },
    workflow_catalog: options.workflows ?? [{
      alias: "runninghub",
      profile_id: PROFILE_B,
      workflow,
    }],
  };
}

function workflowCatalog(
  runningHubMappings: readonly RunningHubWorkflowBundle[] = [mapping],
): UtilityWorkflowCatalog {
  return {
    comfyUiBundles: [],
    entries: [],
    runningHubMappings,
    runningHubSources: [],
  };
}

describe("Action Transfer capability catalog", () => {
  it("retains two same-provider aliases and profile identities", () => {
    const value = registry({ catalog: [] });
    const configured = {
      ...value,
      catalog: [
        { alias: "Production", model: actionModel, profile_id: PROFILE_A },
        { alias: "Staging", model: actionModel, profile_id: PROFILE_B },
      ],
      snapshot: {
        ...snapshot,
        profiles: [
          snapshot.profiles[0]!,
          { ...snapshot.profiles[0]!, alias: "Staging", profile_id: PROFILE_B },
        ],
      },
    } satisfies ProviderRegistrySnapshot;

    expect(createActionTransferCapabilityCatalog(configured)).toEqual([
      {
        display_name: "wan2.7-videoedit (Production)",
        selection: {
          model_id: actionModel.model_id,
          profile_id: PROFILE_A,
          provider_id: actionModel.provider_id,
        },
        source: "direct",
      },
      {
        display_name: "wan2.7-videoedit (Staging)",
        selection: {
          model_id: actionModel.model_id,
          profile_id: PROFILE_B,
          provider_id: actionModel.provider_id,
        },
        source: "direct",
      },
    ]);
  });

  it("keeps exact direct roles and canonical ready workflows", () => {
    const catalog = createActionTransferCapabilityCatalog(
      registry(),
      workflowCatalog(),
    );

    expect(catalog).toEqual([
      {
        display_name: "wan2.7-videoedit (Production)",
        selection: {
          model_id: "wan2.7-videoedit",
          profile_id: PROFILE_A,
          provider_id: "dashscope",
        },
        source: "direct",
      },
      {
        display_name: "AF Scail (runninghub)",
        selection: {
          model_id: "workflow-runtime",
          profile_id: PROFILE_B,
          provider_id: "runninghub",
          workflow_id: "af-scail",
        },
        source: "workflow",
      },
    ]);
    expect(Object.isFrozen(catalog)).toBe(true);
    expect(Object.isFrozen(catalog[0])).toBe(true);

    const records = createActionTransferCapabilityRecords(
      registry(),
      workflowCatalog(),
    );
    expect(records[0]?.duration_policy).toEqual({
      kind: "enum",
      values: [2, 3, 4, 5, 6, 7, 8, 9, 10],
    });
    expect(records[1]?.duration_policy).toBeNull();
  });

  it("requires exact roles and rejects non-canonical workflow mappings", () => {
    expect(isActionTransferRoles(["first_clip", "reference_image"])).toBe(true);
    expect(isActionTransferRoles(["reference_image", "first_clip"])).toBe(true);
    expect(isActionTransferRoles(["first_clip"])).toBe(false);
    expect(isActionTransferRoles(["first_clip", "reference_image", "reference_video"]))
      .toBe(false);

    expect(createActionTransferCapabilityCatalog(
      registry({ actionRoles: ["first_clip", "reference_image", "reference_video"] }),
      workflowCatalog([{ ...mapping, outputs: [] }]),
    )).toEqual([]);

    const optionalVideo = {
      ...mapping,
      inputs: mapping.inputs.map((input) =>
        input.parameter === "video" ? { ...input, required: false } : input
      ),
    };
    expect(createActionTransferCapabilityCatalog(
      registry({ catalog: [] }),
      workflowCatalog([optionalVideo]),
    )).toEqual([]);
  });

  it("parses only deterministic positive whole-second duration policies", () => {
    const enumPolicy = parseActionTransferDurationPolicy(durationSchema);
    expect(enumPolicy).toEqual({
      kind: "enum",
      values: [2, 3, 4, 5, 6, 7, 8, 9, 10],
    });
    expect(providerDurationSeconds(enumPolicy!, 1)).toBe(2);
    expect(providerDurationSeconds(enumPolicy!, 6)).toBe(6);
    expect(providerDurationSeconds(enumPolicy!, 30)).toBe(10);
    expect(providerDurationSeconds({ kind: "enum", values: [2, 4] }, 3)).toBe(2);
    expect(providerDurationSeconds({
      kind: "integer",
      maximum: 15,
      minimum: 3,
    }, 1)).toBe(3);
    expect(providerDurationSeconds({
      kind: "integer",
      maximum: 15,
      minimum: 3,
    }, 30)).toBe(15);

    for (const schema of [
      {},
      { properties: {} },
      { properties: { duration: { enum: [0] } } },
      { properties: { duration: { enum: [0, 2.5, 5] } } },
      { properties: { duration: { maximum: 10, minimum: 0, type: "integer" } } },
      { properties: { duration: { maximum: 2, minimum: 10, type: "integer" } } },
      { properties: { duration: { maximum: 10, minimum: 2, type: "number" } } },
    ]) {
      expect(parseActionTransferDurationPolicy(schema)).toBeUndefined();
    }
    for (const seconds of [0, 31, 2.5, Number.NaN]) {
      expect(() => providerDurationSeconds(enumPolicy!, seconds)).toThrow(TypeError);
    }
  });

  it("rejects source mismatches and unsafe Renderer fields", () => {
    const direct = {
      display_name: "Direct Action Transfer",
      selection: {
        model_id: "model",
        profile_id: PROFILE_A,
        provider_id: "provider",
      },
      source: "direct" as const,
    };

    expect(actionTransferCapabilityEntrySchema.parse(direct)).toEqual(direct);
    for (const value of [
      {
        ...direct,
        selection: { ...direct.selection, workflow_id: "af-workflow" },
      },
      { ...direct, source: "workflow" },
      { ...direct, endpoint: "https://secret.example" },
      { ...direct, display_name: "https://private.example?token=secret" },
      { ...direct, display_name: "/private/provider/model" },
      { ...direct, display_name: "Model\nAuthorization: bearer-secret" },
    ]) {
      expect(() => actionTransferCapabilityEntrySchema.parse(value)).toThrow(
        ZodError,
      );
    }
  });
});
