import {resourceDescriptor, taskResourceApi} from "./task-resource-fixtures.js";
// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  createActionTransferInput,
  createAssetBasedInput,
  createDigitalHumanInput,
  createImageToVideoInput,
  createStandardInput,
} from "@onepix/application";
import {
  batchActivitySchema,

  historyPageSchema,


  taskSessionActivityEventSchema,
  taskSessionDetailViewSchema,
  taskSessionSummaryViewSchema,
  workspaceGrantViewSchema,
  templateSummarySchema,
  type RendererCapabilityCatalog,
  type UpdateStatusV1,
} from "@onepix/contracts";
import {
  playbackRefSchema,
  previewRefSchema,
  resourceRefSchema,

  templateBundleRefSchema,
  type ResourceRef,
} from "@onepix/domain";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { pasteDraft } from "./renderer/composer-input.js";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type {
  BatchActivity,
  OnePixApi,
  TaskEvent,
} from "../src/preload/api.js";
import { createBatchInput } from "../src/renderer/src/features/tasks/batch-create-request.js";

const testDirectory = dirname(fileURLToPath(import.meta.url));
const rendererDirectory = join(testDirectory, "../src/renderer/src");
const appCss = readFileSync(join(rendererDirectory, "app.css"), "utf8");
const composerCss = readFileSync(join(rendererDirectory, "features/tasks/composer.css"), "utf8");
const quickCreateSource = readFileSync(
  join(rendererDirectory, "features/tasks/QuickCreateForm.tsx"),
  "utf8",
);
const digitalHumanSource = readFileSync(
  join(rendererDirectory, "features/tasks/DigitalHumanForm.tsx"),
  "utf8",
);
const imageToVideoSource = readFileSync(
  join(rendererDirectory, "features/tasks/ImageToVideoForm.tsx"),
  "utf8",
);
const actionTransferSource = readFileSync(
  join(rendererDirectory, "features/tasks/ActionTransferForm.tsx"),
  "utf8",
);
const taskWorkspaceSource = readFileSync(
  join(rendererDirectory, "features/tasks/TaskWorkspace.tsx"),
  "utf8",
);
const taskActivitySource = readFileSync(
  join(rendererDirectory, "features/tasks/TaskActivity.tsx"),
  "utf8",
);
const batchActivitySource = readFileSync(
  join(rendererDirectory, "features/tasks/BatchActivity.tsx"),
  "utf8",
);
const providerSettingsSource = readFileSync(
  join(rendererDirectory, "features/settings/ProviderSettings.tsx"),
  "utf8",
);

let App: typeof import("../src/renderer/src/App.js").default;
type RendererProviderProfile =
  Awaited<ReturnType<OnePixApi["providers"]["list"]>>[number];
type RendererProviderTemplate =
  Awaited<ReturnType<OnePixApi["providers"]["templates"]>>[number];

const EMPTY_HISTORY_PAGE = historyPageSchema.parse({
  items: [],
  page: 1,
  page_size: 20,
  schema_version: 1,
  stats: {
    cancelled: 0,
    completed: 0,
    failed: 0,
    interrupted: 0,
    pending: 0,
    running: 0,
    schema_version: 1,
    total: 0,
  },
  total: 0,
  total_pages: 0,
});
const PROJECT_WORKSPACE_ID = `project_${"a".repeat(26)}`;


const GLOBAL_WORKSPACE = Object.freeze({
  display_title: "新任务",
  output_policy: "global" as const,
});

const TEMPLATE = templateSummarySchema.parse({
  agentMetadata: {
    compatibleInputs: ["image"],
    summary: "A quiet editorial image layout",
    tags: ["editorial"],
    visualTraits: ["minimal"],
  },
  canvas: { dpr: 1, height: 1920, width: 1080 },
  category: "image",
  digest: "a".repeat(64),
  displayName: "Editorial",
  hidden: false,
  id: "onepix.1080x1920.image-editorial",
  parameters: {},
  version: "1.0.0",
});
const SECOND_TEMPLATE = templateSummarySchema.parse({
  ...TEMPLATE,
  digest: "b".repeat(64),
  displayName: "Landscape",
  id: "onepix.1920x1080.image-landscape",
});
const DEFAULT_TEMPLATE = templateSummarySchema.parse({
  ...TEMPLATE,
  digest: "0".repeat(64),
  displayName: "System default",
  id: "onepix.1080x1920.image-default",
});
const PARAMETERIZED_STYLE_TEMPLATE = templateSummarySchema.parse({
  ...SECOND_TEMPLATE,
  digest: "d".repeat(64),
  displayName: "Product launch",
  id: "onepix.1080x1920.video-default",
  category: "video",
  parameters: {
    title: { default: "Product launch", type: "string" },
  },
});
const VIDEO_TEMPLATE = templateSummarySchema.parse({
  ...TEMPLATE,
  agentMetadata: {
    ...TEMPLATE.agentMetadata,
    compatibleInputs: ["video"],
  },
  category: "video",
  digest: "6".repeat(64),
  displayName: "Video captions",
  id: "onepix.1920x1080.video-captions",
});
const STATIC_TEMPLATE = templateSummarySchema.parse({
  ...TEMPLATE,
  category: "static",
  digest: "7".repeat(64),
  displayName: "Static quote",
  id: "onepix.1080x1920.static-quote",
});
const ASSET_TEMPLATE = templateSummarySchema.parse({
  ...TEMPLATE,
  agentMetadata: {
    compatibleInputs: [],
    summary: "Asset staging layout",
    tags: ["asset-first"],
    visualTraits: ["portrait"],
  },
  digest: "5".repeat(64),
  displayName: "Asset Composer",
  hidden: true,
  id: "onepix.1080x1920.asset-default",
});

const DEFAULT_TEMPLATE_REF = templateBundleRefSchema.parse({
  digest: DEFAULT_TEMPLATE.digest,
  id: DEFAULT_TEMPLATE.id,
  version: DEFAULT_TEMPLATE.version,
});
const BGM = resourceRefSchema.parse({
  digest: "c".repeat(64),
  id: "res_01j00000000000000000000000",
  schema_version: 1,
  task_id: "task_quick_a",
});
const REFERENCE_AUDIO = resourceRefSchema.parse({
  digest: "d".repeat(64),
  id: "res_01j00000000000000000000001",
  schema_version: 1,
  task_id: "task_quick_a",
});
const ASSET_IMAGE = resourceRefSchema.parse({
  digest: "8".repeat(64),
  id: "res_01j00000000000000000000002",
  schema_version: 1,
  task_id: "task_quick_b",
});
const ASSET_VIDEO = resourceRefSchema.parse({
  digest: "9".repeat(64),
  id: "res_01j00000000000000000000003",
  schema_version: 1,
  task_id: "task_quick_b",
});
const MOTION_SECOND_IMAGE = resourceRefSchema.parse({
  digest: "4".repeat(64),
  id: "res_01j00000000000000000000004",
  schema_version: 1,
  task_id: "task_quick_b",
});
const I2V_CATALOG = [{
  display_name: "Wan Image-to-Video",
  selection: {
    model_id: "wan2.7-i2v-2026-04-25",
    profile_id: "provider_profile_01j00000000000000000000000",
    provider_id: "dashscope",
  },
  source: "direct" as const,
}, {
  display_name: "LTX Image-to-Video",
  selection: {
    model_id: "workflow-runtime",
    profile_id: "provider_profile_01j00000000000000000000001",
    provider_id: "comfyui.local",
    workflow_id: "i2v-ltx2",
  },
  source: "workflow" as const,
}];
const ACTION_TRANSFER_CATALOG = [{
  display_name: "Wan Action Transfer",
  selection: {
    model_id: "wan2.2-animate-move",
    profile_id: "provider_profile_01j00000000000000000000000",
    provider_id: "dashscope",
  },
  source: "direct" as const,
}, {
  display_name: "RunningHub Action Transfer",
  selection: {
    model_id: "workflow-runtime",
    profile_id: "provider_profile_01j00000000000000000000002",
    provider_id: "runninghub",
    workflow_id: "action-transfer-canonical",
  },
  source: "workflow" as const,
}];
const PLAYBACK = playbackRefSchema.parse({
  digest: "e".repeat(64),
  expires_at: "2026-07-27T12:05:00.000Z",
  id: "playback_01j00000000000000000000000",
  media_type: "video/mp4",
  schema_version: 1,
  task_id: "task_quick_a",
  url: `onepix-media://playback_01j00000000000000000000000/${"e".repeat(64)}.mp4`,
});
const PROVIDER_PROFILE: RendererProviderProfile = {
  adapter: { id: "openai-compatible", version: "1.0.0" },
  alias: "OpenAI-compatible Text",
  connection_mode: "local-validation",
  credential_kind: "bearer",
  credential_configured: false,
  display_name: "OpenAI-compatible Text",
  editable_config: {},
  editable_limits: {},
  enabled: false,
  limits: {
    concurrency: 2,
    connect_timeout_ms: 5_000,
    first_byte_timeout_ms: 30_000,
    idle_timeout_ms: 30_000,
    max_attempts: 3,
    retry_base_delay_ms: 250,
    retry_max_delay_ms: 5_000,
    total_timeout_ms: 60_000,
  },
  models: [{
    adapter: { id: "openai-compatible", version: "1.0.0" },
    capabilities: ["text"],
    input_modalities: ["text"],
    model_id: "gpt-4.1-mini",
    output_modalities: ["text", "json"],
    parameter_schema: {},
    provider_id: "openai-compatible",
    verified: false,
    version: "2025-04-14",
  }],
  endpoint: { kind: "https", origin: "https://api.openai.com", proxy: null },
  profile_id: "provider_profile_01j00000000000000000000000",
  provider_id: "openai-compatible",
  result_origins: ["https://api.openai.com"],
  template_id: "openai-compatible",
  template_version: 1,
};
const CONFIGURED_PROVIDER_PROFILE: RendererProviderProfile = {
  ...PROVIDER_PROFILE,
  credential_configured: true,
  enabled: true,
};
const SECOND_PROVIDER_PROFILE: RendererProviderProfile = {
  ...PROVIDER_PROFILE,
  alias: "Backup Text",
  display_name: "Backup Text",
  profile_id: "provider_profile_01j00000000000000000000001",
};
const RUNNINGHUB_PROFILE: RendererProviderProfile = {
  ...CONFIGURED_PROVIDER_PROFILE,
  adapter: { id: "runninghub", version: "1.0.0" },
  alias: "RunningHub Workflows",
  display_name: "RunningHub Workflows",
  models: [{
    ...CONFIGURED_PROVIDER_PROFILE.models[0]!,
    adapter: { id: "runninghub", version: "1.0.0" },
    capabilities: ["workflow"],
    input_modalities: ["text", "image", "video", "audio"],
    model_id: "runninghub-workflows",
    output_modalities: ["image", "video", "audio"],
    provider_id: "runninghub",
  }],
  endpoint: {
    kind: "https",
    origin: "https://www.runninghub.cn",
    proxy: { origin: "https://proxy.example" },
  },
  profile_id: "provider_profile_01j00000000000000000000002",
  provider_id: "runninghub",
  result_origins: ["https://www.runninghub.cn"],
  template_id: "runninghub",
};
const COMFYUI_PROFILE: RendererProviderProfile = {
  ...CONFIGURED_PROVIDER_PROFILE,
  adapter: { id: "comfyui", version: "1.0.0" },
  alias: "Local ComfyUI",
  credential_kind: "none",
  credential_configured: false,
  display_name: "Local ComfyUI",
  models: [{
    ...CONFIGURED_PROVIDER_PROFILE.models[0]!,
    adapter: { id: "comfyui", version: "1.0.0" },
    capabilities: ["workflow"],
    input_modalities: ["text", "image", "video", "audio"],
    model_id: "comfyui-workflows",
    output_modalities: ["image", "video", "audio"],
    provider_id: "comfyui",
  }],
  endpoint: {
    kind: "comfyui-local",
    origin: "http://127.0.0.1:8188",
    progress: "websocket",
    proxy: null,
  },
  profile_id: "provider_profile_01j00000000000000000000003",
  provider_id: "comfyui",
  result_origins: [],
  template_id: "comfyui-local",
};
const EDGE_PROFILE: RendererProviderProfile = {
  ...PROVIDER_PROFILE,
  adapter: { id: "edge-speech", version: "1.0.0" },
  alias: "Edge Speech",
  connection_mode: "remote-safe",
  credential_kind: "none",
  credential_configured: false,
  display_name: "Edge Speech",
  endpoint: {
    kind: "edge-speech",
    origin: "https://speech.platform.bing.com",
    proxy: null,
  },
  models: [{
    ...PROVIDER_PROFILE.models[0]!,
    adapter: { id: "edge-speech", version: "1.0.0" },
    capabilities: ["speech"],
    input_modalities: ["text"],
    model_id: "edge-tts",
    output_modalities: ["audio"],
    provider_id: "edge-speech",
    verified: true,
    version: "1.0.0",
  }],
  profile_id: "provider_profile_01j00000000000000000000004",
  provider_id: "edge-speech",
  result_origins: [],
  template_id: "edge-speech",
};

function providerTemplate(
  source: RendererProviderProfile,
  editableFields: RendererProviderTemplate["editable_fields"] = [],
): RendererProviderTemplate {
  const {
    alias: _alias,
    connection_mode: _connectionMode,
    credential_configured: _credentialConfigured,
    editable_config: _editableConfig,
    editable_limits: _editableLimits,
    display_name: displayName,
    profile_id: _profileId,
    ...profileDefaults
  } = source;
  return {
    capabilities: [...new Set(source.models.flatMap(({ capabilities }) => capabilities))],
    display_name: displayName,
    editable_fields: editableFields,
    invocation_scopes: ["agent-interactive", "direct"],
    profile_defaults: profileDefaults,
    provider_id: source.provider_id,
    template_id: source.template_id,
    template_version: source.template_version,
  };
}

const PROVIDER_TEMPLATES: readonly RendererProviderTemplate[] = [
  providerTemplate(PROVIDER_PROFILE, [
    { kind: "origin", name: "origin" },
    { kind: "model-id", name: "model_id" },
  ]),
  providerTemplate(RUNNINGHUB_PROFILE),
  providerTemplate(COMFYUI_PROFILE, [
    { kind: "origin", name: "origin" },
    {
      default: "websocket",
      kind: "enum",
      name: "progress",
      options: ["http", "websocket"],
    },
  ]),
  providerTemplate(EDGE_PROFILE),
];
const LONG_MODEL_ID = `model_${"x".repeat(120)}`;
const SPEECH_WORKFLOW = {
  availability: "ready" as const,
  descriptor: {
    adapter: { id: "comfyui", version: "1.0.0" },
    capabilities: ["speech" as const],
    digest: "1".repeat(64),
    display_name: "Edge speech",
    model_id: "workflow-runtime",
    parameter_schema: {},
    provider_id: "comfyui.local",
    supports_cancel: true,
    version: "1.0.0",
    workflow_id: "tts-edge",
  },
};
const VISUAL_WORKFLOW = {
  availability: "ready" as const,
  descriptor: {
    ...SPEECH_WORKFLOW.descriptor,
    capabilities: ["image" as const],
    digest: "2".repeat(64),
    display_name: "Flux image",
    workflow_id: "image-flux",
  },
};
const SECOND_SPEECH_WORKFLOW = {
  availability: "ready" as const,
  descriptor: {
    ...SPEECH_WORKFLOW.descriptor,
    adapter: { id: "runninghub", version: "1.0.0" },
    digest: "3".repeat(64),
    display_name: "Studio speech",
    model_id: "runninghub-workflows",
    provider_id: "runninghub",
    workflow_id: "voice-studio",
  },
};
const SECOND_VISUAL_WORKFLOW = {
  availability: "ready" as const,
  descriptor: {
    ...VISUAL_WORKFLOW.descriptor,
    digest: "8".repeat(64),
    display_name: "Editorial image",
    workflow_id: "image-editorial",
  },
};
const VIDEO_WORKFLOW = {
  availability: "ready" as const,
  descriptor: {
    ...VISUAL_WORKFLOW.descriptor,
    capabilities: ["video" as const],
    digest: "9".repeat(64),
    display_name: "Wan video",
    workflow_id: "video-wan2-1-fusionx",
  },
};
const DEFAULT_WORKFLOW_CATALOG = [SPEECH_WORKFLOW, VISUAL_WORKFLOW] as const;

const TEXT_SELECTION = {
  model_id: "gpt-4.1-mini",
  profile_id: "provider_profile_01j00000000000000000000000",
  provider_id: "openai-compatible",
};
const SPEECH_SELECTION = {
  model_id: "edge-tts",
  profile_id: "provider_profile_01j00000000000000000000004",
  provider_id: "edge-speech",
};
const IMAGE_SELECTION = {
  model_id: "wan2.7-image",
  profile_id: "provider_profile_01j00000000000000000000005",
  provider_id: "dashscope",
};
const VISION_SELECTION = {
  model_id: "qwen-vl-max",
  profile_id: "provider_profile_01j00000000000000000000006",
  provider_id: "dashscope",
};
const VIDEO_SELECTION = I2V_CATALOG[0]!.selection;

function capabilityEntry(
  capability: RendererCapabilityCatalog["entries"][number]["capability"],
  selection: RendererCapabilityCatalog["entries"][number],
): RendererCapabilityCatalog["entries"][number] {
  return { ...selection, capability };
}

const CAPABILITY_CATALOG: RendererCapabilityCatalog = {
  defaults: {
    image: IMAGE_SELECTION,
    speech: SPEECH_SELECTION,
    text: TEXT_SELECTION,
    video: VIDEO_SELECTION,
    vision: VISION_SELECTION,
  },
  entries: [
    capabilityEntry("text", { alias: "Text Production", capability: "text", enabled: true, model_display_name: TEXT_SELECTION.model_id, ...TEXT_SELECTION, provider_display_name: "OpenAI-compatible Text", verified: true }),
    capabilityEntry("speech", { alias: "Edge Speech", capability: "speech", enabled: true, model_display_name: SPEECH_SELECTION.model_id, ...SPEECH_SELECTION, provider_display_name: "Edge Speech", verified: true }),
    capabilityEntry("image", { alias: "Image Production", capability: "image", enabled: true, model_display_name: IMAGE_SELECTION.model_id, ...IMAGE_SELECTION, provider_display_name: "DashScope", verified: true }),
    capabilityEntry("vision", { alias: "Vision Production", capability: "vision", enabled: true, model_display_name: VISION_SELECTION.model_id, ...VISION_SELECTION, provider_display_name: "DashScope", verified: true }),
    ...I2V_CATALOG.map((item) => capabilityEntry("video", {
      alias: item.display_name,
      capability: "video",
      enabled: true,
      model_display_name: item.selection.model_id,
      ...item.selection,
      provider_display_name: item.selection.provider_id,
      verified: true,
      ...(item.selection.workflow_id === undefined ? {} : {
        workflow_display_name: item.display_name,
        workflow_id: item.selection.workflow_id,
      }),
    })),
    ...ACTION_TRANSFER_CATALOG.map((item) => capabilityEntry("video", {
      alias: item.display_name,
      capability: "video",
      enabled: true,
      model_display_name: item.selection.model_id,
      ...item.selection,
      provider_display_name: item.selection.provider_id,
      verified: true,
      ...(item.selection.workflow_id === undefined ? {} : {
        workflow_display_name: item.display_name,
        workflow_id: item.selection.workflow_id,
      }),
    })),
    capabilityEntry("speech", { alias: "Local ComfyUI", capability: "speech", enabled: true, model_display_name: SPEECH_WORKFLOW.descriptor.model_id, model_id: SPEECH_WORKFLOW.descriptor.model_id, profile_id: COMFYUI_PROFILE.profile_id, provider_display_name: "Local ComfyUI", provider_id: SPEECH_WORKFLOW.descriptor.provider_id, verified: true, workflow_display_name: SPEECH_WORKFLOW.descriptor.display_name, workflow_id: SPEECH_WORKFLOW.descriptor.workflow_id }),
    capabilityEntry("speech", { alias: "RunningHub Workflows", capability: "speech", enabled: true, model_display_name: SECOND_SPEECH_WORKFLOW.descriptor.model_id, model_id: SECOND_SPEECH_WORKFLOW.descriptor.model_id, profile_id: RUNNINGHUB_PROFILE.profile_id, provider_display_name: "RunningHub", provider_id: SECOND_SPEECH_WORKFLOW.descriptor.provider_id, verified: true, workflow_display_name: SECOND_SPEECH_WORKFLOW.descriptor.display_name, workflow_id: SECOND_SPEECH_WORKFLOW.descriptor.workflow_id }),
    capabilityEntry("image", { alias: "Local ComfyUI", capability: "image", enabled: true, model_display_name: VISUAL_WORKFLOW.descriptor.model_id, model_id: VISUAL_WORKFLOW.descriptor.model_id, profile_id: COMFYUI_PROFILE.profile_id, provider_display_name: "Local ComfyUI", provider_id: VISUAL_WORKFLOW.descriptor.provider_id, verified: true, workflow_display_name: VISUAL_WORKFLOW.descriptor.display_name, workflow_id: VISUAL_WORKFLOW.descriptor.workflow_id }),
    capabilityEntry("image", { alias: "Local ComfyUI", capability: "image", enabled: true, model_display_name: SECOND_VISUAL_WORKFLOW.descriptor.model_id, model_id: SECOND_VISUAL_WORKFLOW.descriptor.model_id, profile_id: COMFYUI_PROFILE.profile_id, provider_display_name: "Local ComfyUI", provider_id: SECOND_VISUAL_WORKFLOW.descriptor.provider_id, verified: true, workflow_display_name: SECOND_VISUAL_WORKFLOW.descriptor.display_name, workflow_id: SECOND_VISUAL_WORKFLOW.descriptor.workflow_id }),
    capabilityEntry("video", { alias: "Local ComfyUI", capability: "video", enabled: true, model_display_name: VIDEO_WORKFLOW.descriptor.model_id, model_id: VIDEO_WORKFLOW.descriptor.model_id, profile_id: COMFYUI_PROFILE.profile_id, provider_display_name: "Local ComfyUI", provider_id: VIDEO_WORKFLOW.descriptor.provider_id, verified: true, workflow_display_name: VIDEO_WORKFLOW.descriptor.display_name, workflow_id: VIDEO_WORKFLOW.descriptor.workflow_id }),
  ],
};

interface Deferred<Value> {
  promise: Promise<Value>;
  reject(reason: unknown): void;
  resolve(value: Value): void;
}

interface ApiHarness {
  readonly api: OnePixApi;
  readonly actionTransferCatalog: ReturnType<
    typeof vi.fn<OnePixApi["providers"]["actionTransferCatalog"]>
  >;
  readonly cancel: ReturnType<typeof vi.fn<OnePixApi["task"]["cancel"]>>;
  readonly capabilityCatalog: ReturnType<
    typeof vi.fn<OnePixApi["providers"]["capabilityCatalog"]>
  >;
  readonly batchCancel: ReturnType<typeof vi.fn<OnePixApi["batch"]["cancel"]>>;
  readonly batchStart: ReturnType<typeof vi.fn<OnePixApi["batch"]["start"]>>;
  readonly batchSubscriptions: Array<{
    readonly batchId: string;
    readonly dispose: ReturnType<typeof vi.fn>;
    readonly listener: (activity: BatchActivity) => void;
  }>;
  readonly historyList: ReturnType<typeof vi.fn<OnePixApi["history"]["list"]>>;
  readonly historyGet: ReturnType<typeof vi.fn<OnePixApi["history"]["get"]>>;
  readonly historyResourceUsage: ReturnType<
    typeof vi.fn<OnePixApi["history"]["resourceUsage"]>
  >;
  readonly listTemplates: ReturnType<typeof vi.fn<OnePixApi["templates"]["list"]>>;
  readonly i2vCatalog: ReturnType<
    typeof vi.fn<OnePixApi["providers"]["i2vCatalog"]>
  >;
  readonly prepare: ReturnType<typeof vi.fn<OnePixApi["task"]["prepare"]>>;
  readonly providerList: ReturnType<typeof vi.fn<OnePixApi["providers"]["list"]>>;
  readonly workflowCatalog: ReturnType<
    typeof vi.fn<OnePixApi["providers"]["workflowCatalog"]>
  >;
  readonly providerRefresh: ReturnType<
    typeof vi.fn<OnePixApi["providers"]["refreshWorkflows"]>
  >;
  readonly providerSetCredential: ReturnType<
    typeof vi.fn<OnePixApi["providers"]["setCredential"]>
  >;
  readonly providerTest: ReturnType<typeof vi.fn<OnePixApi["providers"]["test"]>>;
  readonly providerUpsert: ReturnType<typeof vi.fn<OnePixApi["providers"]["update"]>>;
  readonly voices: ReturnType<typeof vi.fn<OnePixApi["providers"]["voices"]>>;
  readonly projectRemove: ReturnType<typeof vi.fn<OnePixApi["project"]["remove"]>>;
  readonly resourceSelect: ReturnType<typeof vi.fn<OnePixApi["resource"]["select"]>>;
  readonly resourceSelectAssets: ReturnType<
    typeof vi.fn<OnePixApi["resource"]["selectAssets"]>
  >;
  readonly resourceSelectImages: ReturnType<
    typeof vi.fn<OnePixApi["resource"]["selectImages"]>
  >;
  readonly resume: ReturnType<typeof vi.fn<OnePixApi["task"]["resume"]>>;
  readonly start: ReturnType<typeof vi.fn<OnePixApi["task"]["start"]>>;
  readonly subscriptions: Array<{
    readonly dispose: ReturnType<typeof vi.fn>;
    readonly listener: (event: TaskEvent) => void;
    readonly taskId: string;
  }>;
}

function deferred<Value>(): Deferred<Value> {
  let reject!: (reason: unknown) => void;
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((resolvePromise, rejectPromise) => {
    reject = rejectPromise;
    resolve = resolvePromise;
  });
  return { promise, reject, resolve };
}

