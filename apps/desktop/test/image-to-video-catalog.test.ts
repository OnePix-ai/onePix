import { imageToVideoCapabilityEntrySchema } from "@onepix/contracts";
import type {
  ModelDescriptor,
  ProductionCapabilityV1,
  ProviderRegistrySnapshot,
  WorkflowDescriptor,
} from "@onepix/model-ports";
import {
  createProviderConfigSnapshot,
  createDashScopeBindings,
  createProfileFromTemplate,
  type RunningHubWorkflowBundle,
} from "@onepix/provider-adapters";
import { describe, expect, it } from "vitest";
import { ZodError } from "zod";

import {
  createImageToVideoCapabilityCatalog,
  isFirstFrameImageToVideoRoles,
} from "../src/utility/provider/image-to-video-catalog.js";
import type { UtilityWorkflowCatalog } from
  "../src/utility/provider/workflow-catalog.js";

const adapter = { id: "dashscope-media", version: "1.0.0" } as const;
const PROFILE_A = "provider_profile_01j00000000000000000000000";
const PROFILE_B = "provider_profile_01j00000000000000000000001";
const i2vModel: ModelDescriptor = {
  adapter,
  capabilities: ["video"],
  input_modalities: ["text", "image", "video", "audio"],
  model_id: "wan2.7-i2v-2026-04-25",
  output_modalities: ["video"],
  parameter_schema: {},
  provider_id: "dashscope",
  verified: true,
  version: "2026-04-25",
};
const r2vModel: ModelDescriptor = {
  ...i2vModel,
  model_id: "wan2.7-r2v-2026-06-12",
  version: "2026-06-12",
};
const workflow: WorkflowDescriptor = {
  adapter: { id: "runninghub", version: "1.0.0" },
  capabilities: ["video"],
  digest: "a".repeat(64),
  display_name: "I2V LTX2",
  model_id: "workflow-runtime",
  parameter_schema: {},
  provider_id: "runninghub",
  supports_cancel: false,
  version: "1.0.0",
  workflow_id: "i2v-ltx2",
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
    models: [i2vModel, r2vModel],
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
      input_field: "image",
      media_kind: "image",
      node_id: "1",
      parameter: "image",
      required: true,
      source: "resource",
    },
    {
      input_field: "prompt",
      node_id: "2",
      parameter: "prompt",
      required: true,
      source: "parameter",
    },
  ],
  kind: "runninghub",
  outputs: [{ media_kind: "video", node_id: "3", output: "video" }],
  provider_digest: "b".repeat(64),
  remote_workflow_ref: "123456",
  source_sha256: "c".repeat(64),
  source_workflow_digest: "d".repeat(64),
};