function createApiHarness(
  workflows: Awaited<ReturnType<OnePixApi["providers"]["workflowCatalog"]>> =
    [...DEFAULT_WORKFLOW_CATALOG],
): ApiHarness {
  const batchSubscriptions: ApiHarness["batchSubscriptions"] = [];
  const subscriptions: ApiHarness["subscriptions"] = [];
  const batchStart = vi.fn<OnePixApi["batch"]["start"]>()
    .mockResolvedValueOnce({ batch_id: "task_batch_a" })
    .mockResolvedValue({ batch_id: "task_batch_b" });
  const batchCancel = vi.fn<OnePixApi["batch"]["cancel"]>()
    .mockImplementation(async (batchId) => ({ batch_id: batchId }));
  const prepare = vi.fn<OnePixApi["task"]["prepare"]>()
    .mockResolvedValueOnce({ task_id: "task_quick_a" })
    .mockResolvedValue({ task_id: "task_quick_b" });
  const start = vi.fn<OnePixApi["task"]["start"]>()
    .mockResolvedValue({ task_id: "task_quick_a" });
  const cancel = vi.fn<OnePixApi["task"]["cancel"]>()
    .mockImplementation(async (taskId) => ({ task_id: taskId }));
  const resume = vi.fn<OnePixApi["task"]["resume"]>()
    .mockImplementation(async (taskId) => ({ task_id: taskId }));
  const listTemplates = vi.fn<OnePixApi["templates"]["list"]>()
    .mockResolvedValue([
      TEMPLATE,
      SECOND_TEMPLATE,
      DEFAULT_TEMPLATE,
      ASSET_TEMPLATE,
      PARAMETERIZED_STYLE_TEMPLATE,
    ]);
  const resourceSelect = vi.fn<OnePixApi["resource"]["select"]>()
    .mockResolvedValue({ display_name: "audio.wav", resource: BGM });
  const resourceSelectAssets = vi.fn<OnePixApi["resource"]["selectAssets"]>()
    .mockResolvedValue({
      assets: [
        { display_name: "portrait.webp", kind: "image", resource: ASSET_IMAGE },
        { display_name: "motion.mp4", kind: "video", resource: ASSET_VIDEO },
      ],
    });
  const resourceSelectImages = vi.fn<OnePixApi["resource"]["selectImages"]>()
    .mockResolvedValue({
      images: [{ display_name: "portrait.webp", resource: ASSET_IMAGE }],
    });
  const providerList = vi.fn<OnePixApi["providers"]["list"]>()
    .mockResolvedValue([PROVIDER_PROFILE]);
  const i2vCatalog = vi.fn<OnePixApi["providers"]["i2vCatalog"]>()
    .mockResolvedValue([]);
  const actionTransferCatalog = vi.fn<
    OnePixApi["providers"]["actionTransferCatalog"]
  >().mockResolvedValue([]);
  const capabilityCatalog = vi.fn<OnePixApi["providers"]["capabilityCatalog"]>()
    .mockResolvedValue(CAPABILITY_CATALOG);
  const workflowCatalog = vi.fn<OnePixApi["providers"]["workflowCatalog"]>()
    .mockResolvedValue(workflows);
  const historyList = vi.fn<OnePixApi["history"]["list"]>()
    .mockResolvedValue(EMPTY_HISTORY_PAGE);
  const historyGet = vi.fn<OnePixApi["history"]["get"]>()
    .mockRejectedValue(new Error("Quick Create does not read history"));
  const historyResourceUsage = vi.fn<OnePixApi["history"]["resourceUsage"]>()
    .mockRejectedValue(new Error("Quick Create does not read task resource usage"));
  const projectRemove = vi.fn<OnePixApi["project"]["remove"]>()
    .mockResolvedValue({ removed: true });
  const providerRefresh = vi.fn<OnePixApi["providers"]["refreshWorkflows"]>()
    .mockResolvedValue({
      profile_id: RUNNINGHUB_PROFILE.profile_id,
      workflow_availability: {
        mapping_required: 0,
        ready: 21,
        total: 21,
        unsupported_output: 0,
      },
    });
  const providerRefreshModels = vi.fn<OnePixApi["providers"]["refreshModels"]>()
    .mockResolvedValue({
      models: PROVIDER_PROFILE.models,
      profile_id: PROVIDER_PROFILE.profile_id,
      stale: false,
    });
  const providerSetCredential = vi.fn<OnePixApi["providers"]["setCredential"]>()
    .mockResolvedValue({ credential_configured: true });
  const providerTest = vi.fn<OnePixApi["providers"]["test"]>()
    .mockResolvedValue({
      mode: "local-validation",
      model_id: "gpt-4.1-mini",
      provider_id: "openai-compatible",
    });
  const providerUpsert = vi.fn<OnePixApi["providers"]["update"]>()
    .mockResolvedValue(CONFIGURED_PROVIDER_PROFILE);
  const voices = vi.fn<OnePixApi["providers"]["voices"]>()
    .mockResolvedValue({ catalog: null, custom_voice_id_allowed: false });
  const currentSessionList = vi.fn<OnePixApi["taskSession"]["list"]>(async () => ({ schema_version: 1, items: [] }));
  const api: OnePixApi = {
    agent: {
      activityForTask: async () => null,
      approveAndStart: async () => { throw new Error("Quick Create does not use Agent mode"); },
      cancel: async () => { throw new Error("Quick Create does not use Agent mode"); },
      current: async () => ({
        availability: { available: false, reason: "provider_unavailable" },
        session: null,
      }),
      importDocument: async () => { throw new Error("Quick Create does not import Agent context"); },
      plan: async () => { throw new Error("Quick Create does not use Agent mode"); },
      reject: async () => { throw new Error("Quick Create does not use Agent mode"); },
      removeDocument: async () => undefined,
      subscribe: () => () => undefined,
    },
    taskSession: { list: currentSessionList } as unknown as OnePixApi["taskSession"],
    app: {
      openRepository: async () => undefined,
      copyVideoScreenshot: async () => undefined,
    },
    cliSkill: {
      status: async () => ({ mode: "development", agents: [] }),
      install: async (agentIds) => ({ installed: agentIds }),
      download: async () => ({ saved: false }),
    },
    batch: {
      cancel: batchCancel,
      start: batchStart,
      subscribe: (batchId, listener) => {
        const dispose = vi.fn();
        batchSubscriptions.push({ batchId, dispose, listener });
        return dispose;
      },
    },
    health: { get: async () => ({}) },
    project: {
      create: vi.fn(),
      list: vi.fn(async () => [{
        availability: "available" as const,
        display_name: "Spring launch",
        project_id: PROJECT_WORKSPACE_ID,
        revision: 1,
        schema_version: 1 as const,
      }]),
      listFiles: vi.fn<OnePixApi["project"]["listFiles"]>(async (scope) => ({
        cursor: null,
        items: [],
        schema_version: 1 as const,
        scope,
        scope_revision: scope.kind === "global" ? 0 : 1,
      })),
      openFolder: vi.fn<OnePixApi["project"]["openFolder"]>(async () => undefined),
      pickFolder: vi.fn(async () => undefined),
      previewFile: vi.fn(),
      referenceFile: vi.fn(),
      referenceFileForAgent: vi.fn(),
      relocate: vi.fn(),
      remove: projectRemove,
      rename: vi.fn(),
      renameTask: vi.fn(),
    },
    history: {
      deleteTask: async () => {
        throw new Error("Quick Create does not delete history");
      },
      exportTask: async () => {
        throw new Error("Quick Create does not export history");
      },
      get: historyGet,
      list: historyList,
      resourceUsage: historyResourceUsage,
      recoverDownload: vi.fn(),
      saveVideo: async () => {
        throw new Error("Quick Create does not save history video");
      },
    },
    taskResources:taskResourceApi(),

    providers: {
      probeModelCapabilities: async () => { throw new Error("No probe in fixture"); },
      actionTransferCatalog,
      capabilityCatalog,
      catalog: async () => [],
      create: async () => ({
        alias: "fixture",
        enabled: false,
        profile_id: CONFIGURED_PROVIDER_PROFILE.profile_id,
      }),
      i2vCatalog,
      list: providerList,
      settings: async () => ({
        global_model_settings: { agent_defaults: {}, defaults: {} },
        profiles: await providerList(),
      }),
      refreshModels: providerRefreshModels,
      refreshVoices: async () => ({
        catalog: null,
        custom_voice_id_allowed: false,
      }),
      remove: async ({ profile_id }) => ({ profile_id }),
      refreshWorkflows: providerRefresh,
      setCredential: providerSetCredential,
      setAgentDefault: async (command) => ({
        ...command,
        provider_id: "openai-compatible",
      }),
      setDefault: async (command) => ({
        ...command,
        provider_id: "openai-compatible",
      }),
      setGlobalModelSettings: async (command) => command,
      templates: async () => [...PROVIDER_TEMPLATES],
      test: providerTest,
      update: providerUpsert,
      voices,
      workflowCatalog,
    },
    resource: {
      select: resourceSelect,
      selectAssets: resourceSelectAssets,
      selectImages: resourceSelectImages,
    },
    settings: {
      get: async () => ({ theme: "system" }),
      update: async (settings) => settings,
    },
    storage: {
      cacheStatus: async () => ({ bytes: 0, entries: 0 }),
      clearCache: async () => ({ cleared: true, removed: { bytes: 0, entries: 0 } }),
    },
    task: {
      cancel,
      prepare,
      resume,
      start,
      subscribe: (taskId, listener) => {
        const dispose = vi.fn();
        subscriptions.push({ dispose, listener, taskId });
        return dispose;
      },
    },

    templates: {
      list: listTemplates,
      preview: async () => previewRefSchema.parse({
        digest: "c".repeat(64),
        expires_at: "2099-01-01T00:00:00.000Z",
        id: "preview_01j00000000000000000000000",
        schema_version: 1,
        task_id: "task_01j00000000000000000000000",
      }),
    },
    updates: {
      check: async () => ({ current_version: "0.1.0", schema_version: 1, state: "idle" }),
      dismissReminder: async () => ({ current_version: "0.1.0", schema_version: 1, state: "idle" }),
      download: async () => ({ current_version: "0.1.0", schema_version: 1, state: "idle" }),
      get: async () => ({ current_version: "0.1.0", schema_version: 1, state: "idle" }),
      restartAndInstall: async () => ({ current_version: "0.1.0", schema_version: 1, state: "idle" }),
      subscribe: () => () => undefined,
    },
  };
  return {
    actionTransferCatalog,
    api,
    batchCancel,
    batchStart,
    batchSubscriptions,
    cancel,
    capabilityCatalog,
    i2vCatalog,
    historyList,
    historyGet,
    historyResourceUsage,
    listTemplates,
    prepare,
    providerList,
    providerRefresh,
    providerSetCredential,
    providerTest,
    providerUpsert,
    projectRemove,
    workflowCatalog,
    resourceSelect,
    resourceSelectAssets,
    resourceSelectImages,
    resume,
    start,
    subscriptions,
    voices,
  };
}

// Only the three shared StyleProfile cases opt into this resource fixture.
async function createSharedStyleHarness() {
  const { source } = await import("../../../packages/resources/test/style-profile-fixture.js");
  const profile = source();
  const ref = { ...profile.metadata.ref, kind: "style" as const };
  const original = resourceDescriptor(ref.id, ref.kind, profile.metadata.name, ref.revision);
  const descriptor = {
    ...original,
    ...profile.metadata,
    ref,
    status: {
      ...original.status,
      effective_ref: ref,
      validation: { ...original.status.validation, ref },
      projection: {
        ref,
        state: "ready" as const,
        issues: [],
        manifest_ref: resourceRefSchema.parse({
          schema_version: 1, id: "res_" + "a".repeat(26),
          task_id: "task_" + "b".repeat(26), digest: "c".repeat(64),
        }),
      },
    },
  };
  const video = {
    schema_version: 1 as const, id: "history_media_" + "a".repeat(26),
    task_id: "task_" + "b".repeat(26), digest: "d".repeat(64),
    media_type: "video/mp4" as const, purpose: "final_playback" as const,
    size: 24, expires_at: "2099-01-01T00:00:00.000Z",
    url: "onepix-media://history_media_" + "a".repeat(26) + "/" + "d".repeat(64) + ".mp4",
  };
  const thumbnail = {
    ...video, id: "history_media_" + "e".repeat(26), digest: "f".repeat(64),
    media_type: "image/png" as const, purpose: "frame_preview" as const,
    url: "onepix-media://history_media_" + "e".repeat(26) + "/" + "f".repeat(64) + ".png",
  };
  const scopeFor = (target: Parameters<OnePixApi["taskResources"]["list"]>[0]["target"]) =>
    target.kind === "workspace" && target.project_id
      ? { kind: "project" as const, project_id: target.project_id }
      : { kind: "global" as const };
  const identity = { kind: ref.kind, scope: ref.scope, id: ref.id };
  const pageFor = (scope: ReturnType<typeof scopeFor>, items: typeof descriptor[]) => ({
    schema_version: 1 as const, scope, query_digest: "a".repeat(64),
    system_inventory_digest: "b".repeat(64), catalog_revision: 0,
    offset: 0, total_count: items.length, items,
  });
  const settings = vi.fn<OnePixApi["taskResources"]["settings"]>(async ({ target, action }) => {
    const scope = scopeFor(target);
    if (action.kind === "list") {
      const items = action.resource_kind === "style" && scope.kind === "global" &&
        action.lifecycle !== "trashed" &&
        (!action.query || descriptor.name.toLowerCase().includes(action.query.toLowerCase()))
        ? [descriptor] : [];
      return { kind: "settings", value: { kind: "list", page: pageFor(scope, items) } };
    }
    if (action.kind === "pending") {
      return { kind: "settings", value: { kind: "pending", action: null, running: false } };
    }
    if (action.kind === "changes") {
      return { kind: "settings", value: { kind: "changes", page: {
        schema_version: 1, scope, system_inventory_digest: "b".repeat(64),
        after_revision: action.after_revision, through_revision: action.after_revision,
        catalog_revision: 0, items: [],
      } } };
    }
    expect(scope).toEqual(ref.scope);
    if (action.kind === "get" || action.kind === "effect_for_resource") {
      expect(action.identity).toEqual(identity);
      return action.kind === "get"
        ? { kind: "settings", value: { kind: "get", descriptor, body_summary: { subtype: "style" } } }
        : { kind: "settings", value: { kind: "effect_absent" } };
    }
    if (action.kind === "read") {
      expect(action.page.ref).toEqual(ref);
      expect(action.page.offset).toBe(0);
      const text = JSON.stringify(profile.body);
      const totalBytes = new TextEncoder().encode(text).length;
      expect(totalBytes).toBeLessThanOrEqual(action.page.limit);
      return { kind: "settings", value: { kind: "read", page: {
        format: "json", ref, metadata: descriptor,
        recorded_state: { ref, state_revision: descriptor.state_revision, status: descriptor.status },
        current_state: null, text, offset: 0, total_bytes: totalBytes,
      } } };
    }
    if (action.kind === "style_preview_media") {
      expect(action.ref).toEqual(ref);
      return { kind: "settings", value: { kind: "style_preview_media", video, thumbnail } };
    }
    throw new Error("Unexpected shared style settings action: " + action.kind);
  });
  const harness = createApiHarness();
  harness.api.taskResources = {
    ...taskResourceApi(),
    settings,
    list: vi.fn<OnePixApi["taskResources"]["list"]>(async ({ target, kind }) => {
      const scope = scopeFor(target);
      return { kind: "list", page: pageFor(
        scope, kind === "style" && scope.kind === "global" ? [descriptor] : [],
      ) };
    }),
    resolve: vi.fn<OnePixApi["taskResources"]["resolve"]>(async ({ ref: selected }) => {
      expect(selected).toEqual(ref);
      return { kind: "resolve", descriptor };
    }),
    read: async () => { throw new Error("Unexpected ordinary style read"); },
    importKnowledge: async () => { throw new Error("Unexpected style context import"); },
  };
  return { harness, ref, video, thumbnail, settings };
}

function installApi(api: OnePixApi): () => void {
  const descriptor = Object.getOwnPropertyDescriptor(window, "onePix");
  Object.defineProperty(window, "onePix", { configurable: true, value: api });
  return () => {
    if (descriptor === undefined) {
      Reflect.deleteProperty(window, "onePix");
    } else {
      Object.defineProperty(window, "onePix", descriptor);
    }
  };
}

function renderWorkbench(harness = createApiHarness()) {
  const restore = installApi(harness.api);
  const rendered = render(<App />);
  return {
    harness,
    unmount: () => {
      rendered.unmount();
      restore();
    },
  };
}

function renderSettingsWorkbench(harness = createApiHarness()) {
  const workbench = renderWorkbench(harness);
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  return workbench;
}

it("binds the existing zero-run session file panel to its exact grant owner", async () => {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
  const harness = createApiHarness();
  const id = `task_session_${"g".repeat(26)}`;
  const otherId = `task_session_${"h".repeat(26)}`;
  const detail = taskSessionDetailViewSchema.parse({ schema_version:1,task_session_id:id,kind:"agent",phase:"conversing",display_title:"Pending script source",output_policy:"global",revision:4,created_at:"2026-10-05T00:00:00.000Z",updated_at:"2026-10-05T00:00:00.000Z",agent_attempt_ids:[],conversation:[],runs:[] });
  const summary = (taskId:string,title:string)=>taskSessionSummaryViewSchema.parse({run_count:0,schema_version:1,task_session_id:taskId,kind:detail.kind,phase:detail.phase,display_title:title,output_policy:detail.output_policy,revision:detail.revision,created_at:detail.created_at,updated_at:detail.updated_at});
  const stale=deferred<typeof detail>();
  harness.api.taskSession = {
    creationBudgetExpand:vi.fn(),creationNewIntent:vi.fn(),creationPolicy:vi.fn(),creationContinue:vi.fn(),creationEdit:vi.fn(),creationUndo:vi.fn(),creationRedo:vi.fn(),creationAssessment:vi.fn(),creationConfirmReview:vi.fn(),creationSeriesAdoption:vi.fn(),
    approve:vi.fn(),cancel:vi.fn(),createAgent:vi.fn(),createManual:vi.fn(),delete:vi.fn(),generate:vi.fn(),reject:vi.fn(),send:vi.fn(),update:vi.fn(),
    get:vi.fn<OnePixApi["taskSession"]["get"]>(async request=>request.task_session_id===id?detail:stale.promise),list:vi.fn<OnePixApi["taskSession"]["list"]>(async request=>({schema_version:1,items:request.project_id?[]:[summary(id,"Pending script source"),summary(otherId,"Other pending script")]})),subscribe:()=>()=>undefined,
  };
  const grant = workspaceGrantViewSchema.parse({schema_version:1,root_id:"global",task_id:"task_original_grant",output_prefix:"tasks/original",writable_prefixes:[],revoked:false,revision:7});
  const getGrant=vi.fn(async()=>grant),updateGrant=vi.fn(async()=>({...grant,revision:8,writable_prefixes:["entry-global"]}));
  harness.api.project.getWorkspaceGrant=getGrant;harness.api.project.updateWorkspaceGrant=updateGrant;
  harness.api.project.listFiles=vi.fn<OnePixApi["project"]["listFiles"]>(async (scope,parent)=>({schema_version:1,scope,scope_revision:0,cursor:null,items:parent?[]:[{schema_version:1,node_id:`project_node_${"f".repeat(26)}`,kind:"directory",label:"entry-global",relative_path:"entry-global",expandable:false}]}));
  harness.api.project.previewFile=vi.fn<OnePixApi["project"]["previewFile"]>(async(_scope,nodeId)=>({schema_version:1,kind:"unsupported",label:"entry-global",node_id:nodeId}));
  const workbench=renderWorkbench(harness);
  await userEvent.click(await screen.findByText("Pending script source"));
  await waitFor(()=>expect(getGrant).toHaveBeenCalledWith(id));
  await userEvent.click(screen.getByTitle("entry-global"));
  expect(screen.queryByRole("checkbox",{name:"Write entry-global"})).toBeNull();
  expect(updateGrant).not.toHaveBeenCalled();
  expect(harness.api.taskSession.send).not.toHaveBeenCalled();expect(harness.start).not.toHaveBeenCalled();
  getGrant.mockClear();
  await userEvent.click(screen.getByText("Other pending script"));
  await waitFor(()=>expect(screen.queryByRole("checkbox",{name:"Write entry-global"})).toBeNull());
  await act(async()=>{stale.resolve(detail);await stale.promise;});
  expect(getGrant).not.toHaveBeenCalled();
  expect(screen.queryByRole("checkbox",{name:"Write entry-global"})).toBeNull();
  await userEvent.click(screen.getByRole("button",{name:"New task"}));
  expect(getGrant).not.toHaveBeenCalled();
  expect(await screen.findByTitle("entry-global")).toBeDefined();
  expect(screen.queryByRole("checkbox",{name:"Write entry-global"})).toBeNull();
  expect(getGrant).not.toHaveBeenCalled();
  expect(updateGrant).not.toHaveBeenCalled();
  workbench.unmount();
});

it("lists current task sessions in the existing sidebar without reading prior history", async () => {
  const harness = createApiHarness();
  vi.mocked(harness.api.taskSession.list).mockResolvedValue({ schema_version: 1, items: [taskSessionSummaryViewSchema.parse({ schema_version: 1, task_session_id: `task_session_${"s".repeat(26)}`, display_title: "Current creative session", created_at: "2026-10-13T00:00:00Z", updated_at: "2026-10-13T00:00:00Z", revision: 0, kind: "manual", phase: "idle", output_policy: "global", run_count: 0 })] });
  const workbench = renderWorkbench(harness);
  expect(await screen.findByRole("button", { name: "Current creative session" })).toBeDefined();
  expect(harness.historyList).not.toHaveBeenCalled();
  expect(harness.historyGet).not.toHaveBeenCalled();
  workbench.unmount();
});

it.each([
  { width: 1280, outputScope: "global" },
  { width: 900, outputScope: "project" },
] as const)("locates an output folder in the $outputScope file panel at $width px", async ({ width, outputScope }) => {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  const harness = createApiHarness();
  const sessionId = `task_session_${"r".repeat(26)}`;
  const taskId = "task_located_output";
  const title = "Locate this output";
  const at = "2026-10-05T00:00:00Z";
  const metadata = {
    schema_version: 1, task_session_id: sessionId, kind: "manual", phase: "idle",
    display_title: title, project_id: PROJECT_WORKSPACE_ID, output_policy: outputScope,
    revision: 1, created_at: at, updated_at: at,
  };
  const runs = outputScope === "global" ? [{
    artifact_available: true, ordinal: 1, selected: true, status: "completed",
    task_id: taskId, updated_at: at,
  }] : [];
  const detail = taskSessionDetailViewSchema.parse({ ...metadata,
    output_owner_task_id: taskId, output_owner_scope: outputScope,
    agent_attempt_ids: [], conversation: [], runs,
  });
  const summary = taskSessionSummaryViewSchema.parse({ ...metadata, run_count: runs.length });
  harness.api.taskSession.get = vi.fn(async () => detail);
  harness.api.taskSession.subscribe = vi.fn(() => () => undefined);
  vi.mocked(harness.api.taskSession.list).mockImplementation(async request => ({
    schema_version: 1, items: request.project_id === PROJECT_WORKSPACE_ID ? [summary] : [],
  }));
  const directory = (key: string, label: string, relative_path: string) => ({
    schema_version: 1 as const, node_id: `project_node_${key.repeat(26)}`, kind: "directory" as const,
    expandable: true, label, relative_path,
  });
  const results = directory("o", "onepix-output", "onepix-output");
  const target = directory("t", taskId, `onepix-output/${taskId}`);
  vi.mocked(harness.api.project.listFiles).mockImplementation(async (scope, parent) => ({
    schema_version: 1, cursor: null, scope, scope_revision: scope.kind === "global" ? 0 : 1,
    items: scope.kind !== outputScope ? [] : parent === null ? [results] : parent === results.node_id ? [target] : [],
  }));

  const workbench = renderWorkbench(harness);
  try {
    if (width === 900) await userEvent.click(await screen.findByRole("button", { name: "Open sidebar" }));
    await userEvent.click(await screen.findByRole("button", { name: "Expand Spring launch" }));
    await userEvent.click(await screen.findByRole("button", { name: title }));
    await screen.findByRole("heading", { name: title });
    if (width === 1280) await userEvent.click(await screen.findByRole("button", { name: "Collapse file panel" }));
    expect(screen.queryByRole("button", { name: taskId })).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Locate" }));
    const folder = await screen.findByRole("button", { name: taskId });
    await waitFor(() => expect(folder.getAttribute("aria-current")).toBe("true"));
    expect(folder.getAttribute("aria-expanded")).toBe("true");
    const panelName = outputScope === "global" ? "Global files" : "Project files";
    expect(screen.getByRole("region", { name: panelName }).contains(folder)).toBe(true);
    if (width === 900) expect(screen.getByRole("dialog", { name: panelName }).contains(folder)).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "Collapse file panel" }));
    expect(screen.queryByRole("button", { name: taskId })).toBeNull();
    if (outputScope === "global") {
      await userEvent.click(screen.getByRole("button", { name: "Expand context panel" }));
      expect(await screen.findByRole("region", { name: "Project files" })).toBeDefined();
    }
  } finally {
    workbench.unmount();
  }
});

it("retains an unread background failure while the compact project drawer is closed", async () => {
  const harness = createApiHarness();
  const task_session_id = `task_session_${"f".repeat(26)}`;
  const updated_at = new Date().toISOString();
  const latest_run = { task_id: "task_failed_in_background", status: "failed" as const,
    selected: true, ordinal: 1, artifact_available: false, updated_at };
  const activity = taskSessionActivityEventSchema.parse({ schema_version: 1, task_session_id, timestamp: updated_at,
    updated_at, kind: "manual", phase: "idle", revision: 3, last_outcome: "failed", abnormal: true,
    latest_run: { task_id: latest_run.task_id, status: latest_run.status } });
  const failed = taskSessionSummaryViewSchema.parse({
    schema_version: 1, task_session_id, updated_at, created_at: updated_at, kind: "manual", display_title: "Background result",
    output_policy: "global", phase: "idle", revision: 3, last_outcome: "failed", run_count: 1, latest_run,
  });
  // The DSH drawer remains mounted while inert. Its first list must precede
  // the failure, otherwise the live notification is a replay of a known result.
  const running = taskSessionSummaryViewSchema.parse({
    ...failed, revision: 2, phase: "running", last_outcome: undefined,
    latest_run: { ...latest_run, status: "running" },
  });
  vi.mocked(harness.api.taskSession.list).mockResolvedValue({ schema_version: 1, items: [running] });
  const onActivity = vi.fn<NonNullable<OnePixApi["taskSession"]["onActivity"]>>(() => () => {});
  Object.assign(harness.api.taskSession, { onActivity });
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });

  const workbench = renderWorkbench(harness);
  try {
    const openProjects = document.querySelector<HTMLButtonElement>("[data-sidebar-opener]")!;
    expect(openProjects.getAttribute("aria-label")).toBe("Open sidebar");
    expect(screen.getByTestId("project-sidebar").closest("[inert]")).toBeTruthy();
    await waitFor(() => expect(document.querySelector(
      `[data-task-session-id="${task_session_id}"] [data-task-activity="running"]`,
    )).toBeTruthy());
    vi.mocked(harness.api.taskSession.list).mockResolvedValue({ schema_version: 1, items: [failed] });
    act(() => onActivity.mock.lastCall?.[0](activity));

    await userEvent.click(openProjects);
    const task = await screen.findByRole("button", { name: "Background result" });
    expect(task.closest(".project-task-row")?.querySelector('[data-task-activity="unread-error"]')).not.toBeNull();
  } finally {
    workbench.unmount();
  }
});

it("updates a converted task's icon in paged search and its project branch from background activity", async () => {
  const harness = createApiHarness();
  const id = `task_session_${"w".repeat(26)}`;
  const parentId = `task_session_${"v".repeat(26)}`;
  const updatedAt = new Date().toISOString();
  const base = { schema_version: 1, kind: "manual", phase: "idle", output_policy: "project", project_id: PROJECT_WORKSPACE_ID,
    revision: 2, created_at: updatedAt, updated_at: updatedAt, run_count: 0 };
  const task = taskSessionSummaryViewSchema.parse({ ...base, task_session_id: id, parent_task_session_id: parentId, display_title: "Project scene" });
  const parent = taskSessionSummaryViewSchema.parse({ ...base, task_session_id: parentId, display_title: "Project scenes" });
  const list = vi.mocked(harness.api.taskSession.list);
  list.mockImplementation(async query => {
    if (query.search) return query.cursor
      ? { schema_version: 1, items: [task] }
      : { schema_version: 1, items: [parent], next_cursor: "next" };
    return { schema_version: 1, items: query.project_id === PROJECT_WORKSPACE_ID ? [parent, task] : [] };
  });
  const onActivity = vi.fn<NonNullable<OnePixApi["taskSession"]["onActivity"]>>(() => () => {});
  Object.assign(harness.api.taskSession, { onActivity });
  const workbench = renderWorkbench(harness);
  try {
    await userEvent.click(await screen.findByRole("button", { name: "Expand Spring launch" }));
    const row = () => within(screen.getByRole("button", { name: parent.display_title }).closest("li")!)
      .getByRole("button", { name: task.display_title });
    await screen.findByRole("button", { name: task.display_title });
    expect(within(row()).getByTitle("Manual task").querySelector("svg.lucide-file-text")).not.toBeNull();

    const search = screen.getByRole("searchbox", { name: "Search tasks" });
    await userEvent.type(search, "Project scene");
    const results = within(screen.getByRole("region", { name: "Task search results" }));
    await userEvent.click(await results.findByRole("button", { name: "Load more" }));
    const result = () => results.getByRole("button", { name: task.display_title });
    await results.findByRole("button", { name: task.display_title });
    expect(within(result()).getByTitle("Manual task")).toBeDefined();

    const event = { schema_version: 1 as const, task_session_id: id, project_id: PROJECT_WORKSPACE_ID,
      kind: "agent" as const, phase: "conversing" as const, updated_at: updatedAt, timestamp: updatedAt, revision: 3 };
    const older = { ...event, kind: "manual" as const, revision: 2 };
    act(() => onActivity.mock.lastCall?.[0](event));
    act(() => onActivity.mock.lastCall?.[0](older));
    expect(within(result()).getByTitle("Smart task").querySelector("svg.lucide-message-square")).not.toBeNull();
    expect(search).toHaveProperty("value", "Project scene");
    expect(list.mock.calls.filter(([query]) => query.search)).toHaveLength(2);

    await userEvent.clear(search);
    expect(within(row()).getByTitle("Smart task").querySelector("svg.lucide-message-square")).not.toBeNull();
    expect(row().closest("[data-task-session-id]")?.getAttribute("data-task-session-id")).toBe(id);
  } finally {
    workbench.unmount();
  }
});

it("edits a manual work through the shared editor and conversation surface without creating another task", async () => {
  const harness = createApiHarness(), id = `task_session_${"m".repeat(26)}`;
  let current = taskSessionDetailViewSchema.parse({
    schema_version: 1, task_session_id: id, kind: "manual", phase: "idle", display_title: "Original manual work", output_policy: "global",
    revision: 4, created_at: "2026-10-05T00:00:00.000Z", updated_at: "2026-10-05T00:00:00.000Z", agent_attempt_ids: [], conversation: [],
    manual_draft: {kind: "motion", prompt: "Original camera movement"}, runs: [{task_id: "task_original_manual", ordinal: 1, selected: true, status: "completed", artifact_available: true, updated_at: "2026-10-05T00:00:00.000Z"}],
    creation: {schema_version: 2, task_session_id: id, creation_id: "work_original_manual", aggregate_revision: 2, document_revision: 3, current_stage: "final", current_mode: "direct", phase: "working", recoverable_status: {code: "ready_to_continue", label: "Ready to continue"}, artifact_previews: {items: [], offset: 0, total_count: 0}, confirmations: {items: [], offset: 0, total_count: 0}},
  });
  const listeners = new Set<Parameters<OnePixApi["taskSession"]["subscribe"]>[1]>();
  const creationNewIntent = vi.fn<OnePixApi["taskSession"]["creationNewIntent"]>(async () => { current = {...current, kind: "agent", phase: "conversing", revision: current.revision + 1}; return current; });
  harness.api.taskSession = {
    approve: vi.fn(), cancel: vi.fn(), createAgent: vi.fn(), createManual: vi.fn(), delete: vi.fn(), generate: vi.fn(), reject: vi.fn(), send: vi.fn(), update: vi.fn(),
    creationBudgetExpand: vi.fn(), creationNewIntent, creationPolicy: vi.fn(), creationContinue: vi.fn(), creationEdit: vi.fn(), creationUndo: vi.fn(), creationRedo: vi.fn(), creationAssessment:vi.fn(),creationConfirmReview: vi.fn(), creationSeriesAdoption: vi.fn(),
    get: vi.fn(async () => current),
    list: vi.fn(async () => ({schema_version: 1 as const, items: [taskSessionSummaryViewSchema.parse({schema_version: 1, task_session_id: id, kind: current.kind, phase: current.phase, display_title: current.display_title, output_policy: current.output_policy, revision: current.revision, created_at: current.created_at, updated_at: current.updated_at, run_count: 1})]})),
    subscribe: (_sessionId, listener) => { listeners.add(listener); return () => {listeners.delete(listener);}; },
  };
  harness.api.agent.current = async () => ({availability: {available: true, capability_defaults: {}, planning_default: {model_id: "planning-model", profile_id: "provider_profile_01j00000000000000000000000", provider_id: "planning-provider"}, capability_catalog: [{alias: "Planning", capabilities: ["text"], planning_capability: "supported", supports_structured_json: true, model_display_name: "Planning model", model_id: "planning-model", profile_id: "provider_profile_01j00000000000000000000000", provider_display_name: "Planning provider", provider_id: "planning-provider"}]}, session: null});
  const workbench = renderWorkbench(harness);
  const sidebar = within(screen.getByTestId("project-sidebar"));
  const sidebarRow = await sidebar.findByRole("button", {name: "Original manual work"});
  expect(within(sidebarRow).getByTitle("Manual task")).toBeDefined();
  await userEvent.click(sidebarRow);
  const rerun = await screen.findByRole("button", {name: "Edit and generate again"});
  expect(screen.getByRole("button", {name: "Save changes"})).toBeDefined();
  expect(screen.queryByRole("button", {name: /^(Continue editing|Edit in conversation)$/u})).toBeNull();
  await userEvent.click(rerun);
  const manual = await screen.findByRole("switch", {name: "Manual parameters"});
  expect(manual.getAttribute("aria-checked")).toBe("true");
  expect((await screen.findByRole("textbox", {name: "Motion prompt"}) as HTMLTextAreaElement).value).toBe("Original camera movement");
  await userEvent.click(manual);
  expect(manual.getAttribute("aria-checked")).toBe("false");
  expect(await screen.findByRole("textbox", {name: "Message"})).toBeDefined();
  await waitFor(() => expect(screen.getAllByRole("button", {name: "Model settings"})).toHaveLength(1));
  await userEvent.click(manual);
  expect((await screen.findByRole("textbox", {name: "Motion prompt"}) as HTMLTextAreaElement).value).toBe("Original camera movement");
  await userEvent.click(manual);
  await waitFor(() => expect(listeners.size).toBe(1));
  current = {...current, revision: 7, creation: {...current.creation!, aggregate_revision: 8, document_revision: 9}};
  await act(async () => {for (const listener of listeners) listener({schema_version: 1, task_session_id: id, sequence: 1, timestamp: "2026-10-05T00:00:01.000Z", detail: current});});
  await pasteDraft(screen.getByRole("textbox", {name: "Message"}), "Retain this work and change the camera movement");
  expect(screen.getByRole("button", {name: "Start"})).toHaveProperty("disabled", false);
  await userEvent.click(screen.getByRole("button", {name: "Start"}));
  await waitFor(() => expect(creationNewIntent).toHaveBeenCalledOnce());
  expect(creationNewIntent.mock.calls[0]![0]).toMatchObject({task_session_id: id, expected_revision: 8, document_revision: 9, expected_metadata_revision: 7, message: "Retain this work and change the camera movement", creation_authorization: {execution_policy: {mode: "direct"}}});
  expect(current.creation?.creation_id).toBe("work_original_manual");
  expect(harness.api.taskSession.createAgent).not.toHaveBeenCalled();
  expect(harness.api.taskSession.createManual).not.toHaveBeenCalled();
  expect(harness.api.taskSession.send).not.toHaveBeenCalled();
  await screen.findByRole("heading", {name: "Original manual work"});
  await waitFor(() => expect(within(sidebar.getByRole("button", {name: "Original manual work"})).getByTitle("Smart task")).toBeDefined());
  expect(screen.queryByRole("switch", {name: "Manual parameters"})).toBeNull();
  workbench.unmount();
});

it("starts silent quick creation from the existing form without a speech provider", async () => {
  const harness = createApiHarness();
  harness.capabilityCatalog.mockResolvedValue({ ...CAPABILITY_CATALOG, entries: CAPABILITY_CATALOG.entries.filter(entry => entry.capability !== "speech") });
  const workbench = renderWorkbench(harness);
  await selectManualCreation();
  const narration = await screen.findByRole("checkbox", { name: "Generate narration" });
  await userEvent.click(narration);
  await userEvent.type(screen.getByRole("textbox", { name: "Script" }), "A silent visual story.");
  await waitFor(() => expect(screen.getByRole("button", { name: "Create" })).not.toHaveProperty("disabled", true));
  await userEvent.click(screen.getByRole("button", { name: "Create" }));
  await waitFor(() => expect(harness.start).toHaveBeenCalledTimes(1));
  expect(harness.start.mock.calls[0]?.[1]).toMatchObject({ input: { speech: null, authoring: { narration: false, visual_kind: "image" } } });
  workbench.unmount();
});

it("passes the chosen Qwen video-analysis model when selecting local assets", async () => {
  const harness = createApiHarness();
  const selection = { ...VISION_SELECTION, model_id: "qwen3.8-max" };
  harness.capabilityCatalog.mockResolvedValue({
    defaults: { ...CAPABILITY_CATALOG.defaults, vision: selection },
    entries: CAPABILITY_CATALOG.entries.map(entry => entry.capability === "vision" ? { ...entry, ...selection } : entry),
  });
  const workbench = renderWorkbench(harness);
  await selectManualCreation();
  await userEvent.click(creationSourceControl("Assets"));
  const selectAssets = await screen.findByRole("button", { name: "Select assets" });
  await waitFor(() => expect(selectAssets).not.toHaveProperty("disabled", true));
  await userEvent.click(selectAssets);
  await waitFor(() => expect(harness.resourceSelectAssets).toHaveBeenCalledWith(expect.any(String), selection));
  workbench.unmount();
});

it("starts silent asset creation with selected local media and no speech provider", async () => {
  const harness = createApiHarness();
  harness.capabilityCatalog.mockResolvedValue({ ...CAPABILITY_CATALOG, entries: CAPABILITY_CATALOG.entries.filter(entry => entry.capability !== "speech") });
  const workbench = renderWorkbench(harness);
  await selectManualCreation();
  await userEvent.click(creationSourceControl("Assets"));
  await userEvent.click(await screen.findByRole("checkbox", { name: "Generate narration" }));
  const selectAssets = await screen.findByRole("button", { name: "Select assets" });
  await waitFor(() => expect(selectAssets).not.toHaveProperty("disabled", true));
  await userEvent.click(selectAssets);
  await screen.findByRole("list", { name: "Selected assets" });
  await waitFor(() => expect(screen.getByRole("button", { name: "Create" })).not.toHaveProperty("disabled", true));
  await userEvent.click(screen.getByRole("button", { name: "Create" }));
  await waitFor(() => expect(harness.start).toHaveBeenCalledTimes(1));
  expect(harness.start.mock.calls[0]?.[1]).toMatchObject({ pipeline_id: "asset-based", input: { speech: null, authoring: { narration: false } } });
  workbench.unmount();
});

function configurationAssetsControl(): HTMLElement {
  return within(screen.getByRole("navigation", { name: "Configuration" }))
    .getByRole("button", { name: "Assets" });
}

function creationSourceControl(name: string): HTMLElement {
  return within(screen.getByRole("group", { name: "Source type" }))
    .getByRole("button", { name });
}

async function readyForm(): Promise<void> {
  if (screen.queryByRole("combobox", { name: "Rendering style" }) === null) {
    await selectManualCreation();
  }
  const template = await screen.findByRole("combobox", { name: "Rendering style" });
  await waitFor(() => expect(
    [...(template as HTMLSelectElement).options]
      .some((option) => option.textContent?.startsWith("Editorial")),
  ).toBe(true));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Create" })).not.toHaveProperty(
      "disabled",
      true,
    ),
  );
}

async function selectManualCreation(): Promise<HTMLButtonElement> {
  const manual = await screen.findByRole("switch", { name: "Manual parameters" });
  await waitFor(() => expect((manual as HTMLButtonElement).disabled).toBe(false));
  if (manual.getAttribute("aria-checked") !== "true") {
    await userEvent.click(manual);
  }
  return manual as HTMLButtonElement;
}

function emit(harness: ApiHarness, event: TaskEvent): void {
  const subscription = harness.subscriptions.at(-1);
  if (subscription === undefined) {
    throw new Error("Task subscription is unavailable");
  }
  act(() => subscription.listener(event));
}

function emitBatch(harness: ApiHarness, activity: BatchActivity): void {
  const subscription = harness.batchSubscriptions.at(-1);
  if (subscription === undefined) {
    throw new Error("Batch subscription is unavailable");
  }
  act(() => subscription.listener(activity));
}

beforeAll(async () => {
  App = (await import("../src/renderer/src/App.js")).default;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: 1_280,
  });
});

it("shows a global update badge and dismisses trusted nonmodal reminders across navigation", async () => {
  const harness = createApiHarness();
  const listeners = new Set<(status: UpdateStatusV1) => void>();
  const available = { current_version: "0.1.0", schema_version: 1, state: "available",
    version: "0.2.0" } as const;
  const ready = { ...available, state: "ready", version: "0.3.0", reminder: true } as const;
  let current: UpdateStatusV1 = available;
  harness.api.updates.get = async () => current;
  harness.api.updates.subscribe = listener => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  harness.api.updates.dismissReminder = vi.fn(async () => {
    current = available;
    return current;
  });
  harness.api.updates.restartAndInstall = vi.fn(async () => ready);
  const emit = (status: UpdateStatusV1) => act(() => {
    for (const listener of listeners) listener(status);
  });
  const workbench = renderWorkbench(harness);

  const settings = screen.getByRole("button", { name: "Settings" });
  expect(await within(settings).findByText("Update available")).toBeTruthy();
  expect(screen.queryByRole("complementary", { name: "Update reminder" })).toBeNull();
  const reminder = { ...available, reminder: true } as const;
  current = reminder;
  emit(reminder);
  const notice = await screen.findByRole("complementary", { name: "Update reminder" });
  expect(within(notice).getByText("Version 0.2.0 is available.")).toBeTruthy();
  expect(within(notice).getByRole("button", { name: "Download update" })).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  await userEvent.click(within(notice).getByRole("button", { name: "Later" }));
  expect(harness.api.updates.dismissReminder).toHaveBeenCalledOnce();
  await userEvent.click(settings);
  emit(reminder);
  expect(screen.queryByRole("complementary", { name: "Update reminder" })).toBeNull();
  expect(within(settings).getByText("Update available")).toBeTruthy();
  expect(listeners.size).toBe(1);
  workbench.unmount();
  expect(listeners.size).toBe(0);

  const reloaded = renderWorkbench(harness);
  const reloadedSettings = screen.getByRole("button", { name: "Settings" });
  expect(await within(reloadedSettings).findByText("Update available")).toBeTruthy();
  expect(screen.queryByRole("complementary", { name: "Update reminder" })).toBeNull();

  emit(ready);
  expect(await within(reloadedSettings).findByText("Update ready")).toBeTruthy();
  const readyNotice = await screen.findByRole("complementary", { name: "Update reminder" });
  await userEvent.click(within(readyNotice).getByRole("button", { name: "Restart and install" }));
  expect(harness.api.updates.restartAndInstall).toHaveBeenCalledOnce();
  emit(ready);
  expect(screen.queryByRole("complementary", { name: "Update reminder" })).toBeNull();
  reloaded.unmount();
  expect(listeners.size).toBe(0);
});

it("defaults automatic update downloads on and persists the Settings switch", async () => {
  const harness = createApiHarness();
  let current = { ui_language: "en-US" } as Record<string, string | boolean>;
  harness.api.settings.get = async () => current;
  harness.api.settings.update = vi.fn(async settings => {
    current = { ui_language: "en-US", update_auto_download: settings.update_auto_download === true };
    return current;
  });
  const workbench = renderSettingsWorkbench(harness);
  const getSwitch = () => screen.getByRole("switch", { name: "Automatically download updates" }) as HTMLInputElement;
  await waitFor(() => expect(getSwitch().disabled).toBe(false));
  expect(getSwitch().checked).toBe(true);
  await userEvent.click(getSwitch());
  await waitFor(() => expect(harness.api.settings.update).toHaveBeenCalledWith({
    ui_language: "en-US", update_auto_download: false,
  }));
  workbench.unmount();
  const relaunched = renderSettingsWorkbench(harness);
  await waitFor(() => expect(getSwitch().disabled).toBe(false));
  expect(getSwitch().checked).toBe(false);
  relaunched.unmount();
});

function workflowKey(entry: {
  readonly descriptor: {
    readonly model_id: string;
    readonly provider_id: string;
    readonly workflow_id: string;
  };
}): string {
  const { model_id, provider_id, workflow_id } = entry.descriptor;
  return JSON.stringify([
    provider_id === "runninghub"
      ? RUNNINGHUB_PROFILE.profile_id
      : COMFYUI_PROFILE.profile_id,
    provider_id,
    model_id,
    workflow_id,
  ]);
}

function exactSelectionKey(selection: {
  readonly model_id: string;
  readonly profile_id: string;
  readonly provider_id: string;
  readonly workflow_id?: string | undefined;
}): string {
  return JSON.stringify([
    selection.profile_id,
    selection.provider_id,
    selection.model_id,
    selection.workflow_id ?? null,
  ]);
}

const BATCH_DRAFT = {
  catalog: CAPABILITY_CATALOG.entries,
  narrationMaxWords: 24,
  narrationMinWords: 8,
  nScenes: 3,
  speech: { mode: "direct" as const, selection: SPEECH_SELECTION },
  text: "  First topic  \n\nSecond topic\n ",
  textSelection: TEXT_SELECTION,
  titlePrefix: "  Series  ",
  visual: { ...IMAGE_SELECTION, max_prompt_words: 60, min_prompt_words: 30 },
} as const;

describe("Batch Quick Create", () => {
  it("trims ordered lines, enforces every transport budget, and deep-freezes input", () => {
    const input = createBatchInput(BATCH_DRAFT);

    expect(input).toEqual({
      configuration: {
        n_scenes: 3,
        narration_max_words: 24,
        narration_min_words: 8,
        speech: { mode: "direct", selection: SPEECH_SELECTION },
        text_selection: TEXT_SELECTION,
        visual: { ...IMAGE_SELECTION, max_prompt_words: 60, min_prompt_words: 30 },
      },
      schema_version: 2,
      title_prefix: "Series",
      topics: ["First topic", "Second topic"],
    });
    expect(Object.isFrozen(input)).toBe(true);
    expect(Object.isFrozen(input.configuration)).toBe(true);
    expect(Object.isFrozen(input.configuration.visual)).toBe(true);
    expect(Object.isFrozen(input.topics)).toBe(true);

    const invalidDrafts = [
      { ...BATCH_DRAFT, text: " \n\t " },
      { ...BATCH_DRAFT, text: Array.from({ length: 101 }, (_, index) => `Topic ${String(index)}`).join("\n") },
      { ...BATCH_DRAFT, text: "x".repeat(10_001) },
      { ...BATCH_DRAFT, text: Array.from({ length: 11 }, () => "x".repeat(10_000)).join("\n") },
      { ...BATCH_DRAFT, titlePrefix: "x".repeat(201) },
      { ...BATCH_DRAFT, narrationMinWords: 25 },
      { ...BATCH_DRAFT, nScenes: 101 },
      { ...BATCH_DRAFT, visual: { max_prompt_words: 29, min_prompt_words: 30 } },
    ];
    for (const draft of invalidDrafts) {
      expect(() => createBatchInput(draft as typeof BATCH_DRAFT)).toThrow();
    }
  });

  it("retains the draft after validation and rejects a stale registered workflow", async () => {
    const harness = createApiHarness();
    harness.providerList.mockResolvedValueOnce([RUNNINGHUB_PROFILE]);
    const workbench = renderWorkbench(harness);
    await readyForm();
    await userEvent.click(screen.getByRole("button", { name: "Batch" }));
    const topics = await screen.findByRole("textbox", { name: "Topics" });
    await userEvent.type(topics, "First topic");
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Visual" }),
      exactSelectionKey(IMAGE_SELECTION),
    );
    const titlePrefix = screen.getByRole("textbox", { name: "Title prefix" });
    fireEvent.change(titlePrefix, { target: { value: "x".repeat(201) } });
    await userEvent.click(screen.getByRole("button", { name: "Create" }));
    await screen.findByText("Check the batch values");
    expect(topics).toHaveProperty("value", "First topic");
    expect(titlePrefix).toHaveProperty("value", "x".repeat(201));
    expect(harness.batchStart).not.toHaveBeenCalled();

    await userEvent.clear(titlePrefix);
    harness.capabilityCatalog.mockResolvedValueOnce({
      ...CAPABILITY_CATALOG,
      entries: CAPABILITY_CATALOG.entries.filter((entry) =>
        exactSelectionKey(entry) !== exactSelectionKey(IMAGE_SELECTION)
      ),
    });
    await userEvent.click(screen.getByRole("button", { name: "Settings" }));
    await userEvent.click(await screen.findByRole("button", {
      name: "RunningHub Workflows",
    }));
    await userEvent.click(screen.getByRole("button", { name: "Refresh workflows" }));
    await screen.findByText("Workflows refreshed");
    await userEvent.click(screen.getByRole("button", { name: "New task" }));
    await selectManualCreation();
    await userEvent.click(screen.getByRole("button", { name: "Batch" }));
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Visual" }))
      .toHaveProperty("value", ""));
    expect(screen.getByRole("button", { name: "Create" }))
      .toHaveProperty("disabled", true);
    expect(harness.batchStart).not.toHaveBeenCalled();
    workbench.unmount();
  });

  it("runs one immutable Batch lane, cancels it, and ignores stale activity", async () => {
    const workbench = renderWorkbench();
    await readyForm();
    await userEvent.click(screen.getByRole("button", { name: "Batch" }));
    await userEvent.type(
      await screen.findByRole("textbox", { name: "Topics" }),
      "Alpha\nBeta",
    );
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Visual" }),
      exactSelectionKey(IMAGE_SELECTION),
    );
    await userEvent.click(screen.getByRole("button", { name: "Create" }));

    await waitFor(() => expect(workbench.harness.batchStart).toHaveBeenCalledTimes(1));
    const submitted = workbench.harness.batchStart.mock.calls[0]?.[0];
    expect(workbench.harness.batchStart.mock.calls[0]?.[1]).toEqual(GLOBAL_WORKSPACE);
    expect(submitted?.topics).toEqual(["Alpha", "Beta"]);
    expect(Object.isFrozen(submitted)).toBe(true);
    expect(Object.isFrozen(submitted?.topics)).toBe(true);
    expect(workbench.harness.start).not.toHaveBeenCalled();
    expect(workbench.harness.batchSubscriptions[0]?.batchId).toBe("task_batch_a");
    expect(screen.getByRole("button", { name: "Script" })).toHaveProperty(
      "disabled",
      true,
    );

    emitBatch(workbench.harness, batchActivitySchema.parse({
      active_index: 0,
      batch_id: "task_batch_a",
      completed: 0,
      items: [
        { index: 0, status: "running", task_id: "task_child_alpha" },
        { index: 1, status: "pending" },
      ],
      phase: "running",
      schema_version: 1,
      total: 2,
    }));
    expect(screen.getByText("Alpha")).toBeDefined();
    expect(screen.getByText("Beta")).toBeDefined();
    expect(
      screen.getByRole("list", { name: "Batch items" }).querySelectorAll("li"),
    ).toHaveLength(2);
    expect(document.querySelector(".batch-progress-list article")).toBeNull();
    expect(screen.getByLabelText("Batch activity").textContent)
      .not.toMatch(/task_child_alpha|output|\/private/iu);

    await userEvent.click(screen.getByRole("button", { name: "Cancel batch" }));
    expect(workbench.harness.batchCancel).toHaveBeenCalledWith("task_batch_a");
    emitBatch(workbench.harness, batchActivitySchema.parse({
      active_index: null,
      batch_id: "task_batch_a",
      completed: 2,
      items: [
        {
          error: { code: "TASK_CANCELLED", message: "Task cancelled", retryable: false },
          index: 0,
          status: "cancelled",
          task_id: "task_child_alpha",
        },
        { index: 1, status: "not_started" },
      ],
      phase: "cancelled",
      schema_version: 1,
      total: 2,
    }));
    expect(workbench.harness.batchSubscriptions[0]?.dispose).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Script" })).not.toHaveProperty(
      "disabled",
      true,
    );

    await userEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(workbench.harness.batchSubscriptions).toHaveLength(2));
    const staleListener = workbench.harness.batchSubscriptions[0]!.listener;
    act(() => staleListener(batchActivitySchema.parse({
      active_index: null,
      batch_id: "task_batch_a",
      completed: 0,
      error: { code: "STORAGE_FAILED", message: "Stale batch", retryable: false },
      items: [
        { index: 0, status: "pending" },
        { index: 1, status: "pending" },
      ],
      phase: "failed",
      schema_version: 1,
      total: 2,
    })));
    expect(screen.queryByText("Stale batch")).toBeNull();
    workbench.unmount();
    expect(workbench.harness.batchSubscriptions[1]?.dispose).toHaveBeenCalledTimes(1);
  });
});