function registry(): ProviderRegistrySnapshot {
  const unsupported = () => { throw new Error("unused"); };
  const value: ProviderRegistrySnapshot = {
    catalog: [
      { alias: "Production", model: r2vModel, profile_id: PROFILE_A },
      { alias: "Production", model: i2vModel, profile_id: PROFILE_A },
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
      return selection.model_id === i2vModel.model_id
        ? Object.freeze(["first_frame", "last_frame", "driving_audio"])
        : Object.freeze([
            "first_frame",
            "reference_image",
            "reference_video",
            "reference_audio",
          ]);
    },
    workflow_catalog: [{
      alias: "runninghub",
      profile_id: PROFILE_B,
      workflow,
    }],
  };
  return value;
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

describe("Image-to-Video capability catalog", () => {
  it.each([["cn-beijing",true],["ap-southeast-1",true],["us-east-1",false]] as const)(
    "advertises Wan 3 file and link roles independently of regional uploads in %s", (region, local) => {
      const model = {...i2vModel,model_id:"wan3.0-video-prime"};
      const value = registry();
      const scoped: ProviderRegistrySnapshot = {
        ...value, catalog:[{alias:"Bailian",model,profile_id:PROFILE_A}],
        snapshot:{...snapshot,profiles:[{...snapshot.profiles[0]!,endpoint:{kind:"https",origin:`https://ws-prod.${region}.maas.aliyuncs.com`,proxy:null}}]},
        videoInputRoles:()=>["first_frame","last_frame","reference_image","reference_video","reference_audio"],
      };
      expect(createImageToVideoCapabilityCatalog(scoped)[0]).toMatchObject({
        media_roles:["first_frame","last_frame","reference_image","reference_video","reference_audio","file","link"],
        local_audio_upload:local,local_video_upload:local,
      });
      expect(createImageToVideoCapabilityCatalog(scoped,undefined,true)[0]).toMatchObject({
        local_audio_upload:local,local_video_upload:true,local_video_max_bytes:100*1024*1024,
      });
    },
  );
  it("exposes the reviewed Beijing partner controls to the motion form and CLI", () => {
    const profile = createProfileFromTemplate({alias:"Bailian", template_id:"dashscope-media",profile_id:PROFILE_A});
    const models = profile.models.filter(m=>m.capabilities.includes("video") && m.model_id.includes("/"));
    const bindings = createDashScopeBindings({...profile,models});
    const scoped: ProviderRegistrySnapshot = {
      ...registry(), catalog:models.map(model=>({alias:profile.alias,model,profile_id:PROFILE_A})),
      snapshot:{...snapshot,profiles:[{...profile,endpoint:{kind:"https",origin:"https://ws-prod.cn-beijing.maas.aliyuncs.com",proxy:null}}]},
      videoInputRoles:selection=>bindings.find(b=>b.protocol.model_id===selection.model_id)!.protocol.input_roles,
    };
    const entries=createImageToVideoCapabilityCatalog(scoped);
    expect(entries).toHaveLength(11);
    const find=(id:string)=>entries.find(e=>e.selection.model_id===id);
    expect(find("MiniMax/MiniMax-H3")).toMatchObject({local_video_upload:true,local_audio_upload:true,
      parameter_options:{resolution:["768P","2K"],duration:[4,5,6,7,8,9,10,11,12,13,14,15]}});
    expect(find("pixverse/pixverse-v7-t2v")).toMatchObject({media_roles:[],local_video_upload:false});
    expect(find("kling/kling-v4-video-generation")?.media_roles).toContain("middle_frame");
  });
  it("retains two same-provider aliases and profile identities", () => {
    const value = registry();
    const configured = {
      ...value,
      catalog: [
        { alias: "Production", model: i2vModel, profile_id: PROFILE_A },
        { alias: "Staging", model: i2vModel, profile_id: PROFILE_B },
      ],
      snapshot: {
        ...snapshot,
        profiles: [
          snapshot.profiles[0]!,
          { ...snapshot.profiles[0]!, alias: "Staging", profile_id: PROFILE_B },
        ],
      },
      workflow_catalog: [],
    } satisfies ProviderRegistrySnapshot;

    expect(createImageToVideoCapabilityCatalog(configured)).toEqual([
      {
        display_name: "wan2.7-i2v-2026-04-25 (Production)",
        selection: {
          model_id: i2vModel.model_id,
          profile_id: PROFILE_A,
          provider_id: i2vModel.provider_id,
        },
        source: "direct",
      },
      {
        display_name: "wan2.7-i2v-2026-04-25 (Staging)",
        selection: {
          model_id: i2vModel.model_id,
          profile_id: PROFILE_B,
          provider_id: i2vModel.provider_id,
        },
        source: "direct",
      },
    ]);
  });

  it("keeps direct first-frame models, role-aware reference models and canonical ready workflows", () => {
    const catalog = createImageToVideoCapabilityCatalog(
      registry(),
      workflowCatalog(),
    );

    expect(catalog).toEqual([
      {
        display_name:
          "wan2.7-i2v-2026-04-25 (Production)",
        selection: {
          model_id: "wan2.7-i2v-2026-04-25",
          profile_id: PROFILE_A,
          provider_id: "dashscope",
        },
        source: "direct",
      },
      {
        display_name: "wan2.7-r2v-2026-06-12 (Production)", selection: { model_id:r2vModel.model_id,profile_id:PROFILE_A,provider_id:"dashscope" },
        source:"direct", local_video_upload:false, parameter_options:{}, media_roles:["first_frame","reference_image","reference_video","reference_audio"],
      },
      {
        display_name: "I2V LTX2 (runninghub)",
        selection: {
          model_id: "workflow-runtime",
          profile_id: PROFILE_B,
          provider_id: "runninghub",
          workflow_id: "i2v-ltx2",
        },
        source: "workflow",
      },
    ]);
    expect(Object.isFrozen(catalog)).toBe(true);
    expect(Object.isFrozen(catalog[0])).toBe(true);
  });

  it("restricts first-frame routes and rejects non-canonical workflow bundles", () => {
    expect(isFirstFrameImageToVideoRoles([
      "first_frame",
      "last_frame",
      "driving_audio",
    ])).toBe(true);
    expect(isFirstFrameImageToVideoRoles([
      "first_frame",
      "reference_image",
    ])).toBe(false);
    expect(isFirstFrameImageToVideoRoles(["reference_image"])).toBe(false);

    const extraOutput = {
      ...mapping,
      outputs: [
        ...mapping.outputs,
        { media_kind: "image" as const, node_id: "4", output: "preview" },
      ],
    };
    expect(createImageToVideoCapabilityCatalog(
      registry(),
      workflowCatalog([extraOutput]),
    )).toEqual([
      expect.objectContaining({ source: "direct",selection:expect.objectContaining({model_id:i2vModel.model_id}) }),
      expect.objectContaining({ source: "direct",selection:expect.objectContaining({model_id:r2vModel.model_id}) }),
    ]);
  });

  it("admits a model with reference roles when it declares a single-first-frame 720p landscape route", () => {
    const value = registry();
    const firstFrame = {
      role: "first_frame" as const, min: 1, max: 1, media_types: ["image/png"],
      max_bytes: 16_777_216, streaming: false,
    };
    const route = {
      id: "video-720p-landscape", subjects: ["scene" as const], inputs: [firstFrame],
      output_sizes: [{ width: 1280, height: 720 }], max_total_bytes: 16_777_216,
      reference_derivation: false, lip_sync: "none" as const, duration_seconds: [8],
    };
    const modelsWithRoute = (routes: ProductionCapabilityV1["routes"]) => createImageToVideoCapabilityCatalog({
      ...value,
      videoInputRoles: selection => selection.model_id === r2vModel.model_id ? ["first_frame","reference_image"] : value.videoInputRoles(selection),
      productionCapabilities(selection) {
        if (selection.model_id !== r2vModel.model_id) return undefined;
        return {
          schema_version: 1, mapping_version: "production-routes-1", capability: "video",
          adapter, model_id: r2vModel.model_id, model_version: r2vModel.version, routes,
        };
      },
    }).map(({ selection }) => selection.model_id);

    expect(modelsWithRoute([route])).toContain(r2vModel.model_id);
    expect(modelsWithRoute([{ ...route, output_sizes: [{ width: 720, height: 1280 }] }]))
      .not.toContain(r2vModel.model_id);
    expect(modelsWithRoute([{
      ...route, inputs: [firstFrame, { ...firstFrame, role: "reference_image" }],
    }])).not.toContain(r2vModel.model_id);
  });

  it("rejects source and workflow identity mismatches at the shared boundary", () => {
    const direct = {
      display_name: "Direct",
      selection: {
        model_id: "model",
        profile_id: PROFILE_A,
        provider_id: "provider",
      },
      source: "direct" as const,
    };

    expect(imageToVideoCapabilityEntrySchema.parse(direct)).toEqual(direct);
    for (const value of [
      {
        ...direct,
        selection: { ...direct.selection, workflow_id: "i2v-workflow" },
      },
      { ...direct, source: "workflow" },
      { ...direct, endpoint: "https://secret.example" },
      {
        ...direct,
        display_name: "https://private.example/models?token=secret",
      },
      { ...direct, display_name: "/private/provider/model" },
      { ...direct, display_name: "Model\nAuthorization: bearer-secret" },
    ]) {
      expect(() => imageToVideoCapabilityEntrySchema.parse(value)).toThrow(
        ZodError,
      );
    }
  });
});

it("offers local clips only on native or enabled temporary upload routes and exposes native parameter values", () => {
  const value = registry();
  const model = {...r2vModel, parameter_schema:{properties:{duration:{type:"integer",minimum:2,maximum:5},
    ratio:{enum:["16:9","9:16"]},resolution:{enum:["720P","1080P"]}}}};
  const configured = {...value,catalog:[{alias:"Production",model,profile_id:PROFILE_A}]};
  const route = (enabled:boolean) => createImageToVideoCapabilityCatalog(configured,undefined,enabled)[0];
  expect(route(false)).toMatchObject({local_video_upload:false,parameter_options:{duration:[2,3,4,5],ratio:["16:9","9:16"],resolution:["720P","1080P"]}});
  expect(route(true)).toMatchObject({local_video_upload:true,local_video_max_bytes:100*1024*1024});
});