describe("Standard Quick Create", () => {
  it("requires one exact profile-scoped voice before starting a Direct TTS task", async () => {
    const harness = createApiHarness();
    harness.capabilityCatalog.mockResolvedValue({
      ...CAPABILITY_CATALOG,
      entries: CAPABILITY_CATALOG.entries.map((entry) =>
        entry.capability === "speech" &&
          exactSelectionKey(entry) === exactSelectionKey(SPEECH_SELECTION)
          ? { ...entry, voice_catalog: "profile-scoped" as const }
          : entry
      ),
    });
    harness.voices.mockResolvedValue({
      catalog: {
        model_id: SPEECH_SELECTION.model_id,
        profile_id: SPEECH_SELECTION.profile_id,
        provider_id: SPEECH_SELECTION.provider_id,
        revision: 1,
        schema_version: 1,
        stale: false,
        voices: [{
          display_name: "Studio Narrator",
          locales: ["en-US"],
          model_id: SPEECH_SELECTION.model_id,
          profile_id: SPEECH_SELECTION.profile_id,
          provider_id: SPEECH_SELECTION.provider_id,
          verified: true,
          voice_id: "studio-narrator",
        }],
      },
      custom_voice_id_allowed: false,
    });
    const workbench = renderWorkbench(harness);
    if (screen.queryByRole("combobox", { name: "Template" }) === null) {
      await selectManualCreation();
    }

    const voice = await screen.findByRole("combobox", { name: "Voice" });
    expect(harness.voices).toHaveBeenCalledWith(
      SPEECH_SELECTION.profile_id,
      SPEECH_SELECTION.model_id,
    );
    expect(screen.getByRole("button", { name: "Create" }))
      .toHaveProperty("disabled", true);
    await userEvent.selectOptions(voice, "studio-narrator");
    await userEvent.type(screen.getByRole("textbox", { name: "Script" }), "Exact voice task");
    await waitFor(() => expect(screen.getByRole("button", { name: "Create" }))
      .not.toHaveProperty("disabled", true));
    await userEvent.click(screen.getByRole("button", { name: "Create" }));

    await waitFor(() => expect(harness.start).toHaveBeenCalledTimes(1));
    expect(harness.start.mock.calls[0]?.[1]).toMatchObject({
      input: { speech: { voice_id: "studio-narrator" } },
    });
    workbench.unmount();
  });

  it("keeps New Task free of an application or task status bar", () => {
    const workbench = renderWorkbench();
    expect(document.querySelector(".brand-icon")).toBeNull();
    expect(screen.queryByRole("banner", { name: "Workspace header" })).toBeNull();
    expect(screen.queryByLabelText("Task resource status")).toBeNull();
    workbench.unmount();
  });

  it("routes New Task, Assets, and Settings while keeping group labels static", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1_280 });
    const style = await createSharedStyleHarness();
    const workbench = renderWorkbench(style.harness);
    await readyForm();

    expect(screen.queryByRole("banner", { name: "Workspace header" })).toBeNull();
    expect(screen.getByRole("navigation", { name: "Project navigation" }))
      .toBeDefined();
    expect(screen.getByTestId("project-sidebar")).toBeDefined();
    expect(screen.getByRole("complementary", { name: "Workspace context" }))
      .toBeDefined();
    expect(document.querySelectorAll('[data-side="sidebar"], [data-side="rightbar"]')).toHaveLength(2);
    const activePanel = () => within(screen.getByRole("main", { name: "onePix workbench" }));
    expect(activePanel().getByRole("heading", { name: "Quick Create" }))
      .toBeDefined();
    expect(activePanel().queryByRole("heading", { name: "History" })).toBeNull();

    await userEvent.click(configurationAssetsControl());
    expect(await activePanel().findByRole("heading", { name: "Assets" }))
      .toBeDefined();
    expect(activePanel().getByRole("tab", { name: "Materials" }).getAttribute("aria-selected")).toBe("true");
    await userEvent.click(activePanel().getByRole("tab", { name: "Styles" }));
    expect(activePanel().getByRole("tab", { name: "Styles" }).getAttribute("aria-selected")).toBe("true");
    const context = screen.getByRole("complementary", { name: "Workspace context" });
    expect(activePanel().queryByTestId("style-preview-media")).toBeNull();
    const preview = await within(context).findByTestId("style-preview-media");
    await waitFor(() => {
      expect(preview.querySelector("video")?.getAttribute("src")).toBe(style.video.url);
      expect(preview.querySelector("video")?.getAttribute("poster")).toBe(style.thumbnail.url);
    });
    expect(within(context).queryByRole("heading", { name: "Utility" })).toBeNull();
    const styleRow = (await activePanel().findByRole("button", { name: "Select Documentary" }))
      .closest("tr");
    expect(styleRow).not.toBeNull();
    await userEvent.click(within(styleRow!).getByRole("button", { name: "Use for task" }));
    expect(await activePanel().findByRole("heading", { name: "Quick Create" }))
      .toBeDefined();

    const otherGroupLabel = screen.getByText("Other");
    expect(otherGroupLabel.closest(".project-row-label")?.tagName).toBe("SPAN");
    expect(screen.queryByRole("button", { name: "Other" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Collapse Other" }));
    expect(activePanel().getByRole("heading", { name: "Quick Create" })).toBeDefined();
    expect(activePanel().queryByRole("heading", { name: "History" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "New task" }));
    expect(await activePanel().findByRole("heading", { name: "Quick Create" })).toBeDefined();

    await userEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(await activePanel().findByRole("heading", { name: "Model providers" }))
      .toBeDefined();
    expect(activePanel().queryByRole("heading", { name: "Cache" })).toBeNull();
    expect(activePanel().queryByRole("heading", { name: "History" })).toBeNull();
    const utility = within(context).getByRole("heading", { name: "Utility" });
    const projectInformation = within(context).getByRole("region", {
      name: "About onePix",
    });
    expect(activePanel().queryByRole("heading", { name: "Updates" })).toBeNull();
    expect(within(projectInformation).getByRole("heading", { name: "Updates" }))
      .toBeDefined();
    expect(within(projectInformation).getByText("Current version 0.1.0"))
      .toBeDefined();
    expect(within(projectInformation).getByRole("button", {
      name: "Check for updates",
    })).toBeDefined();
    expect(utility.compareDocumentPosition(projectInformation) &
      Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(projectInformation).getByRole("img", {
      name: "onePix / 一素 project icon",
    })).toBeDefined();
    expect(within(projectInformation).getByText(
      "https://github.com/OnePix-ai/onePix",
    )).toBeDefined();

    expect(screen.queryByRole("button", { name: "Memory" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Knowledge" }));
    expect(await activePanel().findByRole("heading", { name: "Knowledge" })).toBeDefined();
    expect(within(context).getByRole("region", { name: "Knowledge" })).toBeDefined();
    await userEvent.click(screen.getByRole("button", { name: "Skill library" }));
    expect(await activePanel().findByRole("heading", { name: "Skill library" })).toBeDefined();
    expect(within(context).getByRole("region", { name: "Skill library" })).toBeDefined();
    workbench.unmount();
  });

  it("detects CLI Skill targets from settings and retries only the agents still awaiting installation", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1_280 });
    const harness = createApiHarness();
    const install = vi.fn<NonNullable<OnePixApi["cliSkill"]>["install"]>()
      .mockResolvedValueOnce({ installed: ["codex"] })
      .mockResolvedValueOnce({ installed: ["claude"] });
    const status = vi.fn<NonNullable<OnePixApi["cliSkill"]>["status"]>()
      .mockResolvedValueOnce({ mode: "development", agents: [] })
      .mockResolvedValue({
        mode: "development",
        agents: [
          { id: "codex", label: "Codex", installed: true },
          { id: "claude", label: "Claude Code", installed: false },
          { id: "cursor", label: "Cursor", installed: false },
          { id: "doubao", label: "豆包工作", installed: false, can_install: false },
        ],
      });
    harness.api.cliSkill = { status, install, download: async () => ({ saved: false }) };
    const workbench = renderSettingsWorkbench(harness);
    const context = screen.getByRole("complementary", { name: "Workspace context" });
    const card = within(context).getByRole("region", { name: "CLI Skill" });
    expect(await within(card).findByText("The development Skill uses the onePix CLI built from the current source checkout.")).toBeDefined();
    expect(within(card).getByText("onepix-cli-dev")).toBeDefined();
    expect(within(screen.getByRole("main")).queryByRole("region", { name: "CLI Skill" })).toBeNull();

    const user = userEvent.setup();
    const openInstall = within(card).getByRole("button", { name: "Install" });
    await user.click(openInstall);
    const dialog = within(screen.getByRole("dialog", { name: "Install CLI Skill" }));
    const submit = dialog.getByRole("button", { name: "Install for selected agents" });
    expect(submit).toHaveProperty("disabled", true);
    const codex = await dialog.findByRole("checkbox", { name: "Codex" });
    const claude = dialog.getByRole("checkbox", { name: "Claude Code" });
    const cursor = dialog.getByRole("checkbox", { name: "Cursor" });
    expect(dialog.queryByRole("checkbox", { name: "豆包工作" })).toBeNull();
    expect(dialog.getAllByText("Installed")).toHaveLength(1);
    await user.click(codex);
    await user.click(claude);
    await user.click(submit);

    expect(install).toHaveBeenNthCalledWith(1, ["codex", "claude"]);
    expect((await dialog.findByRole("alert")).textContent).toContain("CLI Skill could not be installed for some agents.");
    expect(codex).toHaveProperty("checked", false);
    expect(claude).toHaveProperty("checked", true);
    expect(cursor).toHaveProperty("checked", false);
    await user.click(submit);

    expect(install).toHaveBeenNthCalledWith(2, ["claude"]);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Install CLI Skill" })).toBeNull());
    expect(document.activeElement).toBe(openInstall);
    expect(await within(card).findByText("CLI Skill installed.")).toBeDefined();
    expect(status).toHaveBeenCalledTimes(2);
    workbench.unmount();
  });

  it("exports the packaged CLI Skill through the desktop save flow and treats cancellation as idle", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1_280 });
    const harness = createApiHarness();
    const download = vi.fn<NonNullable<OnePixApi["cliSkill"]>["download"]>()
      .mockResolvedValueOnce({ saved: false })
      .mockResolvedValueOnce({ saved: true });
    harness.api.cliSkill = {
      status: async () => ({ mode: "packaged", agents: [] }),
      install: vi.fn(),
      download,
    };
    const workbench = renderSettingsWorkbench(harness);
    const context = screen.getByRole("complementary", { name: "Workspace context" });
    const card = within(context).getByRole("region", { name: "CLI Skill" });
    expect(await within(card).findByText("The release Skill uses the local onePix CLI.")).toBeDefined();
    expect(within(card).getByText("onepix-cli")).toBeDefined();

    const user = userEvent.setup();
    const save = within(card).getByRole("button", { name: "Download" });
    await user.click(save);
    expect(download).toHaveBeenCalledTimes(1);
    expect(within(card).queryByText("CLI Skill package saved.")).toBeNull();
    expect(within(card).queryByRole("alert")).toBeNull();
    await user.click(save);
    expect(download).toHaveBeenCalledTimes(2);
    expect(await within(card).findByText("CLI Skill package saved.")).toBeDefined();

    await user.click(within(card).getByRole("button", { name: "Install" }));
    const dialog = within(screen.getByRole("dialog", { name: "Install CLI Skill" }));
    expect(await dialog.findByText("No supported agents were detected. Download the Skill to install it manually.")).toBeDefined();
    await user.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Install CLI Skill" })).toBeNull();
    workbench.unmount();
  });

  it("opens and closes the responsive style preview through a named context trigger", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 900 });
    const style = await createSharedStyleHarness();
    const workbench = renderWorkbench(style.harness);
    await readyForm();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Open sidebar" }));
    await user.click(configurationAssetsControl());
    const main = screen.getByRole("main", { name: "onePix workbench" });
    expect(await within(main).findByRole("heading", { name: "Assets" }))
      .toBeDefined();
    expect(within(main).getByRole("tab", { name: "Materials" }).getAttribute("aria-selected")).toBe("true");
    await user.click(within(main).getByRole("tab", { name: "Styles" }));
    expect(within(main).getByRole("tab", { name: "Styles" }).getAttribute("aria-selected")).toBe("true");

    const trigger = screen.getByRole("button", { name: "Open Assets" });
    expect(screen.queryByRole("button", { name: "Open files" })).toBeNull();
    await user.click(trigger);

    const drawer = screen.getByRole("dialog", { name: "Assets" });
    expect(within(main).queryByTestId("style-preview-media")).toBeNull();
    const preview = await within(drawer).findByTestId("style-preview-media");
    await waitFor(() => {
      expect(preview.querySelector("video")?.getAttribute("src")).toBe(style.video.url);
      expect(preview.querySelector("video")?.getAttribute("poster")).toBe(style.thumbnail.url);
    });
    await user.click(within(drawer).getByRole("button", {
      name: "Collapse detail panel",
    }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Assets" })).toBeNull();
    });
    expect(document.activeElement).toBe(trigger);
    workbench.unmount();
  });

  it("keeps Updates and CLI Skill inside the About drawer at 390px", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 900 });
    const workbench = renderWorkbench();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Open sidebar" }));
    await user.click(screen.getByRole("button", { name: "Settings" }));
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    fireEvent(window, new Event("resize"));
    const main = screen.getByRole("main", { name: "onePix workbench" });
    await waitFor(() => expect(main.getAttribute("data-layout")).toBe("compact"));
    expect(within(main).queryByRole("heading", { name: "Updates" })).toBeNull();

    const trigger = screen.getByRole("button", { name: "Open Utility" });
    await user.click(trigger);
    const drawer = screen.getByRole("dialog", { name: "Utility" });
    const about = within(drawer).getByRole("region", { name: "About onePix" });
    expect(within(about).getByRole("heading", { name: "Updates" })).toBeDefined();
    expect(within(about).getByText("Current version 0.1.0")).toBeDefined();
    expect(within(about).getByRole("button", { name: "Check for updates" }))
      .toBeDefined();

    const cliSkill = within(about).getByRole("region", { name: "CLI Skill" });
    const install = within(cliSkill).getByRole("button", { name: "Install" });
    await user.click(install);
    expect(await screen.findByRole("dialog", { name: "Install CLI Skill" })).toBeDefined();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Install CLI Skill" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "Utility" })).toBe(drawer);
    expect(document.activeElement).toBe(install);

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Utility" })).toBeNull());
    expect(document.activeElement).toBe(trigger);
    workbench.unmount();
  });

  it("integrates the real project sidebar and project-aware New Task without replacing the resizable shell", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1_280 });
    const harness = createApiHarness();
    const workbench = renderWorkbench(harness);
    const user = userEvent.setup();

    expect(await screen.findByText("Projects")).toBeDefined();
    expect(screen.getByRole("button", { name: "New task" })).toBeDefined();
    expect(screen.getByText("Other")).toBeDefined();
    expect(screen.getByTestId("configuration-nav").textContent)
      .toContain("AssetsKnowledgeSkill librarySettings");
    expect(document.querySelectorAll('[data-side="sidebar"], [data-side="rightbar"]')).toHaveLength(2);

    await user.click(await screen.findByRole("button", {
      name: "Create a task in Spring launch",
    }));
    expect(screen.getByRole("combobox", { name: "Project" }))
      .toHaveProperty("value", PROJECT_WORKSPACE_ID);
    expect(window.location.hash).toBe("#tasks");

    const taskTitle = screen.getByRole("textbox", { name: "Name" });
    await user.clear(taskTitle);
    await user.type(taskTitle, "Spring campaign short");
    expect(document.activeElement).toBe(taskTitle);
    expect(taskTitle).toHaveProperty("value", "Spring campaign short");
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Project" }),
      PROJECT_WORKSPACE_ID,
    );
    await selectManualCreation();
    await readyForm();
    await user.type(screen.getByRole("textbox", { name: "Script" }), "A focused launch story.");
    await user.type(screen.getByRole("textbox", { name: "Title" }), "Launch story");
    await user.click(screen.getByRole("button", { name: "Create" }));

    await waitFor(() => expect(harness.start).toHaveBeenCalledWith(
      "task_quick_a",
      expect.objectContaining({ pipeline_id: "standard" }),
      {
        display_title: "Spring campaign short",
        output_policy: "project",
        project_id: PROJECT_WORKSPACE_ID,
      },
    ));
    expect(screen.getByRole("combobox", { name: "Project" }))
      .toHaveProperty("disabled", true);
    expect(document.querySelector("#templates")).toBeNull();
    expect(document.querySelector("#history")).toBeNull();
    expect(document.querySelector("#settings")).toBeNull();
    expect(screen.getByRole("heading", { name: "Project files" })).toBeDefined();
    workbench.unmount();
  });


  it("loads one prepared document and switches generate/fixed conditional controls", async () => {
    const workbench = renderWorkbench();
    await readyForm();

    expect(workbench.harness.prepare).toHaveBeenCalledTimes(1);
    expect(workbench.harness.listTemplates).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Generate" }).getAttribute("aria-pressed"))
      .toBe("true");
    expect(screen.getByRole("spinbutton", { name: "Scenes" })).toBeDefined();
    expect(screen.queryByRole("combobox", { name: "Split mode" })).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Fixed" }));
    expect(screen.getByRole("button", { name: "Fixed" }).getAttribute("aria-pressed"))
      .toBe("true");
    expect(screen.queryByRole("spinbutton", { name: "Scenes" })).toBeNull();
    expect(screen.getByRole("combobox", { name: "Split mode" })).toBeDefined();
    expect(document.querySelectorAll("details")).toHaveLength(1);
    workbench.unmount();
  });

  it("immediately enters Quick Create from one exact render style", async () => {
    const style = await createSharedStyleHarness();
    const harness = style.harness;
    type Detail = Awaited<ReturnType<OnePixApi["taskSession"]["get"]>>;
    let persisted: Detail | undefined;
    const getSaved = (id: Detail["task_session_id"]): Detail => {
      if (!persisted || persisted.task_session_id !== id) throw new Error("Unknown fixture session");
      return persisted;
    };
    const unexpected = async (): Promise<never> => {
      throw new Error("Unexpected task session mutation in direct Style Use");
    };
    const createAgent = vi.fn<OnePixApi["taskSession"]["createAgent"]>(async request => {
      expect(persisted).toBeUndefined();
      persisted = taskSessionDetailViewSchema.parse({
        schema_version: 1, task_session_id: request.task_session_id,
        kind: "agent", phase: "draft", revision: 0,
        display_title: request.display_title, output_policy: request.output_policy,
        ...(request.project_id ? { project_id: request.project_id } : {}),
        agent_composition: request.agent_composition,
        created_at: "2026-10-05T00:00:00.000Z", updated_at: "2026-10-05T00:00:00.000Z",
        agent_attempt_ids: [], conversation: [], runs: [],
      });
      return persisted;
    });
    const send = vi.fn<OnePixApi["taskSession"]["send"]>(async request => {
      const current = getSaved(request.task_session_id);
      expect(request.expected_revision).toBe(current.revision);
      persisted = taskSessionDetailViewSchema.parse({
        ...current, phase: "conversing", revision: current.revision + 1,
      });
      return persisted;
    });
    const generate = vi.fn<OnePixApi["taskSession"]["generate"]>(unexpected);
    const approve = vi.fn<OnePixApi["taskSession"]["approve"]>(unexpected);
    const creationConfirmReview = vi.fn<OnePixApi["taskSession"]["creationConfirmReview"]>(unexpected);
    harness.api.taskSession = {
      createAgent, send, generate, approve, creationConfirmReview, creationAssessment:vi.fn(unexpected), creationSeriesAdoption: vi.fn(unexpected),
      createManual: vi.fn(unexpected), cancel: vi.fn(unexpected), delete: vi.fn(unexpected),
      reject: vi.fn(unexpected), update: vi.fn(unexpected),
      creationBudgetExpand: vi.fn(unexpected), creationNewIntent: vi.fn(unexpected),
      creationPolicy: vi.fn(unexpected), creationContinue: vi.fn(unexpected),
      creationEdit: vi.fn(unexpected), creationUndo: vi.fn(unexpected), creationRedo: vi.fn(unexpected),
      get: vi.fn(async request => getSaved(request.task_session_id)),
      list: vi.fn(async request => ({
        schema_version: 1 as const,
        items: persisted && (request.project_id ?? undefined) === persisted.project_id
          ? [taskSessionSummaryViewSchema.parse({
            schema_version: 1, task_session_id: persisted.task_session_id,
            kind: persisted.kind, phase: persisted.phase, revision: persisted.revision,
            display_title: persisted.display_title, output_policy: persisted.output_policy,
            ...(persisted.project_id ? { project_id: persisted.project_id } : {}),
            created_at: persisted.created_at, updated_at: persisted.updated_at,
            run_count: persisted.runs.length,
          })] : [],
      })),
      subscribe: vi.fn(() => () => undefined),
    };
    harness.api.agent = {
      ...harness.api.agent,
      current: vi.fn(async () => ({
        schema_version: 1 as const,
        session: null,
        availability: {
          available: true as const,
          capability_catalog: [{
            alias: "Studio", capabilities: ["text" as const],
            planning_capability: "supported" as const,
            model_display_name: "Planning model", model_id: "gpt-4.1-mini",
            profile_id: PROVIDER_PROFILE.profile_id, provider_display_name: "Studio",
            provider_id: "openai-compatible",
          }],
          capability_defaults: {},
          planning_default: {
            model_id: "gpt-4.1-mini", profile_id: PROVIDER_PROFILE.profile_id,
            provider_id: "openai-compatible",
          },
        },
      })),
    };
    const workbench = renderWorkbench(harness);
    const user = userEvent.setup();
    await screen.findByRole("textbox", { name: "Describe what you want to create" });

    expect(document.querySelector("#templates")).toBeNull();
    expect(document.querySelector("#tasks")).not.toBeNull();
    await user.click(configurationAssetsControl());
    expect(document.querySelector("#tasks")).toBeNull();
    await user.click(screen.getByRole("tab", { name: "Styles" }));
    const styles = screen.getByTestId("render-style-workbench");
    const select = await within(styles).findByRole("button", { name: "Select Documentary" });
    await user.click(select);
    const styleRow = select.closest("tr");
    expect(styleRow).not.toBeNull();
    await user.click(within(styleRow!).getByRole("button", { name: "Use for task" }));

    expect(window.location.hash).toBe("#tasks");
    expect(document.querySelector("#tasks")).not.toBeNull();
    expect(screen.queryByTestId("render-style-workbench")).toBeNull();
    await screen.findByRole("textbox", { name: "Describe what you want to create" });
    expect(screen.queryByRole("combobox", { name: "Creation mode" })).toBeNull();
    await pasteDraft(screen.getByRole("textbox", {
      name: "Describe what you want to create",
    }), "Reuse this style. Generate directly.");
    await user.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(createAgent).toHaveBeenCalledTimes(1);
    const request = createAgent.mock.calls[0]![0];
    const exactRef = {
      kind: "style", scope: style.ref.scope, id: style.ref.id,
      revision: style.ref.revision, digest: style.ref.digest,
    };
    expect(request.agent_composition).toEqual({
      schema_version: 3,
      source_selections: { knowledge: [], skills: [], style: {schema_version:1,preset:exactRef} },
    });
    expect(request.creation_authorization?.execution_policy).toEqual({ mode: "direct" });
    expect(persisted?.agent_composition).toEqual(request.agent_composition);
    expect(send).toHaveBeenCalledWith({
      schema_version: 1, task_session_id: request.task_session_id,
      expected_revision: 0, idempotency_key: expect.any(String), message: "Reuse this style. Generate directly.",
    });
    expect(generate).not.toHaveBeenCalled();
    expect(approve).not.toHaveBeenCalled();
    expect(creationConfirmReview).not.toHaveBeenCalled();
    expect(harness.start).not.toHaveBeenCalled();
    workbench.unmount();
  });

  it("clears the optional rendering style while retaining a background default for Manual creation", async () => {
    const workbench = renderWorkbench();
    await readyForm();
    const style = screen.getByRole("combobox", { name: "Rendering style" });
    const explicitStyle = JSON.stringify([
      TEMPLATE.id,
      TEMPLATE.version,
      TEMPLATE.digest,
    ]);

    expect(within(style).getByRole("option", { name: "—" })).toBeDefined();
    await userEvent.selectOptions(style, explicitStyle);
    await userEvent.selectOptions(style, "");
    expect(style).toHaveProperty("value", "");
    await userEvent.type(
      screen.getByRole("textbox", { name: "Script" }),
      "Use the system rendering default.",
    );
    await waitFor(() => expect(screen.getByRole("button", { name: "Create" }))
      .not.toHaveProperty("disabled", true));
    await userEvent.click(screen.getByRole("button", { name: "Create" }));

    await waitFor(() => expect(workbench.harness.start).toHaveBeenCalledTimes(1));
    expect(workbench.harness.start.mock.calls[0]?.[1]).toMatchObject({
      input: { template: {
        digest: DEFAULT_TEMPLATE.digest,
        id: DEFAULT_TEMPLATE.id,
        version: DEFAULT_TEMPLATE.version,
      } },
    });
    workbench.unmount();
  });

  it("applies the exact visual default when the catalog loads before image templates", async () => {
    const templates = deferred<Awaited<ReturnType<OnePixApi["templates"]["list"]>>>();
    const harness = createApiHarness();
    harness.listTemplates.mockReset().mockReturnValue(templates.promise);
    const workbench = renderWorkbench(harness);

    await selectManualCreation();
    await waitFor(() => expect(
      screen.getByRole("combobox", { name: "Script provider" }),
    ).toHaveProperty("value", exactSelectionKey(TEXT_SELECTION)));
    await act(async () => templates.resolve([
      TEMPLATE,
      SECOND_TEMPLATE,
      DEFAULT_TEMPLATE,
      ASSET_TEMPLATE,
    ]));

    await waitFor(() => expect(
      screen.getByRole("combobox", { name: "Visual workflow" }),
    ).toHaveProperty("value", exactSelectionKey(IMAGE_SELECTION)));
    expect(screen.getByRole("button", { name: "Create" }))
      .toHaveProperty("disabled", false);
    workbench.unmount();
  });

  it("constructs one exact normalized standard@1.0.0 generate request", async () => {
    const workbench = renderWorkbench();
    await readyForm();
    expect(screen.getByRole("combobox", { name: "Visual" })).toHaveProperty(
      "value",
      "image",
    );
    expect(screen.getByRole("combobox", { name: "Visual workflow" }))
      .toHaveProperty("value", exactSelectionKey(IMAGE_SELECTION));
    await userEvent.type(screen.getByRole("textbox", { name: "Script" }), "A short visual story.");
    await userEvent.type(screen.getByRole("textbox", { name: "Title" }), "Quiet city");
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Rendering style" }),
      JSON.stringify([PARAMETERIZED_STYLE_TEMPLATE.id, PARAMETERIZED_STYLE_TEMPLATE.version, PARAMETERIZED_STYLE_TEMPLATE.digest]),
    );
    await userEvent.clear(screen.getByRole("spinbutton", { name: "Scenes" }));
    await userEvent.type(screen.getByRole("spinbutton", { name: "Scenes" }), "3");

    await userEvent.click(screen.getByRole("button", { name: "Create" }));

    const normalizedStandardInput = createStandardInput({
      mode: "generate",
      n_scenes: 3,
      schema_version: 2,
      speech: { mode: "direct", selection: SPEECH_SELECTION },
      template: {
        digest: PARAMETERIZED_STYLE_TEMPLATE.digest,
        id: PARAMETERIZED_STYLE_TEMPLATE.id,
        version: PARAMETERIZED_STYLE_TEMPLATE.version,
      },
      text: "A short visual story.",
      text_selection: TEXT_SELECTION,
      title: "Quiet city",
      visual: IMAGE_SELECTION,
    }, { defaultTemplate: DEFAULT_TEMPLATE_REF });
    await waitFor(() =>
      expect(workbench.harness.start).toHaveBeenCalledWith("task_quick_a", {
        input: normalizedStandardInput,
        pipeline_id: "standard",
        pipeline_version: "1.0.0",
        schema_version: 1,
      }, GLOBAL_WORKSPACE),
    );
    expect(workbench.harness.start).toHaveBeenCalledTimes(1);
    expect(workbench.harness.subscriptions[0]?.taskId).toBe("task_quick_a");
    workbench.unmount();
  });

  it("creates an AssetBased task inline from one multi-asset selection", async () => {
    const workbench = renderWorkbench();
    await readyForm();

    await userEvent.click(creationSourceControl("Assets"));
    const selectAssets = await screen.findByRole("button", { name: "Select assets" });
    await waitFor(() => expect(selectAssets).not.toHaveProperty("disabled", true));
    await userEvent.click(selectAssets);
    const selectedAssets = await screen.findByRole("list", { name: "Selected assets" });
    expect(selectedAssets.textContent).toContain("portrait.webp");
    expect(selectedAssets.textContent).toContain("motion.mp4");
    await userEvent.type(screen.getByRole("textbox", { name: "Direction" }), "Build a calm visual story.");
    await userEvent.type(screen.getByRole("textbox", { name: "Title" }), "Quiet collection");
    await userEvent.clear(screen.getByRole("spinbutton", { name: "Duration (seconds)" }));
    await userEvent.type(screen.getByRole("spinbutton", { name: "Duration (seconds)" }), "45");
    await userEvent.clear(screen.getByRole("spinbutton", { name: "RunningHub concurrency" }));
    await userEvent.type(screen.getByRole("spinbutton", { name: "RunningHub concurrency" }), "4");
    await userEvent.click(screen.getByRole("button", { name: "Create" }));

    const template = templateBundleRefSchema.parse({
      digest: ASSET_TEMPLATE.digest,
      id: ASSET_TEMPLATE.id,
      version: ASSET_TEMPLATE.version,
    });
    const input = createAssetBasedInput({
      assets: [
        { display_name: "portrait.webp", kind: "image", resource: ASSET_IMAGE },
        { display_name: "motion.mp4", kind: "video", resource: ASSET_VIDEO },
      ],
      analysis_selection: VISION_SELECTION,
      execution: { runninghub_concurrency: 4 },
      intent: "Build a calm visual story.",
      schema_version: 2,
      speech: { mode: "direct", selection: SPEECH_SELECTION },
      target_duration_seconds: 45,
      text_selection: TEXT_SELECTION,
      title: "Quiet collection",
    }, {
      defaultTemplate: template,
    });
    await waitFor(() => expect(workbench.harness.start).toHaveBeenCalledWith(
      "task_quick_b",
      {
        input,
        pipeline_id: "asset-based",
        pipeline_version: "1.0.0",
        schema_version: 1,
      },
      GLOBAL_WORKSPACE,
    ));
    expect(workbench.harness.resourceSelectAssets).toHaveBeenCalledWith("task_quick_b");
    expect(document.querySelector("dialog")).toBeNull();
    workbench.unmount();
  });

  it("creates a product Avatar task from two task-owned image roles", async () => {
    const workbench = renderWorkbench();
    workbench.harness.resourceSelect
      .mockResolvedValueOnce({ display_name: "character.webp", resource: ASSET_IMAGE })
      .mockResolvedValueOnce({ display_name: "product.png", resource: ASSET_VIDEO });
    await readyForm();

    await userEvent.click(screen.getByRole("button", { name: "Avatar" }));
    const selectCharacter = await screen.findByRole("button", { name: "Select character" });
    await waitFor(() => expect(selectCharacter).not.toHaveProperty("disabled", true));
    expect(screen.getByRole("button", { name: "Product" }).getAttribute("aria-pressed"))
      .toBe("true");
    await userEvent.click(selectCharacter);
    await userEvent.click(screen.getByRole("button", { name: "Select product" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Product name" }), "OnePix Camera");
    await userEvent.click(screen.getByRole("button", { name: "Create" }));

    const input = createDigitalHumanInput({
      character: ASSET_IMAGE,
      mode: "product",
      product: ASSET_VIDEO,
      product_name: "OnePix Camera",
      presenter: { selection: IMAGE_SELECTION },
      schema_version: 2,
      script: "",
      speech: {
        mode: "direct",
        reference_audio: null,
        selection: SPEECH_SELECTION,
        speed: 1.2,
        voice_id: "zh-CN-YunjianNeural",
      },
      text_selection: TEXT_SELECTION,
      video: { selection: VIDEO_SELECTION },
    });
    await waitFor(() => expect(workbench.harness.start).toHaveBeenCalledWith(
      "task_quick_b",
      {
        input,
        pipeline_id: "digital-human",
        pipeline_version: "1.0.0",
        schema_version: 1,
      },
      GLOBAL_WORKSPACE,
    ));
    expect(workbench.harness.resourceSelect.mock.calls).toEqual([
      ["task_quick_b", "image"],
      ["task_quick_b", "image"],
    ]);
    expect(document.querySelector(".digital-human-form .task-activity-card")).toBeNull();
    expect(document.querySelector("dialog")).toBeNull();
    expect(document.body.textContent).not.toMatch(/\/private|character\.webp|product\.png/);
    workbench.unmount();
  });

  it("creates one Motion task from an ordered image selection and shares task controls", async () => {
    const harness = createApiHarness();
    harness.i2vCatalog.mockResolvedValue(I2V_CATALOG);
    harness.resourceSelectImages.mockResolvedValue({
      images: [
        { display_name: "/private/first-image.png", resource: ASSET_IMAGE },
        { display_name: "second-image.webp", resource: MOTION_SECOND_IMAGE },
      ],
    });
    harness.start.mockResolvedValue({ task_id: "task_quick_b" });
    const workbench = renderWorkbench(harness);
    await readyForm();

    await userEvent.click(screen.getByRole("button", { name: "Motion" }));
    const selectImages = await screen.findByRole("button", { name: "Select images" });
    await waitFor(() => expect(selectImages).not.toHaveProperty("disabled", true));
    await waitFor(() => expect(harness.i2vCatalog).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("combobox", { name: "Image-to-Video capability" }))
      .toHaveProperty("value", exactSelectionKey(I2V_CATALOG[0]!.selection));
    await userEvent.click(selectImages);
    expect(await screen.findByText("2 images selected")).toBeDefined();
    expect(screen.getByText("First image will be used")).toBeDefined();
    await userEvent.type(
      screen.getByRole("textbox", { name: "Motion prompt" }),
      "Slow camera push-in",
    );
    await userEvent.click(screen.getByRole("button", { name: "Create" }));

    const input = createImageToVideoInput({
      images: [ASSET_IMAGE, MOTION_SECOND_IMAGE],
      parameters: {},
      prompt: "Slow camera push-in",
      schema_version: 2,
      selection: I2V_CATALOG[0]!.selection,
    });
    await waitFor(() => expect(harness.start).toHaveBeenCalledWith(
      "task_quick_b",
      {
        input,
        pipeline_id: "image-to-video",
        pipeline_version: "1.0.0",
        schema_version: 1,
      },
      GLOBAL_WORKSPACE,
    ));
    expect(harness.resourceSelectImages).toHaveBeenCalledWith("task_quick_b");
    expect(document.querySelector("dialog")).toBeNull();
    expect(document.querySelector(".image-to-video-form .task-activity-card")).toBeNull();
    expect(document.querySelector(".image-to-video-form ul")).toBeNull();
    expect(document.body.textContent).not.toMatch(/\/private|first-image\.png|second-image\.webp/);
    for (const label of ["Script", "Assets", "Avatar", "Motion"]) {
      expect(creationSourceControl(label)).toHaveProperty("disabled", true);
    }

    emit(harness, {
      action: "Utility interrupted",
      event_type: "interrupted",
      progress: 0.2,
    });
    await userEvent.click(screen.getByRole("button", { name: "Resume task" }));
    expect(harness.resume).toHaveBeenCalledWith("task_quick_b");
    await userEvent.click(screen.getByRole("button", { name: "Cancel task" }));
    expect(harness.cancel).toHaveBeenCalledWith("task_quick_b");
    workbench.unmount();
  });

  it("keeps Motion selection on import cancellation and replaces it on the next import", async () => {
    const harness = createApiHarness();
    harness.i2vCatalog.mockResolvedValue(I2V_CATALOG);
    harness.resourceSelectImages.mockReset()
      .mockResolvedValueOnce({
        images: [
          { display_name: "first.png", resource: ASSET_IMAGE },
          { display_name: "second.png", resource: MOTION_SECOND_IMAGE },
        ],
      })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({
        images: [{ display_name: "replacement.png", resource: MOTION_SECOND_IMAGE }],
      });
    const workbench = renderWorkbench(harness);
    await readyForm();
    await userEvent.click(screen.getByRole("button", { name: "Motion" }));
    const selectImages = await screen.findByRole("button", { name: "Select images" });
    await waitFor(() => expect(selectImages).not.toHaveProperty("disabled", true));

    await userEvent.click(selectImages);
    expect(await screen.findByText("2 images selected")).toBeDefined();
    await userEvent.click(selectImages);
    expect(screen.getByText("2 images selected")).toBeDefined();
    await userEvent.click(selectImages);
    expect(await screen.findByText("1 image selected")).toBeDefined();
    await userEvent.click(screen.getByRole("button", { name: "Create" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Enter a motion prompt",
    );
    expect(document.body.textContent).not.toMatch(/first\.png|second\.png|replacement\.png/);
    workbench.unmount();
  });

  it("creates one Transfer task and shares the single task activity controls", async () => {
    const harness = createApiHarness();
    const pending = deferred<{ task_id: string }>();
    harness.actionTransferCatalog.mockResolvedValue(ACTION_TRANSFER_CATALOG);
    harness.resourceSelect.mockReset()
      .mockResolvedValueOnce({
        display_name: "/private/character.webp",
        resource: ASSET_IMAGE,
      })
      .mockResolvedValueOnce({
        display_name: "/private/reference.mp4",
        resource: ASSET_VIDEO,
      });
    harness.start.mockReset().mockReturnValueOnce(pending.promise);
    const workbench = renderWorkbench(harness);
    await readyForm();

    await userEvent.click(screen.getByRole("button", { name: "Transfer" }));
    const selectCharacter = await screen.findByRole("button", {
      name: "Select character image",
    });
    const selectReference = screen.getByRole("button", {
      name: "Select reference video",
    });
    await waitFor(() => expect(selectCharacter).not.toHaveProperty("disabled", true));
    await waitFor(() => expect(harness.actionTransferCatalog).toHaveBeenCalledTimes(1));
    const capabilitySelector = screen.getByRole("combobox", {
      name: "Action Transfer capability",
    });
    expect(capabilitySelector).toHaveProperty("value", "");
    await userEvent.selectOptions(
      capabilitySelector,
      exactSelectionKey(ACTION_TRANSFER_CATALOG[0]!.selection),
    );
    await userEvent.click(selectCharacter);
    await userEvent.click(selectReference);
    expect(await screen.findAllByText("Selected")).toHaveLength(2);
    expect(screen.getByText("Whole seconds from the reference video, up to 30 seconds."))
      .toBeDefined();
    await userEvent.type(
      screen.getByRole("textbox", { name: "Action prompt" }),
      "Match the reference dance",
    );
    const form = document.querySelector(".action-transfer-form");
    if (!(form instanceof HTMLFormElement)) throw new Error("Transfer form is missing");
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(harness.start).toHaveBeenCalledTimes(1);

    const input = createActionTransferInput({
      character_image: ASSET_IMAGE,
      parameters: {},
      prompt: "Match the reference dance",
      reference_video: ASSET_VIDEO,
      schema_version: 2,
      selection: ACTION_TRANSFER_CATALOG[0]!.selection,
    });
    expect(harness.start).toHaveBeenCalledWith("task_quick_b", {
      input,
      pipeline_id: "action-transfer",
      pipeline_version: "1.0.0",
      schema_version: 1,
    }, GLOBAL_WORKSPACE);
    expect(harness.resourceSelect.mock.calls).toEqual([
      ["task_quick_b", "image"],
      ["task_quick_b", "video"],
    ]);
    for (const label of ["Script", "Assets", "Avatar", "Motion", "Transfer"]) {
      expect(creationSourceControl(label)).toHaveProperty("disabled", true);
    }
    expect(document.querySelector(".action-transfer-form .task-activity-card")).toBeNull();
    expect(document.querySelector(".action-transfer-form ul")).toBeNull();
    expect(document.querySelector("dialog")).toBeNull();
    expect(document.body.textContent).not.toMatch(/\/private|character\.webp|reference\.mp4/);

    pending.resolve({ task_id: "task_quick_b" });
    await waitFor(() => expect(harness.subscriptions).toHaveLength(1));
    emit(harness, {
      action: "Utility interrupted",
      event_type: "interrupted",
      progress: 0.2,
    });
    await userEvent.click(screen.getByRole("button", { name: "Resume task" }));
    expect(harness.resume).toHaveBeenCalledWith("task_quick_b");
    await userEvent.click(screen.getByRole("button", { name: "Cancel task" }));
    expect(harness.cancel).toHaveBeenCalledWith("task_quick_b");
    workbench.unmount();
  });

  it("keeps Transfer selections on independent cancellation and replaces only one", async () => {
    const harness = createApiHarness();
    harness.actionTransferCatalog.mockResolvedValue(ACTION_TRANSFER_CATALOG);
    harness.resourceSelect.mockReset()
      .mockResolvedValueOnce({ display_name: "character.png", resource: ASSET_IMAGE })
      .mockResolvedValueOnce({ display_name: "reference.mp4", resource: ASSET_VIDEO })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({
        display_name: "replacement.webp",
        resource: MOTION_SECOND_IMAGE,
      });
    harness.start.mockResolvedValue({ task_id: "task_quick_b" });
    const workbench = renderWorkbench(harness);
    await readyForm();
    await userEvent.click(screen.getByRole("button", { name: "Transfer" }));
    const selectCharacter = await screen.findByRole("button", {
      name: "Select character image",
    });
    const selectReference = screen.getByRole("button", {
      name: "Select reference video",
    });
    await waitFor(() => expect(selectCharacter).not.toHaveProperty("disabled", true));
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Action Transfer capability" }),
      exactSelectionKey(ACTION_TRANSFER_CATALOG[0]!.selection),
    );

    await userEvent.click(selectCharacter);
    await userEvent.click(selectReference);
    await userEvent.click(selectCharacter);
    await userEvent.click(selectReference);
    expect(screen.getAllByText("Selected")).toHaveLength(2);
    await userEvent.click(selectCharacter);
    expect(screen.getAllByText("Selected")).toHaveLength(2);
    await userEvent.click(screen.getByRole("button", { name: "Create" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Enter an action prompt");
    await userEvent.type(
      screen.getByRole("textbox", { name: "Action prompt" }),
      "Turn and wave",
    );
    await userEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(harness.start).toHaveBeenCalledWith(
      "task_quick_b",
      expect.objectContaining({
        input: expect.objectContaining({
          character_image: MOTION_SECOND_IMAGE,
          reference_video: ASSET_VIDEO,
        }),
      }),
      GLOBAL_WORKSPACE,
    ));
    expect(document.body.textContent).not.toMatch(
      /character\.png|reference\.mp4|replacement\.webp/,
    );
    workbench.unmount();
  });

  it("reloads Transfer capabilities after workflow refresh", async () => {
    const harness = createApiHarness();
    harness.providerList.mockResolvedValueOnce([RUNNINGHUB_PROFILE]);
    harness.actionTransferCatalog.mockReset()
      .mockResolvedValueOnce(ACTION_TRANSFER_CATALOG)
      .mockResolvedValueOnce([...ACTION_TRANSFER_CATALOG].reverse());
    const workbench = renderWorkbench(harness);
    await readyForm();
    await userEvent.click(screen.getByRole("button", { name: "Transfer" }));
    const selector = await screen.findByRole("combobox", {
      name: "Action Transfer capability",
    });
    await waitFor(() => expect(selector).toHaveProperty("value", ""));
    await userEvent.selectOptions(
      selector,
      exactSelectionKey(ACTION_TRANSFER_CATALOG[0]!.selection),
    );

    await userEvent.click(screen.getByRole("button", { name: "Settings" }));
    await userEvent.click(await screen.findByRole("button", {
      name: "RunningHub Workflows",
    }));
    await userEvent.click(screen.getByRole("button", { name: "Refresh workflows" }));
    await screen.findByText("Workflows refreshed");
    await userEvent.click(screen.getByRole("button", { name: "New task" }));
    await readyForm();
    await userEvent.click(screen.getByRole("button", { name: "Transfer" }));
    await waitFor(() => expect(harness.actionTransferCatalog).toHaveBeenCalledTimes(2));
    const refreshedSelector = await screen.findByRole("combobox", {
      name: "Action Transfer capability",
    });
    expect(refreshedSelector).toHaveProperty("value", "");
    expect([...refreshedSelector.querySelectorAll("option")].map(({ value }) => value))
      .toContain(exactSelectionKey(ACTION_TRANSFER_CATALOG[0]!.selection));
    workbench.unmount();
  });

  it("disables empty Transfer capabilities and recovers after one failed start", async () => {
    const emptyHarness = createApiHarness();
    const emptyWorkbench = renderWorkbench(emptyHarness);
    await readyForm();
    await userEvent.click(screen.getByRole("button", { name: "Transfer" }));
    const emptySelect = await screen.findByRole("combobox", {
      name: "Action Transfer capability",
    });
    await screen.findByRole("option", { name: "—" });
    expect(emptySelect).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Create" }))
      .toHaveProperty("disabled", true);
    emptyWorkbench.unmount();

    const harness = createApiHarness();
    harness.actionTransferCatalog.mockResolvedValue(ACTION_TRANSFER_CATALOG);
    harness.resourceSelect.mockReset()
      .mockResolvedValueOnce({ display_name: "character.png", resource: ASSET_IMAGE })
      .mockResolvedValueOnce({ display_name: "reference.mp4", resource: ASSET_VIDEO });
    const pending = deferred<{ task_id: string }>();
    harness.start.mockReset().mockReturnValueOnce(pending.promise);
    const workbench = renderWorkbench(harness);
    await readyForm();
    await userEvent.click(screen.getByRole("button", { name: "Transfer" }));
    const selectCharacter = await screen.findByRole("button", {
      name: "Select character image",
    });
    await waitFor(() => expect(selectCharacter).not.toHaveProperty("disabled", true));
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Action Transfer capability" }),
      exactSelectionKey(ACTION_TRANSFER_CATALOG[0]!.selection),
    );
    await userEvent.click(selectCharacter);
    await userEvent.click(screen.getByRole("button", { name: "Select reference video" }));
    await userEvent.type(
      screen.getByRole("textbox", { name: "Action prompt" }),
      "Turn and wave",
    );
    const form = document.querySelector(".action-transfer-form");
    if (!(form instanceof HTMLFormElement)) throw new Error("Transfer form is missing");
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(harness.start).toHaveBeenCalledTimes(1);
    pending.reject(new Error("start failed"));
    await waitFor(() => expect(harness.prepare).toHaveBeenCalledTimes(3));
    expect(screen.getAllByText("Not selected")).toHaveLength(2);
    await waitFor(() => expect(selectCharacter).not.toHaveProperty("disabled", true));
    workbench.unmount();
  });

  it("reloads the Motion catalog after provider workflow refresh", async () => {
    const harness = createApiHarness();
    harness.providerList.mockResolvedValueOnce([RUNNINGHUB_PROFILE]);
    harness.i2vCatalog.mockReset()
      .mockResolvedValueOnce(I2V_CATALOG)
      .mockResolvedValueOnce([...I2V_CATALOG].reverse());
    const workbench = renderWorkbench(harness);
    await readyForm();
    await userEvent.click(screen.getByRole("button", { name: "Motion" }));
    const selector = await screen.findByRole("combobox", {
      name: "Image-to-Video capability",
    });
    await waitFor(() => expect(selector).toHaveProperty(
      "value",
      exactSelectionKey(I2V_CATALOG[0]!.selection),
    ));

    await userEvent.click(screen.getByRole("button", { name: "Settings" }));
    await userEvent.click(await screen.findByRole("button", {
      name: "RunningHub Workflows",
    }));
    await userEvent.click(screen.getByRole("button", { name: "Refresh workflows" }));
    await screen.findByText("Workflows refreshed");
    await userEvent.click(screen.getByRole("button", { name: "New task" }));
    await readyForm();
    await userEvent.click(screen.getByRole("button", { name: "Motion" }));
    await waitFor(() => expect(harness.i2vCatalog).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole("combobox", {
      name: "Image-to-Video capability",
    })).toHaveProperty(
      "value",
      exactSelectionKey(I2V_CATALOG[0]!.selection),
    );
    workbench.unmount();
  });

  it("disables empty Motion capability state and recovers preparation after one failed start", async () => {
    const emptyHarness = createApiHarness();
    const emptyWorkbench = renderWorkbench(emptyHarness);
    await readyForm();
    await userEvent.click(screen.getByRole("button", { name: "Motion" }));
    const emptySelect = await screen.findByRole("combobox", {
      name: "Image-to-Video capability",
    });
    await screen.findByRole("option", { name: "—" });
    expect(emptySelect).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Create" }))
      .toHaveProperty("disabled", true);
    emptyWorkbench.unmount();

    const harness = createApiHarness();
    harness.i2vCatalog.mockResolvedValue(I2V_CATALOG);
    harness.resourceSelectImages.mockResolvedValue({
      images: [{ display_name: "first.png", resource: ASSET_IMAGE }],
    });
    const pending = deferred<{ task_id: string }>();
    harness.start.mockReset()
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue({ task_id: "task_quick_b" });
    const workbench = renderWorkbench(harness);
    await readyForm();
    await userEvent.click(screen.getByRole("button", { name: "Motion" }));
    const selectImages = await screen.findByRole("button", { name: "Select images" });
    await waitFor(() => expect(selectImages).not.toHaveProperty("disabled", true));
    await userEvent.click(selectImages);
    await userEvent.type(
      screen.getByRole("textbox", { name: "Motion prompt" }),
      "Slow camera push-in",
    );
    const form = document.querySelector(".image-to-video-form");
    if (!(form instanceof HTMLFormElement)) throw new Error("Motion form is missing");
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(harness.start).toHaveBeenCalledTimes(1);
    pending.reject(new Error("start failed"));
    await waitFor(() => expect(harness.prepare).toHaveBeenCalledTimes(3));
    expect(screen.getByText("No images selected")).toBeDefined();
    await waitFor(() => expect(selectImages).not.toHaveProperty("disabled", true));
    workbench.unmount();
  });

  it("switches Avatar to Custom and guards duplicate starts while the source is active", async () => {
    const harness = createApiHarness();
    harness.capabilityCatalog.mockResolvedValue({
      defaults: {
        speech: SPEECH_SELECTION,
        text: TEXT_SELECTION,
        video: VIDEO_SELECTION,
        vision: VISION_SELECTION,
      },
      entries: CAPABILITY_CATALOG.entries.filter((entry) =>
        entry.capability !== "image"
      ),
    });
    const workbench = renderWorkbench(harness);
    const pending = deferred<{ task_id: string }>();
    workbench.harness.resourceSelect.mockResolvedValueOnce({
      display_name: "character.webp",
      resource: ASSET_IMAGE,
    });
    workbench.harness.start.mockImplementationOnce(() => pending.promise);
    await selectManualCreation();
    await userEvent.click(screen.getByRole("button", { name: "Avatar" }));
    const selectCharacter = await screen.findByRole("button", { name: "Select character" });
    await waitFor(() => expect(selectCharacter).not.toHaveProperty("disabled", true));
    expect(screen.getByRole("combobox", { name: "Character provider" }))
      .toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Create" }))
      .toHaveProperty("disabled", true);
    await userEvent.click(screen.getByRole("button", { name: "Custom" }));
    expect(screen.queryByRole("button", { name: "Select product" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Product name" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Character provider" })).toBeNull();
    await userEvent.click(selectCharacter);
    await userEvent.type(
      screen.getByRole("textbox", { name: "Narration" }),
      "Introduce OnePix.",
    );
    const create = screen.getByRole("button", { name: "Create" });
    await userEvent.dblClick(create);

    expect(workbench.harness.start).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Script" })).toHaveProperty("disabled", true);
    expect(creationSourceControl("Assets")).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Avatar" })).toHaveProperty("disabled", true);
    pending.resolve({ task_id: "task_quick_b" });
    await waitFor(() => expect(workbench.harness.subscriptions.at(-1)?.taskId)
      .toBe("task_quick_b"));
    expect(document.querySelectorAll(".quick-create-flow > .task-activity-card"))
      .toHaveLength(1);
    workbench.unmount();
  });

  it("re-prepares the Avatar document after start dispatch fails", async () => {
    const workbench = renderWorkbench();
    workbench.harness.resourceSelect
      .mockResolvedValueOnce({ display_name: "character.webp", resource: ASSET_IMAGE })
      .mockResolvedValueOnce({ display_name: "product.png", resource: ASSET_VIDEO });
    workbench.harness.start.mockRejectedValueOnce(new Error("Utility unavailable"));
    await readyForm();
    await userEvent.click(screen.getByRole("button", { name: "Avatar" }));
    const character = await screen.findByRole("button", { name: "Select character" });
    await waitFor(() => expect(character).not.toHaveProperty("disabled", true));
    await userEvent.click(character);
    await userEvent.click(screen.getByRole("button", { name: "Select product" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Product name" }), "OnePix Camera");
    await userEvent.click(screen.getByRole("button", { name: "Create" }));

    await waitFor(() => expect(workbench.harness.prepare).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(screen.getByRole("button", { name: "Select character" }))
      .not.toHaveProperty("disabled", true));
    expect(workbench.harness.start).toHaveBeenCalledTimes(1);
    workbench.unmount();
  });

  it("builds fixed workflow selections, optional audio, and all advanced bounds", async () => {
    const workbench = renderWorkbench();
    workbench.harness.resourceSelect
      .mockResolvedValueOnce({ display_name: "music.wav", resource: BGM })
      .mockResolvedValueOnce({
        display_name: "reference.wav",
        resource: REFERENCE_AUDIO,
      });
    await readyForm();
    await userEvent.click(screen.getByRole("button", { name: "Fixed" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Script" }), "First line. Second line.");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Split mode" }), "sentence");
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Speech" }),
      workflowKey(SPEECH_WORKFLOW),
    );
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Visual" }), "image");
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Visual workflow" }),
      workflowKey(VISUAL_WORKFLOW),
    );
    await userEvent.click(screen.getByRole("button", { name: "Select BGM" }));
    await screen.findByText("music.wav");

    await userEvent.click(screen.getByText("Advanced"));
    const promptPrefix = screen.getByRole("textbox", { name: "Prompt prefix" });
    expect(promptPrefix).toHaveProperty("readOnly", true);
    expect(promptPrefix).toHaveProperty("disabled", true);
    expect(promptPrefix.getAttribute("placeholder")).toBe("From rendering style");
    await userEvent.click(screen.getByRole("button", { name: "Select reference audio" }));
    await screen.findByText("reference.wav");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "BGM mode" }), "truncate");
    fireEvent.input(screen.getByRole("slider", { name: "BGM volume" }), { target: { value: "0.35" } });
    fireEvent.input(screen.getByRole("slider", { name: "Speech speed" }), { target: { value: "1.5" } });
    for (const [name, value] of [
      ["Minimum prompt words", "10"],
      ["Maximum prompt words", "20"],
      ["FPS", "24"],
      ["RunningHub concurrency", "3"],
    ] as const) {
      const input = screen.getByRole("spinbutton", { name });
      await userEvent.clear(input);
      await userEvent.type(input, value);
    }
    await userEvent.click(screen.getByRole("button", { name: "Create" }));

    const expected = createStandardInput({
      bgm: { mode: "truncate", music: BGM, volume: 0.35 },
      execution: { runninghub_concurrency: 3 },
      mode: "fixed",
      schema_version: 2,
      speech: {
        mode: "workflow",
        reference_audio: REFERENCE_AUDIO,
        selection: {
          model_id: "workflow-runtime",
          profile_id: COMFYUI_PROFILE.profile_id,
          provider_id: "comfyui.local",
          workflow_id: "tts-edge",
        },
        speed: 1.5,
      },
      split_mode: "sentence",
      text: "First line. Second line.",
      text_selection: TEXT_SELECTION,
      video_fps: 24,
      visual: {
        max_prompt_words: 20,
        min_prompt_words: 10,
        model_id: "workflow-runtime",
        profile_id: COMFYUI_PROFILE.profile_id,
        provider_id: "comfyui.local",
        workflow_id: "image-flux",
      },
    }, { defaultTemplate: DEFAULT_TEMPLATE_REF });
    await waitFor(() =>
      expect(workbench.harness.start).toHaveBeenCalledWith("task_quick_a", {
        input: expected,
        pipeline_id: "standard",
        pipeline_version: "1.0.0",
        schema_version: 1,
      }, GLOBAL_WORKSPACE),
    );
    workbench.unmount();
  });

  it("filters catalog options by ready capability and submits the selected exact tuple", async () => {
    const mappingRequired = {
      ...SPEECH_WORKFLOW,
      availability: "mapping-required" as const,
      descriptor: {
        ...SPEECH_WORKFLOW.descriptor,
        digest: "4".repeat(64),
        display_name: "Pending speech",
        workflow_id: "speech-pending",
      },
    };
    const videoOnly = {
      ...VISUAL_WORKFLOW,
      descriptor: {
        ...VISUAL_WORKFLOW.descriptor,
        capabilities: ["video" as const],
        digest: "5".repeat(64),
        display_name: "Video only",
        workflow_id: "video-only",
      },
    };
    const workbench = renderWorkbench(createApiHarness([
      mappingRequired,
      videoOnly,
      SPEECH_WORKFLOW,
      VISUAL_WORKFLOW,
      SECOND_SPEECH_WORKFLOW,
    ]));
    await readyForm();
    await userEvent.type(screen.getByRole("textbox", { name: "Script" }), "Exact catalog selection.");
    const selector = await screen.findByRole("combobox", { name: "Speech" });
    expect([...selector.querySelectorAll("optgroup")].map(({ label }) => label)).toEqual([
      "Edge Speech",
      "Local ComfyUI",
      "RunningHub Workflows",
    ]);
    expect([...selector.querySelectorAll("option")].map(({ textContent }) => textContent)).toEqual([
      "—",
      "edge-tts",
      "workflow-runtime · Edge speech",
      "runninghub-workflows · Studio speech",
    ]);
    await userEvent.selectOptions(selector, workflowKey(SECOND_SPEECH_WORKFLOW));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Visual" }), "image");
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Visual workflow" }),
      workflowKey(VISUAL_WORKFLOW),
    );

    await userEvent.click(screen.getByRole("button", { name: "Create" }));

    await waitFor(() => expect(workbench.harness.start).toHaveBeenCalledTimes(1));
    expect(workbench.harness.start.mock.calls[0]?.[1]).toMatchObject({
      input: {
        speech: {
          mode: "workflow",
          selection: {
            model_id: "runninghub-workflows",
            profile_id: RUNNINGHUB_PROFILE.profile_id,
            provider_id: "runninghub",
            workflow_id: "voice-studio",
          },
        },
        visual: {
          model_id: "workflow-runtime",
          profile_id: COMFYUI_PROFILE.profile_id,
          provider_id: "comfyui.local",
          workflow_id: "image-flux",
        },
      },
    });
    workbench.unmount();
  });

  it("selects image video and deterministic production independently of recipe availability", async () => {
    const harness = createApiHarness([
      SPEECH_WORKFLOW,
      VISUAL_WORKFLOW,
      SECOND_VISUAL_WORKFLOW,
      VIDEO_WORKFLOW,
    ]);
    harness.listTemplates.mockResolvedValue([
      TEMPLATE,
      DEFAULT_TEMPLATE,
      VIDEO_TEMPLATE,
      STATIC_TEMPLATE,
    ]);
    const workbench = renderWorkbench(harness);
    await readyForm();
    await userEvent.type(screen.getByRole("textbox", { name: "Script" }), "Template capability.");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Visual" }), "image");
    const imageSelector = await screen.findByRole("combobox", { name: "Visual workflow" });
    expect([...imageSelector.querySelectorAll("optgroup")].map(({ label }) => label)).toEqual([
      "Image Production",
      "Local ComfyUI",
    ]);
    expect([...imageSelector.querySelectorAll("option")].map(({ textContent }) => textContent))
      .toEqual([
        "—",
        "wan2.7-image",
        "workflow-runtime · Flux image",
        "workflow-runtime · Editorial image",
      ]);
    await userEvent.selectOptions(imageSelector, workflowKey(SECOND_VISUAL_WORKFLOW));

    expect(screen.getByRole("option", { name: /Video captions/ })).toHaveProperty("disabled", true);
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Visual" }), "video");
    const videoSelector = await screen.findByRole("combobox", { name: "Visual workflow" });
    expect(videoSelector).toHaveProperty("value", "");
    await userEvent.selectOptions(videoSelector, workflowKey(VIDEO_WORKFLOW));
    await userEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(harness.start).toHaveBeenCalledTimes(1));
    expect(harness.start.mock.calls[0]?.[1]).toMatchObject({
      input: {
        visual: {
          model_id: "workflow-runtime",
          profile_id: COMFYUI_PROFILE.profile_id,
          provider_id: "comfyui.local",
          workflow_id: "video-wan2-1-fusionx",
        },
      },
    });

    emit(harness, {
      action: "Pipeline completed",
      event_type: "completed",
      output: { warnings: [] },
      progress: 1,
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Create" })).not.toHaveProperty(
        "disabled",
        true,
      ),
    );
    expect(screen.getByRole("option", { name: /Static quote/ })).toHaveProperty("disabled", true);
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Visual" }), "graphic");
    expect(screen.getByRole("combobox", { name: "Visual" })).toHaveProperty("value", "graphic");
    expect(screen.queryByRole("combobox", { name: "Visual workflow" })).toBeNull();
    workbench.unmount();
  });

  it("marks unavailable workflow modes and never starts a missing exact selection", async () => {
    const harness = createApiHarness();
    harness.capabilityCatalog.mockResolvedValueOnce({
      defaults: { speech: SPEECH_SELECTION, text: TEXT_SELECTION },
      entries: CAPABILITY_CATALOG.entries.filter((entry) =>
        entry.capability === "speech" || entry.capability === "text"
      ),
    });
    const workbench = renderWorkbench(harness);
    await selectManualCreation();
    await waitFor(() => expect(
      screen.getByRole("combobox", { name: "Visual" }),
    ).toHaveProperty("value", "image"));
    expect(screen.getByRole("combobox", { name: "Visual workflow" }))
      .toHaveProperty("disabled", true);
    await userEvent.type(screen.getByRole("textbox", { name: "Script" }), "Unavailable workflow.");
    expect(screen.getByRole("button", { name: "Create" }))
      .toHaveProperty("disabled", true);
    expect(workbench.harness.start).not.toHaveBeenCalled();
    workbench.unmount();
  });

  it("preserves an exact selection across refresh and clears it without fallback when removed", async () => {
    const harness = createApiHarness();
    const withoutSelected = {
      ...CAPABILITY_CATALOG,
      entries: CAPABILITY_CATALOG.entries.filter((entry) =>
        exactSelectionKey(entry) !== workflowKey(SECOND_SPEECH_WORKFLOW)
      ),
    };
    harness.capabilityCatalog.mockReset()
      .mockResolvedValueOnce(CAPABILITY_CATALOG)
      .mockResolvedValueOnce({
        ...CAPABILITY_CATALOG,
        entries: [...CAPABILITY_CATALOG.entries].reverse(),
      })
      .mockResolvedValueOnce(withoutSelected);
    const workbench = renderWorkbench(harness);
    await readyForm();
    const selector = await screen.findByRole("combobox", { name: "Speech" });
    await userEvent.selectOptions(selector, workflowKey(SECOND_SPEECH_WORKFLOW));
    await userEvent.type(screen.getByRole("textbox", { name: "Script" }), "Stable exact selection.");
    await userEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(harness.start).toHaveBeenCalledTimes(1));

    emit(harness, {
      action: "Pipeline completed",
      event_type: "completed",
      output: { warnings: [] },
      progress: 1,
    });
    await waitFor(() => expect(harness.capabilityCatalog).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("combobox", { name: "Speech" })).toHaveProperty(
      "value",
      workflowKey(SECOND_SPEECH_WORKFLOW),
    );

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Create" })).not.toHaveProperty(
        "disabled",
        true,
      ),
    );
    await userEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(harness.start).toHaveBeenCalledTimes(2));
    emit(harness, {
      action: "Pipeline completed",
      event_type: "completed",
      output: { warnings: [] },
      progress: 1,
    });
    await waitFor(() => expect(harness.capabilityCatalog).toHaveBeenCalledTimes(3));
    expect(screen.getByRole("combobox", { name: "Speech" })).toHaveProperty(
      "value",
      "",
    );
    workbench.unmount();
  });

  it("keeps the submitted capability snapshot while navigating to provider settings", async () => {
    const harness = createApiHarness();
    harness.providerList.mockResolvedValueOnce([RUNNINGHUB_PROFILE]);
    harness.providerUpsert.mockResolvedValueOnce(RUNNINGHUB_PROFILE);
    const withoutSelected = {
      ...CAPABILITY_CATALOG,
      entries: CAPABILITY_CATALOG.entries.filter((entry) =>
        exactSelectionKey(entry) !== workflowKey(SPEECH_WORKFLOW)
      ),
    };
    harness.capabilityCatalog.mockReset()
      .mockResolvedValueOnce(CAPABILITY_CATALOG)
      .mockResolvedValueOnce({
        ...CAPABILITY_CATALOG,
        entries: [...CAPABILITY_CATALOG.entries].reverse(),
      })
      .mockResolvedValueOnce(withoutSelected)
      .mockResolvedValueOnce(CAPABILITY_CATALOG);
    const workbench = renderWorkbench(harness);
    await readyForm();
    const speechSelector = await screen.findByRole("combobox", { name: "Speech" });
    await userEvent.selectOptions(speechSelector, workflowKey(SPEECH_WORKFLOW));

    await userEvent.click(screen.getByRole("button", { name: "Settings" }));
    await userEvent.click(await screen.findByRole("button", {
      name: "RunningHub Workflows",
    }));
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    await screen.findByText("Provider saved");
    await userEvent.click(screen.getByRole("button", { name: "New task" }));
    await readyForm();
    await waitFor(() => expect(harness.capabilityCatalog).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("combobox", { name: "Speech" })).toHaveProperty(
      "value",
      exactSelectionKey(SPEECH_SELECTION),
    );
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Speech" }),
      workflowKey(SPEECH_WORKFLOW),
    );

    await userEvent.type(screen.getByRole("textbox", { name: "Script" }), "Immutable in-flight tuple.");
    await userEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(harness.start).toHaveBeenCalledTimes(1));
    expect(harness.start.mock.calls[0]?.[1]).toMatchObject({
      input: {
        speech: {
          selection: {
            model_id: "workflow-runtime",
            profile_id: COMFYUI_PROFILE.profile_id,
            provider_id: "comfyui.local",
            workflow_id: "tts-edge",
          },
        },
      },
    });

    await userEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(await screen.findByRole("heading", { name: "Model providers" })).toBeDefined();
    expect(harness.capabilityCatalog).toHaveBeenCalledTimes(2);
    workbench.unmount();
  });

  it("blocks stale workflow submission until the revised catalog settles", async () => {
    const harness = createApiHarness();
    const revisedCatalog = deferred<
      Awaited<ReturnType<OnePixApi["providers"]["capabilityCatalog"]>>
    >();
    harness.providerList.mockResolvedValueOnce([RUNNINGHUB_PROFILE]);
    harness.providerUpsert.mockResolvedValueOnce(RUNNINGHUB_PROFILE);
    harness.capabilityCatalog.mockReset()
      .mockResolvedValueOnce(CAPABILITY_CATALOG)
      .mockReturnValueOnce(revisedCatalog.promise);
    const workbench = renderWorkbench(harness);
    await readyForm();
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Speech" }),
      workflowKey(SPEECH_WORKFLOW),
    );
    await userEvent.type(
      screen.getByRole("textbox", { name: "Script" }),
      "Do not submit a stale workflow.",
    );

    await userEvent.click(screen.getByRole("button", { name: "Settings" }));
    await userEvent.click(await screen.findByRole("button", {
      name: "RunningHub Workflows",
    }));
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    await screen.findByText("Provider saved");
    await userEvent.click(screen.getByRole("button", { name: "New task" }));
    await selectManualCreation();
    await waitFor(() => expect(harness.capabilityCatalog).toHaveBeenCalledTimes(2));

    fireEvent.change(screen.getByRole("combobox", { name: "Speech" }), {
      target: { value: "workflow" },
    });
    const create = await screen.findByRole("button", { name: "Create" });
    fireEvent.click(create);
    expect(harness.start).not.toHaveBeenCalled();

    revisedCatalog.resolve({
      ...CAPABILITY_CATALOG,
      entries: CAPABILITY_CATALOG.entries.filter((entry) =>
        exactSelectionKey(entry) !== workflowKey(SPEECH_WORKFLOW)
      ),
    });
    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "Speech" }))
        .toHaveProperty("value", ""),
    );
    expect(screen.getByRole("button", { name: "Create" }))
      .toHaveProperty("disabled", true);
    expect(harness.start).not.toHaveBeenCalled();
    workbench.unmount();
  });

  it("contains no invented legacy workflow tuple", () => {
    expect(quickCreateSource).not.toContain("voice-reviewed");
    expect(quickCreateSource).not.toContain("workflow.speech.reviewed");
    expect(quickCreateSource).not.toContain("image-reviewed");
    expect(quickCreateSource).not.toContain("workflow.image.reviewed");
  });

  it("keeps validation stable and never starts blank input", async () => {
    const workbench = renderWorkbench();
    await readyForm();
    fireEvent.change(screen.getByRole("textbox", { name: "Script" }), {
      target: { value: "   " },
    });
    await userEvent.click(screen.getByRole("button", { name: "Create" }));

    expect((await screen.findByRole("alert")).textContent).toContain("Enter script text");
    expect(workbench.harness.start).not.toHaveBeenCalled();
    workbench.unmount();
  });

  it("re-prepares a usable document after start dispatch fails", async () => {
    const harness = createApiHarness();
    harness.start.mockRejectedValueOnce(new Error("dispatch failed"));
    const workbench = renderWorkbench(harness);
    await readyForm();
    await userEvent.type(screen.getByRole("textbox", { name: "Script" }), "Retry start.");

    await userEvent.click(screen.getByRole("button", { name: "Create" }));

    await waitFor(() => expect(harness.prepare).toHaveBeenCalledTimes(2));
    expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toEqual([
      "Task could not be started",
    ]);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Create" })).not.toHaveProperty(
        "disabled",
        true,
      ),
    );
    workbench.unmount();
  });

  it("allows navigation while a direct task continues in the background", async () => {
    const workbench = renderWorkbench();
    await readyForm();
    await userEvent.type(
      screen.getByRole("textbox", { name: "Script" }),
      "Keep this task running in the background.",
    );
    await userEvent.click(screen.getByRole("button", { name: "Create" }));
    await screen.findByRole("progressbar", { name: "Task progress" });

    await userEvent.click(screen.getByRole("button", { name: "Settings" }));

    expect(await screen.findByRole("heading", { name: "Model providers" })).toBeDefined();
    expect(workbench.harness.cancel).not.toHaveBeenCalled();
    expect(workbench.harness.subscriptions[0]?.dispose).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "New task" }))
      .not.toHaveProperty("disabled", true);
    workbench.unmount();
  });

  it("forces accepted task cancellation to a local terminal state", async () => {
    const workbench = renderWorkbench();
    await readyForm();
    await userEvent.type(
      screen.getByRole("textbox", { name: "Script" }),
      "Cancel this task without waiting forever.",
    );
    await userEvent.click(screen.getByRole("button", { name: "Create" }));
    await screen.findByRole("progressbar", { name: "Task progress" });
    const subscription = workbench.harness.subscriptions[0]!;

    await userEvent.click(screen.getByRole("button", { name: "Cancel task" }));

    expect(workbench.harness.cancel).toHaveBeenCalledWith("task_quick_a");
    expect(await screen.findByText("Cancelled")).toBeDefined();
    expect(subscription.dispose).toHaveBeenCalledTimes(1);
    act(() => subscription.listener({
      action: "Late completion",
      event_type: "completed",
      output: {},
      progress: 1,
    }));
    expect(screen.queryByText("Late completion")).toBeNull();
    expect(screen.getByText("Cancelled")).toBeDefined();
    await userEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(await screen.findByRole("heading", { name: "Model providers" })).toBeDefined();
    workbench.unmount();
  });

  it("shows progress, eligible resume, stable diagnostics, warnings, and playback", async () => {
    const workbench = renderWorkbench();
    await readyForm();
    await userEvent.type(screen.getByRole("textbox", { name: "Script" }), "A task with activity.");
    await userEvent.click(screen.getByRole("button", { name: "Create" }));
    await screen.findByRole("progressbar", { name: "Task progress" });
    await waitFor(() => expect(
      screen.getByRole("combobox", { name: "Rendering style" }),
    ).toHaveProperty("disabled", true));

    emit(workbench.harness, {
      action: "Rendering frames",
      event_type: "progress",
      progress: 0.42,
      stage: "produce_assets",
    });
    expect(screen.getByText("Rendering frames")).toBeDefined();
    expect(screen.getByRole("progressbar", { name: "Task progress" })).toHaveProperty("value", 42);

    emit(workbench.harness, {
      action: "Pipeline failed",
      error: {
        code: "WORKFLOW_FAILED",
        message: "Task execution failed",
        retryable: true,
      },
      event_type: "failed",
      progress: 0.42,
    });
    expect(screen.getByRole("alert").textContent).toContain("Task execution failed");
    await userEvent.click(screen.getByRole("button", { name: "Resume task" }));
    expect(workbench.harness.resume).toHaveBeenCalledWith("task_quick_a");
    const otherTaskCallsBeforeCompletion = vi.mocked(workbench.harness.api.taskSession.list).mock.calls
      .filter(([query]) => query.project_id === null).length;

    emit(workbench.harness, {
      action: "Pipeline completed",
      event_type: "completed",
      output: {
        warnings: [
          {
            code: "PERSISTENCE_WARNING",
            message: "Task metadata could not be saved",
            retryable: true,
            target: "metadata",
          },
          {
            code: "PERSISTENCE_WARNING",
            message: "Storyboard could not be saved",
            retryable: true,
            target: "storyboard",
          },
        ],
      },
      playback: PLAYBACK,
      progress: 1,
    });
    const warnings = [...document.querySelectorAll(".warning-list li")]
      .map((item) => item.textContent);
    expect(warnings).toEqual([
      "Task metadata could not be saved",
      "Storyboard could not be saved",
    ]);
    expect(screen.getByLabelText("Completed video")).toHaveProperty(
      "src",
      PLAYBACK.url,
    );
    expect(workbench.harness.subscriptions[0]?.dispose).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(
      vi.mocked(workbench.harness.api.taskSession.list).mock.calls
        .filter(([query]) => query.project_id === null),
    ).toHaveLength(otherTaskCallsBeforeCompletion + 1));
    await waitFor(() => expect(
      screen.getByRole("combobox", { name: "Rendering style" }),
    ).not.toHaveProperty("disabled", true));
    workbench.unmount();
  });

  it("releases non-retryable failures into a fresh document and ignores stale events", async () => {
    const workbench = renderWorkbench();
    await readyForm();
    await userEvent.type(screen.getByRole("textbox", { name: "Script" }), "Terminal failure.");
    await userEvent.click(screen.getByRole("button", { name: "Create" }));
    const staleSubscription = workbench.harness.subscriptions[0]!;

    emit(workbench.harness, {
      action: "Pipeline failed",
      error: {
        code: "WORKFLOW_FAILED",
        message: "Task execution failed permanently",
        retryable: false,
      },
      event_type: "failed",
      progress: 0.25,
    });

    await waitFor(() => expect(workbench.harness.prepare).toHaveBeenCalledTimes(2));
    expect(staleSubscription.dispose).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert").textContent).toContain(
      "Task execution failed permanently",
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Create" })).not.toHaveProperty(
        "disabled",
        true,
      ),
    );

    act(() => staleSubscription.listener({
      action: "Late running event",
      event_type: "progress",
      progress: 0.9,
    }));
    expect(screen.queryByText("Late running event")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain(
      "Task execution failed permanently",
    );
    workbench.unmount();
  });

  it("re-prepares after subscription installation fails", async () => {
    const harness = createApiHarness();
    vi.spyOn(harness.api.task, "subscribe").mockImplementation(() => {
      throw new Error("subscription unavailable");
    });
    const workbench = renderWorkbench(harness);
    await readyForm();
    await userEvent.type(screen.getByRole("textbox", { name: "Script" }), "Install owner.");

    await userEvent.click(screen.getByRole("button", { name: "Create" }));

    await waitFor(() => expect(harness.cancel).toHaveBeenCalledWith("task_quick_a"));
    await waitFor(() => expect(harness.prepare).toHaveBeenCalledTimes(2));
    expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toEqual([
      "Task could not be started",
    ]);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Create" })).not.toHaveProperty(
        "disabled",
        true,
      ),
    );
    workbench.unmount();
  });

  it("does not render a video without a PlaybackRef", async () => {
    const workbench = renderWorkbench();
    await readyForm();
    await userEvent.type(screen.getByRole("textbox", { name: "Script" }), "No playback yet.");
    await userEvent.click(screen.getByRole("button", { name: "Create" }));
    emit(workbench.harness, {
      action: "Pipeline completed",
      event_type: "completed",
      output: {},
      progress: 1,
    });
    expect(screen.queryByLabelText("Completed video")).toBeNull();
    workbench.unmount();
  });

  it("ignores stale import results and late start settlement after unmount", async () => {
    const first = deferred<{ display_name: string; resource: ResourceRef }>();
    const second = deferred<{ display_name: string; resource: ResourceRef }>();
    const start = deferred<{ task_id: string }>();
    const harness = createApiHarness();
    harness.resourceSelect
      .mockReset()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    harness.start.mockReset();
    harness.start.mockReturnValue(start.promise);
    const workbench = renderWorkbench(harness);
    await readyForm();
    const selectBgm = screen.getByRole("button", { name: "Select BGM" });
    fireEvent.click(selectBgm);
    fireEvent.click(selectBgm);
    second.resolve({ display_name: "new.wav", resource: BGM });
    expect(await screen.findByText("new.wav")).toBeDefined();
    first.resolve({ display_name: "old.wav", resource: REFERENCE_AUDIO });
    await first.promise;
    expect(screen.queryByText("old.wav")).toBeNull();

    await userEvent.type(screen.getByRole("textbox", { name: "Script" }), "Unmount start.");
    await userEvent.click(screen.getByRole("button", { name: "Create" }));
    workbench.unmount();
    start.resolve({ task_id: "task_late" });
    await waitFor(() => expect(harness.cancel).toHaveBeenCalledWith("task_late"));
  });

  it("ignores task subscription updates after unmount", async () => {
    const workbench = renderWorkbench();
    await readyForm();
    await userEvent.type(screen.getByRole("textbox", { name: "Script" }), "Unmount subscription.");
    await userEvent.click(screen.getByRole("button", { name: "Create" }));
    const subscription = workbench.harness.subscriptions[0]!;
    workbench.unmount();

    expect(() => subscription.listener({
      action: "Late event",
      event_type: "progress",
      progress: 0.5,
    })).not.toThrow();
    expect(subscription.dispose).toHaveBeenCalledTimes(1);
  });

  it("keeps one inline provider editor and clears the captured secret after save", async () => {
    const workbench = renderSettingsWorkbench();
    const providerRow = await screen.findByRole("button", {
      name: "OpenAI-compatible Text",
    });
    await userEvent.click(providerRow);

    expect(providerRow.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelectorAll("[data-provider-editor]")).toHaveLength(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("Advanced model capabilities")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Model settings gpt-4.1-mini" }));
    const modelSettings = within(screen.getByRole("dialog", { name: "Model settings" }));
    await userEvent.clear(modelSettings.getByLabelText("Model ID"));
    await userEvent.type(modelSettings.getByLabelText("Model ID"), "gpt-4.1-nano");
    await userEvent.click(modelSettings.getByRole("button", { name: "Apply" }));
    expect(screen.getByLabelText("Timeout (ms)")).toHaveProperty("readOnly", true);
    expect(screen.getByLabelText("Concurrency")).toHaveProperty("readOnly", true);
    expect(screen.getByLabelText("Proxy URL (optional)")).toHaveProperty(
      "readOnly",
      false,
    );
    await userEvent.type(screen.getByLabelText("API key"), "provider-secret");
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));

    await screen.findByText("Provider saved");
    expect(workbench.harness.providerSetCredential).toHaveBeenCalledWith(
      PROVIDER_PROFILE.profile_id,
      { kind: "bearer", secret: "provider-secret" },
    );
    expect(workbench.harness.providerUpsert).toHaveBeenCalledTimes(1);
    const savedDraft = workbench.harness.providerUpsert.mock.calls[0]![0];
    expect(savedDraft).toMatchObject({
      endpoint: { origin: "https://api.openai.com" },
      model_ids: ["gpt-4.1-nano"],
      profile_id: PROVIDER_PROFILE.profile_id,
    });
    expect(savedDraft).not.toHaveProperty("enabled");
    expect(savedDraft).not.toHaveProperty("models");
    expect(savedDraft).not.toHaveProperty("limits");
    expect(savedDraft).not.toHaveProperty("result_origins");
    expect(savedDraft).not.toHaveProperty("credential_configured");
    expect(workbench.harness.providerSetCredential.mock.invocationCallOrder[0])
      .toBeLessThan(workbench.harness.providerUpsert.mock.invocationCallOrder[0]!);
    expect(screen.getByLabelText("API key")).toHaveProperty("value", "");
    expect(document.body.textContent).not.toContain("provider-secret");
    workbench.unmount();
  });

  it("preserves a multi-origin result policy when the endpoint changes", async () => {
    const policyProfile: RendererProviderProfile = {
      ...CONFIGURED_PROVIDER_PROFILE,
      result_origins: ["https://api.openai.com", "https://results.example"],
    };
    const harness = createApiHarness();
    harness.providerList.mockResolvedValueOnce([policyProfile]);
    harness.providerUpsert.mockResolvedValueOnce({
      ...policyProfile,
      endpoint: {
        kind: "https",
        origin: "https://new-api.example",
        proxy: null,
      },
    });
    const workbench = renderSettingsWorkbench(harness);

    await userEvent.click(await screen.findByRole("button", {
      name: policyProfile.display_name,
    }));
    await userEvent.clear(screen.getByLabelText("Base URL"));
    await userEvent.type(
      screen.getByLabelText("Base URL"),
      "https://new-api.example",
    );
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));

    await screen.findByText("Provider saved");
    expect(harness.providerUpsert.mock.calls[0]![0])
      .not.toHaveProperty("result_origins");
    workbench.unmount();
  });

  it("omits result-policy editing when a text-only provider endpoint changes", async () => {
    const harness = createApiHarness();
    harness.providerList.mockResolvedValueOnce([CONFIGURED_PROVIDER_PROFILE]);
    harness.providerUpsert.mockResolvedValueOnce({
      ...CONFIGURED_PROVIDER_PROFILE,
      endpoint: {
        kind: "https",
        origin: "https://new-api.example",
        proxy: null,
      },
      result_origins: ["https://new-api.example"],
    });
    const workbench = renderSettingsWorkbench(harness);

    await userEvent.click(await screen.findByRole("button", {
      name: CONFIGURED_PROVIDER_PROFILE.display_name,
    }));
    await userEvent.clear(screen.getByLabelText("Base URL"));
    await userEvent.type(
      screen.getByLabelText("Base URL"),
      "https://new-api.example",
    );
    expect(screen.queryByLabelText("Result origins")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));

    await screen.findByText("Provider saved");
    expect(harness.providerUpsert.mock.calls[0]![0])
      .not.toHaveProperty("result_origins");
    expect(harness.providerUpsert.mock.calls[0]![0])
      .not.toHaveProperty("result_sources");
    workbench.unmount();
  });

  it("preserves the existing result policy on an unrelated save", async () => {
    const policyProfile: RendererProviderProfile = {
      ...CONFIGURED_PROVIDER_PROFILE,
      result_origins: ["https://api.openai.com", "https://results.example"],
    };
    const harness = createApiHarness();
    harness.providerList.mockResolvedValueOnce([policyProfile]);
    harness.providerUpsert.mockResolvedValueOnce(policyProfile);
    const workbench = renderSettingsWorkbench(harness);

    await userEvent.click(await screen.findByRole("button", {
      name: policyProfile.display_name,
    }));
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));

    await screen.findByText("Provider saved");
    expect(harness.providerUpsert.mock.calls[0]![0]).not.toHaveProperty("limits");
    expect(harness.providerUpsert.mock.calls[0]![0]).not.toHaveProperty("enabled");
    expect(harness.providerUpsert.mock.calls[0]![0])
      .not.toHaveProperty("result_origins");
    workbench.unmount();
  });

  it("reports provider load failure and permits exactly one expanded row", async () => {
    const failedHarness = createApiHarness();
    failedHarness.providerList.mockRejectedValueOnce(
      new Error("/private/providers.json provider-secret"),
    );
    const failedWorkbench = renderSettingsWorkbench(failedHarness);
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "Providers could not be loaded.",
    );
    expect(document.body.textContent).not.toMatch(/\/private|provider-secret/);
    failedWorkbench.unmount();

    const harness = createApiHarness();
    harness.providerList.mockResolvedValueOnce([
      PROVIDER_PROFILE,
      SECOND_PROVIDER_PROFILE,
    ]);
    const workbench = renderSettingsWorkbench(harness);
    const primary = await screen.findByRole("button", {
      name: "OpenAI-compatible Text",
    });
    const backup = screen.getByRole("button", { name: "Backup Text" });
    await userEvent.click(primary);
    expect(document.querySelectorAll("[data-provider-editor]")).toHaveLength(1);
    await userEvent.click(backup);
    expect(primary.getAttribute("aria-expanded")).toBe("false");
    expect(backup.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelectorAll("[data-provider-editor]")).toHaveLength(1);
    workbench.unmount();
  });

  it("renders transport-specific controls in one flat inline editor", async () => {
    const harness = createApiHarness();
    harness.providerList.mockResolvedValueOnce([
      COMFYUI_PROFILE,
      RUNNINGHUB_PROFILE,
      CONFIGURED_PROVIDER_PROFILE,
      EDGE_PROFILE,
    ]);
    const workbench = renderSettingsWorkbench(harness);

    await userEvent.click(await screen.findByRole("button", {
      name: "Local ComfyUI",
    }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelectorAll("[data-provider-editor]")).toHaveLength(1);
    expect(screen.getByLabelText("ComfyUI URL")).toHaveProperty(
      "value",
      "http://127.0.0.1:8188",
    );
    expect(screen.getByRole("combobox", { name: "Progress mode" })).toHaveProperty(
      "value",
      "websocket",
    );
    expect(screen.queryByLabelText("Model ID")).toBeNull();
    expect(screen.queryByRole("checkbox", {
      name: "JSON response support",
    })).toBeNull();
    expect(screen.queryByLabelText("Proxy URL (optional)")).toBeNull();
    expect(screen.queryByLabelText("API key")).toBeNull();
    expect(screen.queryByRole("button", { name: "Refresh workflows" })).toBeNull();
    expect(screen.getByText("Local workflows are ready.")).toBeDefined();

    await userEvent.click(screen.getByRole("button", {
      name: "RunningHub Workflows",
    }));
    expect(document.querySelectorAll("[data-provider-editor]")).toHaveLength(1);
    expect(screen.getByLabelText("Base URL")).toHaveProperty(
      "value",
      "https://www.runninghub.cn",
    );
    expect(screen.getByLabelText("Base URL")).toHaveProperty("readOnly", true);
    expect(screen.getByLabelText("Proxy URL (optional)")).toHaveProperty(
      "value",
      "https://proxy.example",
    );
    expect(screen.getByLabelText("Proxy URL (optional)")).toHaveProperty(
      "readOnly",
      false,
    );
    expect(screen.getByLabelText("API key")).toBeDefined();
    expect(screen.queryByLabelText("Model ID")).toBeNull();
    expect(screen.getByText("Workflow mappings need refresh.")).toBeDefined();
    expect(screen.getByRole("button", { name: "Refresh workflows" }))
      .toHaveProperty("disabled", false);

    await userEvent.click(screen.getByRole("button", {
      name: "OpenAI-compatible Text",
    }));
    expect(screen.getByLabelText("Base URL")).toBeDefined();
    expect(screen.getByRole("button", { name: "Model settings gpt-4.1-mini" })).toBeDefined();
    expect(screen.queryByRole("checkbox", { name: "JSON response support" }))
      .toBeNull();
    expect(screen.queryByRole("button", { name: "Refresh workflows" })).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Edge Speech" }));
    expect(screen.getByLabelText("Service")).toHaveProperty(
      "value",
      "Microsoft Edge Speech",
    );
    expect(screen.getByLabelText("Service")).toHaveProperty("readOnly", true);
    expect(screen.getByRole("button", { name: "Enable Edge Speech" })).toBeDefined();
    expect(screen.queryByLabelText("Base URL")).toBeNull();
    expect(screen.queryByLabelText("Proxy URL (optional)")).toBeNull();
    expect(screen.queryByLabelText("Result origins")).toBeNull();
    expect(screen.queryByLabelText("API key")).toBeNull();
    expect(screen.queryByRole("button", { name: "Refresh workflows" })).toBeNull();
    expect(screen.getByRole("button", { name: "Test Edge Speech" }))
      .toHaveProperty("disabled", false);
    workbench.unmount();
  });

  it("keeps the canonical profile and refreshed availability across row switches", async () => {
    const harness = createApiHarness();
    harness.providerList.mockResolvedValueOnce([
      RUNNINGHUB_PROFILE,
      CONFIGURED_PROVIDER_PROFILE,
    ]);
    const workbench = renderSettingsWorkbench(harness);

    await userEvent.click(await screen.findByRole("button", {
      name: "RunningHub Workflows",
    }));
    expect(screen.getByLabelText("Base URL")).toHaveProperty("readOnly", true);
    expect(screen.getByLabelText("Proxy URL (optional)")).toHaveProperty(
      "readOnly",
      false,
    );
    await userEvent.click(screen.getByRole("button", {
      name: "Refresh workflows",
    }));
    await screen.findByText("Workflows refreshed");

    await userEvent.click(screen.getByRole("button", {
      name: "OpenAI-compatible Text",
    }));
    await userEvent.click(screen.getByRole("button", {
      name: "RunningHub Workflows",
    }));

    expect(screen.getByLabelText("Base URL")).toHaveProperty(
      "value",
      "https://www.runninghub.cn",
    );
    expect(screen.getByLabelText("Timeout (ms)")).toHaveProperty(
      "value",
      "60000",
    );
    expect(screen.getByLabelText("Concurrency")).toHaveProperty("value", "2");
    expect(screen.getByLabelText("Proxy URL (optional)")).toHaveProperty(
      "value",
      "https://proxy.example",
    );
    expect(screen.getByText("21 ready, 0 mapping required, 0 unsupported"))
      .toBeDefined();
    expect(screen.queryByText("Workflow mappings need refresh.")).toBeNull();
    expect(screen.getByRole("button", { name: "Validate RunningHub Workflows" }))
      .toHaveProperty("disabled", false);
    workbench.unmount();
  });

  it("uses one per-row busy state for refresh, test, and save", async () => {
    const refreshResult = deferred<Awaited<
      ReturnType<OnePixApi["providers"]["refreshWorkflows"]>
    >>();
    const harness = createApiHarness();
    harness.providerList.mockResolvedValueOnce([RUNNINGHUB_PROFILE]);
    harness.providerRefresh.mockReset();
    harness.providerRefresh.mockReturnValue(refreshResult.promise);
    const workbench = renderSettingsWorkbench(harness);
    await userEvent.click(await screen.findByRole("button", {
      name: "RunningHub Workflows",
    }));

    const refresh = screen.getByRole("button", { name: "Refresh workflows" });
    const test = screen.getByRole("button", {
      name: "Validate RunningHub Workflows",
    });
    const save = screen.getByRole("button", { name: "Save Provider" });
    fireEvent.click(refresh);
    fireEvent.click(refresh);
    expect(harness.providerRefresh).toHaveBeenCalledTimes(1);
    expect(harness.providerRefresh).toHaveBeenCalledWith(
      RUNNINGHUB_PROFILE.profile_id,
    );
    expect(refresh).toHaveProperty("disabled", true);
    expect(test).toHaveProperty("disabled", true);
    expect(save).toHaveProperty("disabled", true);
    expect(screen.getByText("Refreshing workflows")).toBeDefined();

    refreshResult.resolve({
      profile_id: RUNNINGHUB_PROFILE.profile_id,
      workflow_availability: {
        mapping_required: 0,
        ready: 20,
        total: 21,
        unsupported_output: 1,
      },
    });
    await screen.findByText("Workflows refreshed");
    expect(screen.getByText("20 ready, 0 mapping required, 1 unsupported"))
      .toBeDefined();
    expect(refresh).toHaveProperty("disabled", false);
    expect(test).toHaveProperty("disabled", false);
    expect(save).toHaveProperty("disabled", false);
    workbench.unmount();
  });

  it("keeps a disabled RunningHub profile disabled until refresh proves readiness", async () => {
    const disabledRunningHub = {
      ...RUNNINGHUB_PROFILE,
      enabled: false,
      models: RUNNINGHUB_PROFILE.models.map((model) => ({
        ...model,
        verified: false,
      })),
    };
    const enabledRunningHub = {
      ...RUNNINGHUB_PROFILE,
      models: RUNNINGHUB_PROFILE.models.map((model) => ({
        ...model,
        verified: true,
      })),
    };
    const harness = createApiHarness();
    harness.providerList.mockResolvedValueOnce([disabledRunningHub]);
    harness.providerUpsert
      .mockResolvedValueOnce(disabledRunningHub)
      .mockResolvedValueOnce(enabledRunningHub);
    const workbench = renderSettingsWorkbench(harness);
    await userEvent.click(await screen.findByRole("button", {
      name: "RunningHub Workflows",
    }));

    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    await screen.findByText("Provider saved");
    expect(harness.providerUpsert.mock.calls[0]![0]).not.toHaveProperty("enabled");
    expect(harness.providerUpsert.mock.calls[0]![0]).not.toHaveProperty("models");
    expect(screen.getByRole("button", { name: "Validate RunningHub Workflows" }))
      .toHaveProperty("disabled", false);

    await userEvent.click(screen.getByRole("button", {
      name: "Refresh workflows",
    }));
    await screen.findByText("Workflows refreshed");
    await userEvent.click(screen.getByRole("button", {
      name: "Enable RunningHub Workflows",
    }));
    expect(harness.providerUpsert.mock.calls[1]![0]).toMatchObject({
      enabled: true,
      profile_id: RUNNINGHUB_PROFILE.profile_id,
    });
    expect(harness.providerUpsert.mock.calls[1]![0]).not.toHaveProperty("models");
    expect(screen.getByRole("button", { name: "Validate RunningHub Workflows" }))
      .toHaveProperty("disabled", false);
    workbench.unmount();
  });

  it("shows a safe inline refresh error and keeps the API key for retry", async () => {
    const harness = createApiHarness();
    harness.providerList.mockResolvedValueOnce([RUNNINGHUB_PROFILE]);
    harness.providerRefresh.mockRejectedValueOnce(
      new Error("/private/remote-workflow.json provider-secret"),
    );
    const workbench = renderSettingsWorkbench(harness);
    await userEvent.click(await screen.findByRole("button", {
      name: "RunningHub Workflows",
    }));
    await userEvent.type(screen.getByLabelText("API key"), "retry-secret");
    await userEvent.click(screen.getByRole("button", {
      name: "Refresh workflows",
    }));

    await screen.findByText("Workflow refresh failed.");
    expect(screen.getByLabelText("API key")).toHaveProperty(
      "value",
      "retry-secret",
    );
    expect(document.body.textContent).not.toMatch(
      /\/private|provider-secret|remote-workflow/,
    );
    workbench.unmount();
  });

  it("validates editable provider URL and model while keeping fixed fields read-only", async () => {
    const workbench = renderSettingsWorkbench();
    await userEvent.click(await screen.findByRole("button", {
      name: "OpenAI-compatible Text",
    }));
    const save = screen.getByRole("button", { name: "Save Provider" });

    await userEvent.clear(screen.getByLabelText("Base URL"));
    await userEvent.type(screen.getByLabelText("Base URL"), "http://provider.example");
    expect(save).toHaveProperty("disabled", true);

    await userEvent.clear(screen.getByLabelText("Base URL"));
    await userEvent.type(screen.getByLabelText("Base URL"), "https://provider.example");
    await userEvent.click(screen.getByRole("button", { name: "Model settings gpt-4.1-mini" }));
    const modelSettings = within(screen.getByRole("dialog", { name: "Model settings" }));
    const modelId = modelSettings.getByLabelText("Model ID");
    const apply = modelSettings.getByRole("button", { name: "Apply" });
    await userEvent.clear(modelId);
    expect(apply).toHaveProperty("disabled", true);

    await userEvent.type(modelId, "gpt-4.1-mini");
    await userEvent.click(apply);
    expect(screen.getByLabelText("Timeout (ms)")).toHaveProperty("readOnly", true);
    expect(screen.getByLabelText("Concurrency")).toHaveProperty("readOnly", true);
    expect(screen.getByLabelText("Proxy URL (optional)")).toHaveProperty(
      "readOnly",
      false,
    );
    expect(save).toHaveProperty("disabled", false);

    expect(workbench.harness.providerSetCredential).not.toHaveBeenCalled();
    expect(workbench.harness.providerUpsert).not.toHaveBeenCalled();
    workbench.unmount();
  });

  it("accepts only exact loopback ComfyUI endpoints and saves its progress mode", async () => {
    const starterComfyUi = {
      ...COMFYUI_PROFILE,
      enabled: false,
      models: COMFYUI_PROFILE.models.map((model) => ({
        ...model,
        verified: false,
      })),
    };
    const harness = createApiHarness();
    harness.providerList.mockResolvedValueOnce([starterComfyUi]);
    harness.providerUpsert.mockResolvedValueOnce({
      ...COMFYUI_PROFILE,
      models: COMFYUI_PROFILE.models.map((model) => ({
        ...model,
        verified: true,
      })),
      endpoint: {
        kind: "comfyui-local",
        origin: "http://127.0.0.1:8188",
        progress: "http",
        proxy: null,
      },
    });
    const workbench = renderSettingsWorkbench(harness);
    await userEvent.click(await screen.findByRole("button", {
      name: "Local ComfyUI",
    }));
    const origin = screen.getByLabelText("ComfyUI URL");
    const save = screen.getByRole("button", { name: "Save Provider" });

    await userEvent.clear(origin);
    await userEvent.type(origin, "http://localhost:8188");
    expect(save).toHaveProperty("disabled", true);
    expect(harness.providerUpsert).not.toHaveBeenCalled();

    await userEvent.clear(origin);
    await userEvent.type(origin, "http://127.0.0.1:8188");
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Progress mode" }),
      "http",
    );
    await userEvent.click(save);
    await screen.findByText("Provider saved");
    expect(harness.providerSetCredential).not.toHaveBeenCalled();
    expect(harness.providerUpsert).toHaveBeenCalledWith(expect.objectContaining({
      endpoint: {
        origin: "http://127.0.0.1:8188",
        progress: "http",
      },
    }));
    expect(harness.providerUpsert.mock.calls[0]![0]).not.toHaveProperty("enabled");
    expect(harness.providerUpsert.mock.calls[0]![0]).not.toHaveProperty("models");
    workbench.unmount();
  });

  it("keeps the provider editor keyboard order native and complete", async () => {
    const harness = createApiHarness();
    harness.providerList.mockResolvedValueOnce([CONFIGURED_PROVIDER_PROFILE]);
    const workbench = renderSettingsWorkbench(harness);
    const row = await screen.findByRole("button", {
      name: "OpenAI-compatible Text",
    });
    await userEvent.click(row);
    expect(document.activeElement).toBe(row);

    const orderedControls = [
      screen.getByLabelText("Alias"),
      screen.getByLabelText("Base URL"),
      screen.getByRole("button", { name: "Add model" }),
      screen.getByRole("button", { name: "Model settings gpt-4.1-mini" }),
      screen.getByRole("button", { name: "Remove model gpt-4.1-mini" }),
      screen.getByLabelText("Timeout (ms)"),
      screen.getByLabelText("Concurrency"),
      screen.getByLabelText("Proxy URL (optional)"),
      screen.getByLabelText("API key"),
      screen.getByRole("button", { name: "Validate OpenAI-compatible Text" }),
      screen.getByRole("button", { name: "Save Provider" }),
    ];
    for (const control of orderedControls) {
      await userEvent.tab();
      expect(document.activeElement).toBe(control);
    }
    workbench.unmount();
  });

  it("keeps RunningHub fields, refresh, test, and save in one keyboard sequence", async () => {
    const harness = createApiHarness();
    harness.providerList.mockResolvedValueOnce([{
      ...RUNNINGHUB_PROFILE,
      result_sources: { origins: ["https://www.runninghub.cn"], provider_managed: false },
    }]);
    const workbench = renderSettingsWorkbench(harness);
    const row = await screen.findByRole("button", {
      name: "RunningHub Workflows",
    });
    await userEvent.click(row);
    const resultOrigins = within(screen.getByRole("group", { name: "Result origins" }));
    expect(resultOrigins.getByText("https://www.runninghub.cn")).toBeDefined();
    expect(resultOrigins.queryByRole("textbox")).toBeNull();

    const orderedControls = [
      screen.getByLabelText("Alias"),
      screen.getByLabelText("Base URL"),
      screen.getByLabelText("Timeout (ms)"),
      screen.getByLabelText("Concurrency"),
      screen.getByLabelText("Proxy URL (optional)"),
      screen.getByLabelText("API key"),
      screen.getByRole("button", { name: "Refresh workflows" }),
      screen.getByRole("button", { name: "Validate RunningHub Workflows" }),
      screen.getByRole("button", { name: "Save Provider" }),
    ];
    for (const control of orderedControls) {
      await userEvent.tab();
      expect(document.activeElement).toBe(control);
    }
    workbench.unmount();
  });

  it("uses a wrap-capable Model ID control for long unbroken values", async () => {
    const harness = createApiHarness();
    harness.providerList.mockResolvedValueOnce([{
      ...CONFIGURED_PROVIDER_PROFILE,
      models: [{
        ...CONFIGURED_PROVIDER_PROFILE.models[0]!,
        model_id: LONG_MODEL_ID,
      }],
    }]);
    const workbench = renderSettingsWorkbench(harness);
    await userEvent.click(await screen.findByRole("button", {
      name: "OpenAI-compatible Text",
    }));

    await userEvent.click(screen.getByRole("button", { name: `Model settings ${LONG_MODEL_ID}` }));
    const modelSettings = within(screen.getByRole("dialog", { name: "Model settings" }));
    const modelControl = modelSettings.getByLabelText("Model ID");
    expect(modelControl.tagName).toBe("TEXTAREA");
    expect(modelControl).toHaveProperty("value", LONG_MODEL_ID);
    expect(modelControl.getAttribute("wrap")).toBe("soft");
    expect(appCss).toMatch(
      /\.provider-model-control\s*\{[^}]*overflow-wrap:\s*anywhere/s,
    );
    workbench.unmount();
  });

  it("prevents duplicate provider saves and connection tests while pending", async () => {
    const saveResult = deferred<RendererProviderProfile>();
    const testResult = deferred<{
      mode: "local-validation" | "remote-safe";
      model_id: string;
      provider_id: string;
    }>();
    const harness = createApiHarness();
    harness.providerList.mockResolvedValueOnce([CONFIGURED_PROVIDER_PROFILE]);
    harness.providerUpsert.mockReset();
    harness.providerUpsert.mockReturnValue(saveResult.promise);
    harness.providerTest.mockReset();
    harness.providerTest.mockReturnValue(testResult.promise);
    const workbench = renderSettingsWorkbench(harness);
    await userEvent.click(await screen.findByRole("button", {
      name: "OpenAI-compatible Text",
    }));

    const testButton = screen.getByRole("button", {
      name: "Validate OpenAI-compatible Text",
    });
    fireEvent.click(testButton);
    fireEvent.click(testButton);
    expect(harness.providerTest).toHaveBeenCalledTimes(1);
    expect(testButton).toHaveProperty("disabled", true);
    expect(screen.getByText("Validating configuration")).toBeDefined();
    testResult.resolve({
      mode: "local-validation",
      model_id: "gpt-4.1-mini",
      provider_id: "openai-compatible",
    });
    await screen.findByText("Configuration valid");

    const saveButton = screen.getByRole("button", { name: "Save Provider" });
    fireEvent.click(saveButton);
    fireEvent.click(saveButton);
    expect(harness.providerUpsert).toHaveBeenCalledTimes(1);
    expect(saveButton).toHaveProperty("disabled", true);
    expect(screen.getByText("Saving provider")).toBeDefined();
    saveResult.resolve(CONFIGURED_PROVIDER_PROFILE);
    await screen.findByText("Provider saved");
    workbench.unmount();
  });

  it("keeps save ownership across row switches and retains the newest canonical result", async () => {
    const firstSave = deferred<RendererProviderProfile>();
    const secondSave = deferred<RendererProviderProfile>();
    const firstCanonical: RendererProviderProfile = {
      ...CONFIGURED_PROVIDER_PROFILE,
      endpoint: {
        kind: "https",
        origin: "https://first-saved.example",
        proxy: null,
      },
    };
    const secondCanonical: RendererProviderProfile = {
      ...CONFIGURED_PROVIDER_PROFILE,
      endpoint: {
        kind: "https",
        origin: "https://newest-saved.example",
        proxy: null,
      },
    };
    const harness = createApiHarness();
    harness.providerList.mockResolvedValueOnce([
      CONFIGURED_PROVIDER_PROFILE,
      SECOND_PROVIDER_PROFILE,
    ]);
    harness.providerUpsert.mockReset();
    harness.providerUpsert
      .mockReturnValueOnce(firstSave.promise)
      .mockReturnValueOnce(secondSave.promise);
    const workbench = renderSettingsWorkbench(harness);
    const primaryRow = await screen.findByRole("button", {
      name: "OpenAI-compatible Text",
    });
    const backupRow = screen.getByRole("button", { name: "Backup Text" });

    await userEvent.click(primaryRow);
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    await userEvent.click(backupRow);
    await userEvent.click(primaryRow);

    const pendingSave = screen.getByRole("button", { name: "Save Provider" });
    expect(pendingSave).toHaveProperty("disabled", true);
    fireEvent.click(pendingSave);
    expect(harness.providerUpsert).toHaveBeenCalledTimes(1);

    firstSave.resolve(firstCanonical);
    await waitFor(() => expect(pendingSave).toHaveProperty("disabled", false));
    await waitFor(() =>
      expect(screen.getByLabelText("Base URL")).toHaveProperty(
        "value",
        "https://first-saved.example",
      )
    );
    await userEvent.click(backupRow);
    await userEvent.click(primaryRow);
    expect(screen.getByLabelText("Base URL")).toHaveProperty(
      "value",
      "https://first-saved.example",
    );

    await userEvent.clear(screen.getByLabelText("Base URL"));
    await userEvent.type(
      screen.getByLabelText("Base URL"),
      "https://newest-saved.example",
    );
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    secondSave.resolve(secondCanonical);
    await screen.findByText("Provider saved");
    await userEvent.click(backupRow);
    await userEvent.click(primaryRow);

    expect(screen.getByLabelText("Base URL")).toHaveProperty(
      "value",
      "https://newest-saved.example",
    );
    expect(harness.providerUpsert).toHaveBeenCalledTimes(2);
    workbench.unmount();
  });

  it("keeps refresh ownership across row switches and retains the newest availability", async () => {
    const firstRefresh = deferred<Awaited<
      ReturnType<OnePixApi["providers"]["refreshWorkflows"]>
    >>();
    const secondRefresh = deferred<Awaited<
      ReturnType<OnePixApi["providers"]["refreshWorkflows"]>
    >>();
    const harness = createApiHarness();
    harness.providerList.mockResolvedValueOnce([
      RUNNINGHUB_PROFILE,
      CONFIGURED_PROVIDER_PROFILE,
    ]);
    harness.providerRefresh.mockReset();
    harness.providerRefresh
      .mockReturnValueOnce(firstRefresh.promise)
      .mockReturnValueOnce(secondRefresh.promise);
    const workbench = renderSettingsWorkbench(harness);
    const runningHubRow = await screen.findByRole("button", {
      name: "RunningHub Workflows",
    });
    const openAiRow = screen.getByRole("button", {
      name: "OpenAI-compatible Text",
    });

    await userEvent.click(runningHubRow);
    await userEvent.click(screen.getByRole("button", {
      name: "Refresh workflows",
    }));
    await userEvent.click(openAiRow);
    await userEvent.click(runningHubRow);

    const pendingRefresh = screen.getByRole("button", {
      name: "Refresh workflows",
    });
    expect(pendingRefresh).toHaveProperty("disabled", true);
    fireEvent.click(pendingRefresh);
    expect(harness.providerRefresh).toHaveBeenCalledTimes(1);

    firstRefresh.resolve({
      profile_id: RUNNINGHUB_PROFILE.profile_id,
      workflow_availability: {
        mapping_required: 1,
        ready: 19,
        total: 21,
        unsupported_output: 1,
      },
    });
    await screen.findByText("19 ready, 1 mapping required, 1 unsupported");
    await waitFor(() => expect(pendingRefresh).toHaveProperty("disabled", false));
    await userEvent.click(pendingRefresh);
    secondRefresh.resolve({
      profile_id: RUNNINGHUB_PROFILE.profile_id,
      workflow_availability: {
        mapping_required: 0,
        ready: 21,
        total: 21,
        unsupported_output: 0,
      },
    });
    await screen.findByText("21 ready, 0 mapping required, 0 unsupported");
    await userEvent.click(openAiRow);
    await userEvent.click(runningHubRow);

    expect(screen.getByText("21 ready, 0 mapping required, 0 unsupported"))
      .toBeDefined();
    expect(harness.providerRefresh).toHaveBeenCalledTimes(2);
    workbench.unmount();
  });

  it("uses fixed-safe provider errors and lets newer edits survive save completion", async () => {
    const saveResult = deferred<RendererProviderProfile>();
    const harness = createApiHarness();
    harness.providerUpsert.mockReset();
    harness.providerUpsert.mockReturnValue(saveResult.promise);
    const workbench = renderSettingsWorkbench(harness);
    await userEvent.click(await screen.findByRole("button", {
      name: "OpenAI-compatible Text",
    }));
    await userEvent.type(screen.getByLabelText("API key"), "first-secret");
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    await userEvent.click(screen.getByRole("button", { name: "Model settings gpt-4.1-mini" }));
    const modelSettings = within(screen.getByRole("dialog", { name: "Model settings" }));
    await userEvent.clear(modelSettings.getByLabelText("Model ID"));
    await userEvent.type(modelSettings.getByLabelText("Model ID"), "newer-model");
    await userEvent.click(modelSettings.getByRole("button", { name: "Apply" }));
    await userEvent.type(screen.getByLabelText("API key"), "-newer");
    saveResult.resolve(CONFIGURED_PROVIDER_PROFILE);
    await screen.findByText("Provider saved");
    expect(within(screen.getByRole("group", { name: "Models" })).getByText("newer-model")).toBeDefined();
    expect(screen.getByLabelText("API key")).toHaveProperty(
      "value",
      "-newer",
    );
    expect(document.body.textContent).not.toContain("first-secret");
    workbench.unmount();

    const errorHarness = createApiHarness();
    errorHarness.providerList.mockResolvedValueOnce([CONFIGURED_PROVIDER_PROFILE]);
    errorHarness.providerTest.mockRejectedValueOnce(
      new Error("/private/provider-secret"),
    );
    errorHarness.providerUpsert.mockRejectedValueOnce(
      new Error("/private/provider-secret"),
    );
    const errorWorkbench = renderSettingsWorkbench(errorHarness);
    await userEvent.click(await screen.findByRole("button", {
      name: "OpenAI-compatible Text",
    }));
    await userEvent.click(screen.getByRole("button", {
      name: "Validate OpenAI-compatible Text",
    }));
    await screen.findByText("Configuration validation failed.");
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    await screen.findByText("Provider could not be saved.");
    expect(document.body.textContent).not.toMatch(/\/private|provider-secret/);
    errorWorkbench.unmount();

    const partialHarness = createApiHarness();
    partialHarness.providerUpsert.mockRejectedValueOnce(
      new Error("/private/provider-secret"),
    );
    const partialWorkbench = renderSettingsWorkbench(partialHarness);
    await userEvent.click(await screen.findByRole("button", {
      name: "OpenAI-compatible Text",
    }));
    await userEvent.type(screen.getByLabelText("API key"), "retry-secret");
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    await screen.findByText("Provider could not be saved.");
    expect(partialHarness.providerSetCredential).toHaveBeenCalledTimes(1);
    expect(partialHarness.providerUpsert).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("API key")).toHaveProperty(
      "value",
      "",
    );
    expect(document.body.textContent).not.toContain("retry-secret");
    partialWorkbench.unmount();
  });

  it("does not clear a newer API key edit after an older credential handoff", async () => {
    const credentialResult = deferred<{ credential_configured: true }>();
    const harness = createApiHarness();
    harness.providerSetCredential.mockReset();
    harness.providerSetCredential.mockReturnValue(credentialResult.promise);
    harness.providerUpsert.mockRejectedValueOnce(new Error("upsert failed"));
    const workbench = renderSettingsWorkbench(harness);
    await userEvent.click(await screen.findByRole("button", {
      name: "OpenAI-compatible Text",
    }));
    const apiKey = screen.getByLabelText("API key");
    await userEvent.type(apiKey, "revision-secret");
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    await waitFor(() =>
      expect(harness.providerSetCredential).toHaveBeenCalledTimes(1)
    );

    await userEvent.clear(apiKey);
    await userEvent.type(apiKey, "temporary-secret");
    await userEvent.clear(apiKey);
    await userEvent.type(apiKey, "revision-secret");
    credentialResult.resolve({ credential_configured: true });
    await screen.findByText("Provider could not be saved.");

    expect(apiKey).toHaveProperty("value", "revision-secret");
    const nonSecretDom = document.documentElement.cloneNode(true) as HTMLElement;
    nonSecretDom.querySelectorAll('input[type="password"]').forEach((input) => {
      input.remove();
    });
    expect(nonSecretDom.outerHTML).not.toContain("revision-secret");
    const dataAttributes = [...document.querySelectorAll("*")]
      .flatMap((element) =>
        [...element.attributes]
          .filter((attribute) => attribute.name.startsWith("data-"))
          .map((attribute) => attribute.value)
      )
      .join("\n");
    expect(dataAttributes).not.toContain("revision-secret");
    expect(document.body.textContent).not.toContain("revision-secret");
    expect(providerSettingsSource).not.toMatch(/\bsecretRef\b/u);
    workbench.unmount();
  });

  it("ignores provider load and save completions after unmount", async () => {
    const listResult = deferred<RendererProviderProfile[]>();
    const loadingHarness = createApiHarness();
    loadingHarness.providerList.mockReset();
    loadingHarness.providerList.mockReturnValue(listResult.promise);
    const loadingWorkbench = renderSettingsWorkbench(loadingHarness);
    loadingWorkbench.unmount();
    listResult.resolve([PROVIDER_PROFILE]);
    await listResult.promise;
    expect(document.querySelector("[data-provider-settings]")).toBeNull();

    const saveResult = deferred<RendererProviderProfile>();
    const savingHarness = createApiHarness();
    savingHarness.providerList.mockResolvedValueOnce([
      CONFIGURED_PROVIDER_PROFILE,
    ]);
    savingHarness.providerUpsert.mockReset();
    savingHarness.providerUpsert.mockReturnValue(saveResult.promise);
    const savingWorkbench = renderSettingsWorkbench(savingHarness);
    await userEvent.click(await screen.findByRole("button", {
      name: "OpenAI-compatible Text",
    }));
    await userEvent.click(screen.getByRole("button", { name: "Save Provider" }));
    savingWorkbench.unmount();
    saveResult.resolve(CONFIGURED_PROVIDER_PROFILE);
    await saveResult.promise;
    expect(document.querySelector("[data-provider-settings]")).toBeNull();
  });

  it("keeps the surface path-free, single-document, compact, and icon-backed", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1_280 });
    const workbench = renderWorkbench();
    await readyForm();
    expect(Object.keys(window.onePix).sort()).toEqual([
      "agent",
      "app",
      "batch",
      "cliSkill",
      "health",
      "history",
      "project",
      "providers",
      "resource",
      "settings",
      "storage",
      "task",
      "taskResources",
      "taskSession",
      "templates",
      "updates",
    ]);
    const otherGroupLabel = screen.getByText("Other");
    expect(otherGroupLabel.closest(".project-row-label")?.tagName).toBe("SPAN");
    expect(screen.queryByRole("button", { name: "Other" })).toBeNull();
    expect(screen.getByRole("button", { name: "Collapse Other" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Settings" })).toBeDefined();
    const tasks = document.querySelector("#tasks");
    const templates = document.querySelector("#templates");
    const history = document.querySelector("#history");
    const settings = document.querySelector("#settings");
    expect(tasks).not.toBeNull();
    expect(templates).toBeNull();
    expect(history).toBeNull();
    expect(settings).toBeNull();
    expect(screen.getByRole("heading", { name: "Global files" })).toBeDefined();
    expect(document.querySelectorAll("dialog")).toHaveLength(0);
    expect(document.querySelectorAll("details")).toHaveLength(1);
    expect(document.querySelector(".quick-create-card .task-activity-card")).toBeNull();
    expect(document.body.textContent).not.toMatch(/\/private|provider-secret/);
    expect(quickCreateSource).toMatch(/\bPlay\b/);
    expect(quickCreateSource).toMatch(/\bMusic\b/);
    expect(quickCreateSource).toMatch(/\bUpload\b/);
    expect(digitalHumanSource).toMatch(/\bImage\b/);
    expect(digitalHumanSource).toMatch(/\bPlay\b/);
    expect(imageToVideoSource).toMatch(/\bImages\b/);
    expect(imageToVideoSource).toMatch(/\bPlay\b/);
    expect(imageToVideoSource).not.toMatch(/TaskActivity|<ul|<dialog/);
    expect(actionTransferSource).toMatch(/\bImage\b/);
    expect(actionTransferSource).toMatch(/\bVideo\b/);
    expect(actionTransferSource).toMatch(/\bPlay\b/);
    expect(actionTransferSource).not.toMatch(/TaskActivity|<ul|<dialog/);
    expect(taskWorkspaceSource).toMatch(/\bClapperboard\b/);
    expect(taskWorkspaceSource).toMatch(/\bBlend\b/);
    expect(taskWorkspaceSource).toMatch(/\bUserRound\b/);
    expect(taskWorkspaceSource).toMatch(/\bListVideo\b/);
    expect(batchActivitySource).toMatch(/\bSquare\b/);
    expect(batchActivitySource).not.toMatch(/BrowserWindow|createPortal|<dialog/);
    expect(taskActivitySource).toMatch(/\bSquare\b/);
    expect(taskActivitySource).toMatch(/\bRotateCcw\b/);
    expect(`${quickCreateSource}\n${taskActivitySource}\n${batchActivitySource}`).not.toMatch(/BrowserWindow|createPortal/);
    workbench.unmount();
  });

  it.each([
    [390, "compact"],
    [1280, "wide"],
  ])("keeps the %ipx %s Quick Create layout structurally bounded", async (width, layout) => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
    const workbench = renderWorkbench();
    fireEvent(window, new Event("resize"));
    await readyForm();
    const main = screen.getByRole("main", { name: "onePix workbench" });
    expect(main.getAttribute("data-layout")).toBe(layout);
    expect(document.querySelector(".quick-create-flow > .task-activity-card")).not.toBeNull();
    // Field packing, control heights and overflow are checked against real
    // EN/CN window geometry in renderer-layout.electron.spec.ts.
    expect(appCss).toMatch(/\.source-type-control\s*\{[^}]*grid-template-columns:\s*repeat\(auto-fit, minmax\(72px, 1fr\)\)/s);
    expect(appCss).toMatch(/\.batch-progress-list\s*\{[^}]*max-height:\s*20rem[^}]*overflow:\s*auto/s);
    expect(appCss).toMatch(/\.batch-progress-row\s*\{[^}]*grid-template-columns:\s*2\.25rem minmax\(0, 1fr\) auto/s);
    expect(appCss).toMatch(/@media\s*\(max-width:\s*639px\)[\s\S]*\.new-task-context-controls\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/s);
    expect(appCss).toMatch(/@media\s*\(max-width:\s*639px\)[\s\S]*\.source-type-control\s*\{[^}]*grid-template-columns:\s*repeat\(auto-fit, minmax\(38px, 1fr\)\)/s);
    expect(appCss).toMatch(/@media\s*\(max-width:\s*639px\)[\s\S]*\.batch-progress-row\s*\{[^}]*grid-template-columns:\s*2\.25rem minmax\(0, 1fr\)/s);
    expect(appCss).toMatch(/@media\s*\(max-width:\s*639px\)[\s\S]*\.source-type-control button span\s*\{[^}]*display:\s*none/s);
    expect(appCss).toMatch(/\.agent-message-bubble\s*\{[^}]*overflow-wrap:\s*anywhere/s);
    expect(appCss).toMatch(/\.agent-context-list li > span\s*\{[^}]*min-width:\s*0[^}]*overflow-wrap:\s*anywhere/s);
    expect(composerCss).toMatch(/\.agent-composer:has\(\.conversation-draft-editor:focus-visible\)\s*\{[^}]*border-color:\s*var\(--color-accent\)[^}]*box-shadow:/s);
    expect(appCss).toMatch(/\.agent-composer-toolbar\s*\{[^}]*justify-content:\s*flex-start/s);
    expect(appCss).toMatch(/\.agent-skill-picker\s*\{[^}]*justify-content:\s*flex-start/s);
    expect(appCss).toMatch(/\.workspace-main:has\(\.agent-planning-workspace--conversation\)\s*\{[^}]*display:\s*grid[^}]*grid-template-rows:\s*minmax\(0, 1fr\)/s);
    expect(appCss).toMatch(/\.workspace-main \.workbench-band:has\(\.agent-planning-workspace--conversation\)\s*\{[^}]*display:\s*grid/s);
    expect(appCss).toMatch(/\.new-task-workspace:has\(\.agent-planning-workspace--conversation\)\s*\{[^}]*display:\s*grid[^}]*grid-template-rows:\s*minmax\(0, 1fr\)/s);
    expect(appCss).toMatch(/\.quick-create-flow:has\(> \.agent-planning-workspace--conversation\)\s*\{[^}]*grid-template-rows:\s*auto minmax\(0, 1fr\)/s);
    expect(appCss).toMatch(/\.agent-planning-workspace--conversation\s*\{[^}]*min-height:\s*0/s);
    expect(composerCss).toMatch(/\.conversation-submit\s*\{[^}]*width:\s*38px/s);
    expect(appCss).not.toMatch(/@media\s*\(max-width:\s*639px\)[\s\S]*\.agent-composer-toolbar\s*\{[^}]*flex-direction:\s*column/s);
    expect(appCss).not.toMatch(/@media\s*\(max-width:\s*639px\)[\s\S]*\.agent-planning-actions\s*\{[^}]*flex-direction:\s*column/s);
    // The display keeps its 16:9 ratio independently of the player's controls.
    expect(appCss).toMatch(/\.result-video:not\(:fullscreen\) > video\s*\{[^}]*aspect-ratio:\s*16\s*\/\s*9/s);
    expect(appCss).toMatch(/\.history-workbench\s*\{[^}]*grid-template-columns:\s*minmax\(300px, 0\.82fr\) minmax\(0, 1\.18fr\)/s);
    expect(appCss).toMatch(/\.history-final-media\s*[^}]*\{[^}]*aspect-ratio:\s*16\s*\/\s*9/s);
    expect(appCss).toMatch(/@media\s*\(max-width:\s*859px\)[\s\S]*\.history-workbench\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/s);
    expect(appCss).not.toMatch(/gradient|\.orb|overflow-x\s*:\s*(?:clip|hidden)/i);
    // File and conversation dialogs have their own overlay geometry; compact workbench surfaces stay bounded.
    const compactSurfaceCss=appCss.replace(/\.(?:project-file-preview|conversation-detail)-dialog\s*\{[^}]*\}/gu,"");
    // Compact fields use 8–9px, grouped controls and panels up to 10px.
    const radii = [...compactSurfaceCss.matchAll(/border-radius:\s*(\d+(?:\.\d+)?)px/gu)];
    expect(radii.length).toBeGreaterThan(0);
    for (const [, radius] of radii) expect(Number(radius)).toBeLessThanOrEqual(10);
    workbench.unmount();
  });
});

it("passes valid asset planning defaults and immediately updates narration toggles", async () => {
  const { AssetCreateForm } = await import("../src/renderer/src/features/tasks/AssetCreateForm.js");
  const { scopedOnePixApi } = await import("../src/renderer/src/features/tasks/NewTaskWorkspace.js");
  const harness=createApiHarness(), onPlanningDefaultsChange=vi.fn();
  render(<AssetCreateForm active={false} api={scopedOnePixApi(harness.api, { display_title: "New task", output_policy: "global" })} capabilityCatalog={CAPABILITY_CATALOG} capabilityCatalogLoading={false} onPlanningDefaultsChange={onPlanningDefaultsChange} onStartFailed={()=>{}} onStarted={()=>{}} onStarting={()=>{}} prepareCycle={0} utilityReady />);
  await waitFor(()=>expect(onPlanningDefaultsChange.mock.lastCall?.[0]).toMatchObject({schema_version:1,draft:{kind:"assets",narration_enabled:true},capability_defaults:{analysis:{selection:expect.any(Object)},text:{selection:expect.any(Object)}}}));
  await waitFor(()=>expect(screen.getByRole("checkbox",{name:"Generate narration"})).not.toHaveProperty("disabled",true));
  await userEvent.click(screen.getByRole("checkbox",{name:"Generate narration"}));
  await waitFor(()=>expect(onPlanningDefaultsChange.mock.lastCall?.[0]).toMatchObject({draft:{kind:"assets",narration_enabled:false}}));
});

it.each([false, true])("round trips history through the actual script form with explicit recipe=%s", async explicit => {
  const { QuickCreateForm } = await import("../src/renderer/src/features/tasks/QuickCreateForm.js");
  const { scopedOnePixApi } = await import("../src/renderer/src/features/tasks/NewTaskWorkspace.js");
  const { projectTaskCreationPreset } = await import("../src/utility/history/task-creation-preset.js");
  const { taskMetadataSchema, taskRunSchema } = await import("@onepix/domain");
  const template = templateSummarySchema.parse({ ...VIDEO_TEMPLATE, id: "onepix.1080x1920.video-default", parameters: { title: { type: "string", default: "" }, text: { type: "string", default: "" } } });
  const recipe = { bundle: templateBundleRefSchema.parse({ id: template.id, version: template.version, digest: template.digest }), parameters: { title: "Exact recipe title", text: "Exact recipe body" } };
  const input = createStandardInput({ schema_version: 2, mode: "fixed", text: "Original script", title: "Original title", text_selection: TEXT_SELECTION, speech: null, visual: { mode: "none" }, authoring: { schema_version: 1, narration: false, visual_kind: "graphic", ...(explicit ? { recipe } : {}) } }, { defaultTemplate: DEFAULT_TEMPLATE_REF });
  const preset = projectTaskCreationPreset({ artifacts: [], events: [], storyboard: undefined, metadata: taskMetadataSchema.parse({ task_id: "task_round_trip", input, status: "completed", created_at: "2026-09-18T00:00:00Z" }), run: taskRunSchema.parse({ schema_version: 1, task_id: "task_round_trip", pipeline_id: "standard", pipeline_version: "1.0.0", provider_invocation_scope: "direct", status: "completed", created_at: "2026-09-18T00:00:00Z", updated_at: "2026-09-18T00:00:00Z" }) });
  if (preset?.kind !== "script" || preset.draft.kind !== "script" || preset.configuration.kind !== "script") throw Error("script preset missing");
  const harness = createApiHarness();
  harness.api.templates.list = async () => [DEFAULT_TEMPLATE, template];
  const view = render(<QuickCreateForm active={false} api={scopedOnePixApi(harness.api, GLOBAL_WORKSPACE)} capabilityCatalog={CAPABILITY_CATALOG} capabilityCatalogLoading={false} initialDraft={preset.draft} initialConfiguration={preset.configuration} onStartFailed={()=>{}} onStarted={()=>{}} onStarting={()=>{}} prepareCycle={0} utilityReady />);
  await waitFor(()=>expect(screen.getByRole("button", { name: "Create" })).not.toHaveProperty("disabled", true));
  await userEvent.click(screen.getByRole("button", { name: "Create" }));
  await waitFor(()=>expect(harness.start).toHaveBeenCalledTimes(1));
  const request = harness.start.mock.calls[0]![1];
  expect(request.input.title).toBe("Original title");
  expect(request.input.authoring).toMatchObject({ narration: false, visual_kind: "graphic" });
  expect((request.input.authoring as { recipe?: unknown }).recipe).toEqual(explicit ? recipe : undefined);
  view.unmount();
});
