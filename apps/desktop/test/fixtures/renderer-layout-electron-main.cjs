const { app, BrowserWindow, ipcMain } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");

const [origin, userDataDirectory, widthValue, heightValue] = process.argv.slice(-4);
const width = Number.parseInt(widthValue, 10);
const height = Number.parseInt(heightValue, 10);

if (
  origin === undefined ||
  userDataDirectory === undefined ||
  !Number.isSafeInteger(width) ||
  !Number.isSafeInteger(height)
) {
  throw new Error("Renderer layout fixture arguments are invalid");
}

app.setPath("userData", userDataDirectory);

let layoutWindow;
const providerFixtureChannel = "onepix-test:provider-fixture";
const taskResourceFixtureChannel = "onepix-test:task-resource-fixture";
const historyFixtureChannel = "onepix-test:history-fixture";
const taskEventChannel = "onepix-test:layout-task-event";
const workspaceFixtureChannel = "onepix-test:project-workspace-fixture";
const updateCheckChannel = "onepix-test:update-check";
const updateDismissReminderChannel = "onepix-test:update-dismiss-reminder";
const updateDownloadChannel = "onepix-test:update-download";
const updateGetChannel = "onepix-test:update-get";
const updateInstallChannel = "onepix-test:update-install";
const updateStatusChannel = "onepix-test:update-status";
const providerDiagnosticsKey = Symbol.for("onepix.test.provider-fixture.v1");
const workspaceDiagnosticsKey = Symbol.for("onepix.test.project-workspace-fixture.v1");
const updateDiagnosticsKey = Symbol.for("onepix.test.update-fixture.v1");
const updateIdle = Object.freeze({
  current_version: "0.1.0",
  schema_version: 1,
  state: "idle",
});
const layoutResources = JSON.parse(process.env.ONEPIX_LAYOUT_RESOURCES ?? "[]");
const conversationDetail = process.env.ONEPIX_LAYOUT_CONVERSATION_DETAIL ? JSON.parse(process.env.ONEPIX_LAYOUT_CONVERSATION_DETAIL) : undefined;
const resourceSettingsActions = [];
globalThis[Symbol.for("onepix.test.resource-fixture.v1")] = resourceSettingsActions;
ipcMain.handle(taskResourceFixtureChannel, (_event, { operation, request }) => {
  const scope = request.target?.project_id
    ? { kind: "project", project_id: request.target.project_id }
    : { kind: "global" };
  const matches = (ref, identity) => ref.kind === identity.kind &&
    ref.id === identity.id && JSON.stringify(ref.scope) === JSON.stringify(identity.scope);
  const listPage = (kind) => {
    const items = layoutResources.map(item => item.descriptor).filter(item =>
      item.ref.kind === kind && JSON.stringify(item.ref.scope) === JSON.stringify(scope));
    return { schema_version: 1, scope, query_digest: "a".repeat(64), system_inventory_digest: "b".repeat(64), catalog_revision: 0, offset: 0, total_count: items.length, items };
  };
  const readPage = (page) => {
    const record = layoutResources.find(item => JSON.stringify(item.descriptor.ref) === JSON.stringify(page.ref));
    if (!record || page.offset !== 0) throw new Error("Unknown layout resource revision or page");
    const text = JSON.stringify(record.body);
    const state = { ref: record.descriptor.ref, state_revision: record.descriptor.state_revision, status: record.descriptor.status };
    const { ref, name, summary, origin, dependencies, applicability, created_at, updated_at } = record.descriptor;
    const metadata = { schema_version: 1, ref, name, summary, origin, dependencies, applicability, created_at, updated_at };
    return { format: "json", ref: page.ref, metadata, recorded_state: state, current_state: state, text, offset: 0, total_bytes: Buffer.byteLength(text) };
  };
  if (operation === "list") return { kind: "list", page: listPage(request.kind) };
  if (operation === "read") throw new Error("Task source paging is not used in the layout fixture");
  if (operation === "resolve") {
    const descriptor = layoutResources.find(item => JSON.stringify(item.descriptor.ref) === JSON.stringify(request.ref))?.descriptor;
    if (!descriptor) throw new Error("Unknown layout resource revision");
    return { kind: "resolve", descriptor };
  }
  if (operation !== "settings") throw new Error("Unknown layout resource operation");
  const action = request.action;
  resourceSettingsActions.push(action.kind);
  let value;
  switch (action.kind) {
    case "material": {
      if (action.action.kind !== "list") throw new Error("The layout catalog is read-only");
      const items = [{
        version: { scope, asset_id: "reference", revision: 1, digest: "a".repeat(64) },
        name: "城市公园 · 夜景参考", description: "石桥、灌木与远处的灯光",
        kind: "image", source: "manual", reference_count: 2, updated_at: null,
      }];
      value = { kind: "material", value: { kind: "page", scope, catalog_revision: 0,
        offset: 0, items, total_count: items.length } };
      break;
    }
    case "list": value = { kind: "list", page: listPage(action.resource_kind) }; break;
    case "pending": value = { kind: "pending", action: null, running: false }; break;
    case "get": {
      const record = layoutResources.find(item => matches(item.descriptor.ref, action.identity));
      value = { kind: "get", descriptor: record?.descriptor ?? null, body_summary: record
        ? { subtype: record.body.subtype ?? record.descriptor.ref.kind } : null };
      break;
    }
    case "read": value = { kind: "read", page: readPage(action.page) }; break;
    case "effect_for_resource": value = { kind: "effect_absent" }; break;
    case "changes": value = { kind: "changes", page: { schema_version: 1, scope, system_inventory_digest: "b".repeat(64), after_revision: action.after_revision, through_revision: 0, catalog_revision: 0, items: [] } }; break;
    default: throw new Error(`Layout resource action is not implemented: ${action.kind}`);
  }
  return { kind: "settings", value };
});
let updateRuntime;
let updateRuntimeUnsubscribe;
const historyTaskId = "task_history_layout_long";
const historyTitle =
  "Current launch reel with a deliberately extended title that must wrap cleanly without moving controls or clipping the task row";
const historySummary = Object.freeze({
  completed_at: "2026-08-04T10:02:00.000Z",
  created_at: "2026-08-04T10:00:00.000Z",
  diagnostic_code: null,
  duration_seconds: 65,
  export_available: true,
  frame_count: process.env.ONEPIX_LAYOUT_HISTORY_VIDEO === "true" ? 2 : 26,
  has_final_video: true,
  persistence_warning: true,
  pipeline_id: "standard",
  resumable: false,
  schema_version: 1,
  status: "completed",
  task_id: historyTaskId,
  title: historyTitle,
  updated_at: "2026-08-04T10:02:00.000Z",
});
const historyFinalMedia = Object.freeze({
  digest: "e".repeat(64),
  expires_at: "2099-01-01T00:00:00.000Z",
  id: "history_media_00000000000000000000000001",
  media_type: "video/mp4",
  purpose: "final_playback",
  schema_version: 1,
  size: 1024,
  task_id: historyTaskId,
  url: `${origin}/__onepix-test/history-final.mp4`,
});
const historyFrameMedia = Object.freeze({
  digest: "f".repeat(64),
  expires_at: "2099-01-01T00:00:00.000Z",
  id: "history_media_00000000000000000000000002",
  media_type: "image/webp",
  purpose: "frame_preview",
  schema_version: 1,
  size: 1024,
  task_id: historyTaskId,
  url: `${origin}/__onepix-test/history-frame.webp`,
});
const historyFrames = Object.freeze(Array.from({ length: process.env.ONEPIX_LAYOUT_HISTORY_VIDEO === "true" ? 2 : 26 }, (_, index) =>
  Object.freeze({
    duration_seconds: 2.5,
    index,
    media: process.env.ONEPIX_LAYOUT_HISTORY_VIDEO === "true" && index < 2
      ? { ...historyFinalMedia, purpose: "frame_preview" }
      : historyFrameMedia,
    media_kind: process.env.ONEPIX_LAYOUT_HISTORY_VIDEO === "true" && index < 2 ? "video" : "image",
    narration:
      `Frame ${String(index + 1)} narration carries enough production-safe words to wrap at the narrowest supported viewport while preserving a stable media box and readable action flow.`,
    schema_version: 1,
  })
));
const historyDetail = Object.freeze({
  delete_eligible: true,
  export_eligible: true,
  facts: Object.freeze([
    Object.freeze({ key: "format", label: "Format", value: "MP4" }),
    Object.freeze({ key: "source", label: "Source", value: "Current run" }),
  ]),
  final_media: historyFinalMedia,
  frames: historyFrames,
  schema_version: 1,
  summary: historySummary,
  terminal_diagnostic: null,
  warnings: Object.freeze([
    "The original published preview remains safe to inspect.",
  ]),
});
const longProviderModelId = `model_${"x".repeat(120)}`;
let credentialWrites = 0;
let providerCreates = 0;
let providerDefaultSets = 0;
let providerRemoves = 0;
let providerTests = 0;
let providerUpdates = 0;
let workflowRefreshes = 0;
const workflowProviderTestAttempts = new Map();
const providerLimits = {
  concurrency: 2,
  connect_timeout_ms: 5_000,
  first_byte_timeout_ms: 30_000,
  idle_timeout_ms: 30_000,
  max_attempts: 3,
  retry_base_delay_ms: 250,
  retry_max_delay_ms: 5_000,
  total_timeout_ms: 60_000,
};
const fixtureCapabilitySelection = Object.freeze({
  model_id: "fixture",
  profile_id: "provider_profile_00000000000000000000000000",
  provider_id: "deterministic",
});
const fixtureCapabilityCatalog = Object.freeze({
  defaults: Object.freeze({
    image: fixtureCapabilitySelection,
    speech: fixtureCapabilitySelection,
    text: fixtureCapabilitySelection,
    vision: fixtureCapabilitySelection,
  }),
  entries: Object.freeze(["image", "speech", "text", "video", "vision"].map(
    (capability) => Object.freeze({
      alias: "Production",
      capability,
      enabled: true,
      model_display_name: "fixture",
      model_id: fixtureCapabilitySelection.model_id,
      profile_id: fixtureCapabilitySelection.profile_id,
      provider_display_name: "Deterministic",
      provider_id: fixtureCapabilitySelection.provider_id,
      verified: true,
    }),
  )),
});
function directModel(adapterId, providerId, modelId, capability) {
  return {
    adapter: { id: adapterId, version: "1.0.0" },
    capabilities: [capability],
    input_modalities: capability === "video" ? ["text", "image"] : ["text"],
    model_id: modelId,
    output_modalities: [capability],
    parameter_schema: {},
    provider_id: providerId,
    verified: true,
    version: "1.0.0",
  };
}
let providerProfiles = [{
  adapter: { id: "openai-compatible", version: "1.0.0" },
  connection_mode: "local-validation",
  credential_kind: "bearer",
  credential_configured: false,
  display_name: "OpenAI-compatible Text",
  enabled: false,
  endpoint: { kind: "https", origin: "https://api.openai.com", proxy: null },
  limits: providerLimits,
  models: [{
    adapter: { id: "openai-compatible", version: "1.0.0" },
    capabilities: ["text"],
    input_modalities: ["text"],
    model_id: longProviderModelId,
    output_modalities: ["text", "json"],
    parameter_schema: {},
    provider_id: "openai-compatible",
    verified: false,
    version: "2025-04-14",
  }],
  profile_id: "provider_profile_01j00000000000000000000000",
  provider_id: "openai-compatible",
  result_origins: ["https://api.openai.com"],
}, {
  adapter: { id: "runninghub", version: "1.0.0" },
  alias: "RunningHub Workflows",
  connection_mode: "remote-safe",
  credential_kind: "bearer",
  credential_configured: false,
  display_name: `RunningHub Workflows ${"extended-provider-label-".repeat(4)}`,
  enabled: false,
  endpoint: {
    kind: "https",
    origin: "https://www.runninghub.cn",
    proxy: null,
  },
  limits: { ...providerLimits, concurrency: 4 },
  models: [{
    adapter: { id: "runninghub", version: "1.0.0" },
    capabilities: ["workflow"],
    input_modalities: ["text", "image", "audio", "video"],
    model_id: "workflow-runtime",
    output_modalities: ["image", "audio", "video"],
    parameter_schema: {},
    provider_id: "runninghub",
    verified: false,
    version: "1.0.0",
  }],
  profile_id: "provider_profile_01j00000000000000000000001",
  provider_id: "runninghub",
  result_origins: ["https://www.runninghub.cn"],
}, {
  adapter: { id: "comfyui", version: "1.0.0" },
  connection_mode: "remote-safe",
  credential_kind: "none",
  credential_configured: false,
  display_name: "Local ComfyUI",
  enabled: false,
  endpoint: {
    kind: "comfyui-local",
    origin: "http://127.0.0.1:8188",
    progress: "http",
    proxy: null,
  },
  limits: { ...providerLimits, concurrency: 1 },
  models: [{
    adapter: { id: "comfyui", version: "1.0.0" },
    capabilities: ["workflow"],
    input_modalities: ["text", "image", "audio", "video"],
    model_id: "workflow-runtime",
    output_modalities: ["image", "audio", "video"],
    parameter_schema: {},
    provider_id: "comfyui.local",
    verified: false,
    version: "1.0.0",
  }],
  profile_id: "provider_profile_01j00000000000000000000002",
  provider_id: "comfyui.local",
  result_origins: [],
}, {
  adapter: { id: "dashscope-media", version: "1.0.0" },
  connection_mode: "local-validation",
  credential_kind: "bearer",
  credential_configured: false,
  display_name: "DashScope Direct Media",
  enabled: false,
  endpoint: { kind: "https", origin: "https://dashscope.aliyuncs.com", proxy: null },
  limits: providerLimits,
  models: [
    directModel("dashscope-media", "dashscope", "qwen3.5-plus-2026-02-15", "vision"),
    directModel("dashscope-media", "dashscope", "wan2.6-t2i", "image"),
    directModel("dashscope-media", "dashscope", "wan2.7-image", "image"),
    directModel("dashscope-media", "dashscope", "wan2.7-image-pro", "image"),
    directModel("dashscope-media", "dashscope", "wan2.6-i2v", "video"),
    directModel("dashscope-media", "dashscope", "wan2.7-i2v-2026-04-25", "video"),
    directModel("dashscope-media", "dashscope", "wan2.7-r2v-2026-06-12", "video"),
    directModel("dashscope-media", "dashscope", "wan2.7-t2v-2026-06-12", "video"),
    directModel("dashscope-media", "dashscope", "wan2.7-videoedit", "video"),
  ],
  profile_id: "provider_profile_01j00000000000000000000003",
  provider_id: "dashscope",
  result_origins: ["https://dashscope-result.oss-cn-hangzhou.aliyuncs.com"],
}, {
  adapter: { id: "openai-image", version: "1.0.0" },
  connection_mode: "remote-safe",
  credential_kind: "bearer",
  credential_configured: false,
  display_name: "OpenAI Image",
  enabled: false,
  endpoint: { kind: "https", origin: "https://api.openai.com", proxy: null },
  limits: providerLimits,
  models: [directModel("openai-image", "openai-image", "gpt-image-2", "image")],
  profile_id: "provider_profile_01j00000000000000000000004",
  provider_id: "openai-image",
  result_origins: [],
}, {
  adapter: { id: "volcengine-ark-media", version: "1.0.0" },
  connection_mode: "local-validation",
  credential_kind: "bearer",
  credential_configured: false,
  display_name: "Volcengine Ark",
  enabled: false,
  endpoint: { kind: "https", origin: "https://ark.cn-beijing.volces.com", proxy: null },
  limits: providerLimits,
  models: [
    directModel("volcengine-ark-media", "volcengine-ark", "doubao-seedream-5-0-260128", "image"),
    directModel("volcengine-ark-media", "volcengine-ark", "doubao-seedance-2-0-260128", "video"),
  ],
  profile_id: "provider_profile_01j00000000000000000000005",
  provider_id: "volcengine-ark",
  result_origins: [],
}, {
  adapter: { id: "kling-video", version: "1.0.0" },
  connection_mode: "local-validation",
  credential_kind: "kling-access-secret",
  credential_configured: false,
  display_name: "Kling Video",
  enabled: false,
  endpoint: { kind: "https", origin: "https://api-beijing.klingai.com", proxy: null },
  limits: providerLimits,
  models: [directModel("kling-video", "kling", "kling-v3", "video")],
  profile_id: "provider_profile_01j00000000000000000000006",
  provider_id: "kling",
  result_origins: ["https://cdn.klingai.com"],
}, {
  adapter: { id: "edge-speech", version: "1.0.0" },
  connection_mode: "remote-safe",
  credential_kind: "none",
  credential_configured: false,
  display_name: "Edge Speech",
  enabled: false,
  endpoint: {
    kind: "edge-speech",
    origin: "https://speech.platform.bing.com",
    proxy: null,
  },
  limits: { ...providerLimits, concurrency: 1 },
  models: [{
    adapter: { id: "edge-speech", version: "1.0.0" },
    capabilities: ["speech"],
    input_modalities: ["text"],
    model_id: "edge-tts",
    output_modalities: ["audio"],
    parameter_schema: {},
    provider_id: "edge-speech",
    verified: true,
    version: "1.0.0",
  }],
  profile_id: "provider_profile_01j00000000000000000000007",
  provider_id: "edge-speech",
  result_origins: [],
}];
const providerStatePath = path.join(userDataDirectory, "provider-fixture-profiles.json");
const providerTemplateIds = Object.freeze({
  "chatterbox-local": "chatterbox-local",
  "comfyui.local": "comfyui-local",
  dashscope: "dashscope-media",
  "edge-speech": "edge-speech",
  kling: "kling-video",
  "openai-compatible": "openai-compatible",
  "openai-image": "openai-image",
  runninghub: "runninghub",
  "volcengine-ark": "volcengine-ark-media",
});
function normalizeProviderProfile(profile) {
  return {
  ...profile,
  alias: profile.alias ?? profile.display_name,
  editable_config: profile.editable_config ?? {},
  editable_limits: profile.editable_limits ?? {},
  template_id: profile.template_id ?? providerTemplateIds[profile.provider_id],
  template_version: 1,
  };
}
providerProfiles = providerProfiles.map(normalizeProviderProfile);
let providerGlobalModelSettings = Object.freeze({
  agent_defaults: Object.freeze({}),
  defaults: Object.freeze({}),
});
const namedOpenAiTemplate = Object.freeze({
  capabilities: ["text"],
  display_name: "OpenAI",
  editable_fields: [
    { default: "/v1", kind: "enum", name: "base_path", options: ["/v1"] },
    {
      kind: "model-id",
      name: "model_id",
      placeholder: "replace-with-provider-model-id",
    },
  ],
  invocation_scopes: ["agent-interactive", "direct"],
  model_catalog: { max_models: 10_000, mode: "refreshable" },
  profile_defaults: {
    adapter: { id: "llm-text", version: "1.0.0" },
    credential_kind: "bearer",
    enabled: false,
    endpoint: { kind: "https", origin: "https://api.openai.com", proxy: null },
    limits: providerLimits,
    models: [{
      adapter: { id: "llm-text", version: "1.0.0" },
      capabilities: ["text"],
      input_modalities: ["text"],
      model_id: "replace-with-provider-model-id",
      output_modalities: ["text", "json"],
      parameter_schema: {},
      provider_id: "openai",
      verified: true,
      version: "provider-managed",
    }],
    result_origins: [],
  },
  provider_id: "openai",
  template_id: "openai",
  template_version: 1,
});
const chatterboxTemplate = Object.freeze({
  capabilities: ["speech"],
  display_name: "Chatterbox Local",
  editable_fields: [
    { default: "/v1", kind: "enum", name: "base_path", options: ["/v1"] },
    { kind: "origin", name: "origin" },
    { kind: "model-id", name: "model_id" },
  ],
  invocation_scopes: ["agent-interactive", "direct"],
  profile_defaults: {
    adapter: { id: "direct-tts", version: "1.0.0" },
    credential_kind: "none",
    enabled: false,
    endpoint: { kind: "local-http", origin: "http://127.0.0.1:5001", proxy: null },
    limits: { ...providerLimits, concurrency: 1 },
    models: [{
      adapter: { id: "direct-tts", version: "1.0.0" },
      capabilities: ["speech"],
      input_modalities: ["text"],
      model_id: "chatterbox",
      output_modalities: ["audio"],
      parameter_schema: {},
      provider_id: "chatterbox-local",
      verified: true,
      version: "provider-managed",
    }],
    result_origins: [],
  },
  provider_id: "chatterbox-local",
  template_id: "chatterbox-local",
  template_version: 1,
});
const providerTemplates = Object.freeze([...providerProfiles.map((profile) => ({
  capabilities: [...new Set(profile.models.flatMap(({ capabilities }) => capabilities))],
  display_name: profile.display_name,
  editable_fields: profile.template_id === "openai-compatible"
    ? [{ kind: "origin", name: "origin" }, { kind: "model-id", name: "model_id" }]
    : profile.template_id === "comfyui-local"
    ? [
        { kind: "origin", name: "origin" },
        { default: "http", kind: "enum", name: "progress", options: ["http", "websocket"] },
      ]
    : [],
  invocation_scopes: ["agent-interactive", "direct"],
  ...(profile.template_id === "openai-compatible"
    ? { model_catalog: { max_models: 10_000, mode: "refreshable" } }
    : {}),
  profile_defaults: {
    adapter: profile.adapter,
    credential_kind: profile.credential_kind,
    enabled: false,
    endpoint: profile.endpoint,
    limits: profile.limits,
    models: profile.models,
    result_origins: profile.result_origins,
  },
  provider_id: profile.provider_id,
  template_id: profile.template_id,
  template_version: 1,
})), namedOpenAiTemplate, chatterboxTemplate]);
try {
  const persistedProfiles = JSON.parse(fs.readFileSync(providerStatePath, "utf8"));
  if (Array.isArray(persistedProfiles)) {
    providerProfiles = persistedProfiles.map(normalizeProviderProfile);
  }
} catch {
  // A new Playwright profile intentionally starts from the frozen fixture catalog.
}

function persistProviderProfiles() {
  const temporaryPath = `${providerStatePath}.tmp`;
  fs.writeFileSync(temporaryPath, JSON.stringify(providerProfiles), "utf8");
  fs.renameSync(temporaryPath, providerStatePath);
}
const webPreferences = Object.freeze({
  additionalArguments: [
    ...(process.env.ONEPIX_LAYOUT_DURABLE_TASKS === "true" ? ["--onepix-layout-durable-tasks"] : []),
    ...(process.env.ONEPIX_LAYOUT_AGENT_MODELS === "true" ? ["--onepix-layout-agent-models"] : []),
  ],
  backgroundThrottling: false,
  // Keep the isolated fullscreen regression independent of macOS Spaces.
  disableHtmlFullscreenWindowResize: process.env.ONEPIX_LAYOUT_HISTORY_VIDEO === "true",
  contextIsolation: true,
  nodeIntegration: false,
  preload: path.join(__dirname, "renderer-layout-electron-preload.cjs"),
  sandbox: true,
  webSecurity: true,
});
globalThis.__onePixLayoutWebPreferences = webPreferences;
Object.defineProperty(app, providerDiagnosticsKey, {
  configurable: true,
  value: Object.freeze({
    snapshot: () => ({
      credentialWrites,
      profileIdentities: providerProfiles.map((profile) => Object.freeze({
        model_id: profile.models[0]?.model_id ?? null,
        profile_id: profile.profile_id,
        provider_id: profile.provider_id,
      })),
      providerCreates,
      providerDefaultSets,
      providerRemoves,
      providerTests,
      providerUpdates,
      workflowRefreshes,
    }),
  }),
});

let historyAvailable = true;

const fixtureProjectId = `project_${"p".repeat(26)}`;
const fixtureSelectionId = `project_selection_${"s".repeat(26)}`;
const fixtureProjectStatePath = path.join(userDataDirectory, "project-workspace-fixture.json");
const fixtureSelectedProjectRoot = path.join(userDataDirectory, "selected-project-root");
const fixtureRelocatedProjectRoot = path.join(userDataDirectory, "relocated-project-root");
const workspaceFixtureCalls = [];
const openedFixtureRoots = [];

function recordWorkspaceFixtureCall(operation, details = {}) {
  workspaceFixtureCalls.push(Object.freeze({ operation, ...details }));
}

Object.defineProperty(app, workspaceDiagnosticsKey, {
  configurable: true,
  value: Object.freeze({
    snapshot: () => Object.freeze({
      calls: Object.freeze([...workspaceFixtureCalls]),
      openedRoots: Object.freeze([...openedFixtureRoots]),
      state: readFixtureProjectState(),
    }),
    transitionTask: (title, transition) => transitionFixtureTask(title, transition),
  }),
});

function readFixtureProjectState() {
  try {
    const value = JSON.parse(fs.readFileSync(fixtureProjectStatePath, "utf8"));
    return value !== null && typeof value === "object" ? value : { project: undefined, tasks: [] };
  } catch {
    return { project: undefined, tasks: [] };
  }
}

function writeFixtureProjectState(state) {
  fs.mkdirSync(userDataDirectory, { recursive: true });
  fs.writeFileSync(fixtureProjectStatePath, JSON.stringify(state), "utf8");
}

function ensureDefaultFixtureRoot() {
  if (fs.existsSync(fixtureSelectedProjectRoot)) return;
  fs.mkdirSync(path.join(fixtureSelectedProjectRoot, "Source"), { recursive: true });
  fs.writeFileSync(
    path.join(fixtureSelectedProjectRoot, "brief.txt"),
    "Safe fixture preview",
    "utf8",
  );
  fs.writeFileSync(
    path.join(fixtureSelectedProjectRoot, "reference.png"),
    "opaque fixture image",
    "utf8",
  );
  fs.writeFileSync(
    path.join(fixtureSelectedProjectRoot, "Source", "reference.png"),
    "nested fixture image",
    "utf8",
  );
}

function fixtureProjectRoot(project) {
  return project?.root_location === "relocated"
    ? fixtureRelocatedProjectRoot
    : fixtureSelectedProjectRoot;
}

function fixtureProjectAvailability(project) {
  if (project === undefined) return "missing";
  const root = fixtureProjectRoot(project);
  try {
    const stats = fs.statSync(root);
    if (!stats.isDirectory()) return "missing";
    if ((stats.mode & 0o444) === 0) return "unreadable";
    fs.accessSync(root, fs.constants.R_OK);
    return "available";
  } catch (error) {
    return error?.code === "EACCES" ? "unreadable" : "missing";
  }
}

function fixtureProjectSummary(project) {
  return Object.freeze({
    availability: fixtureProjectAvailability(project),
    display_name: project.display_name,
    project_id: fixtureProjectId,
    revision: project.revision,
    schema_version: 1,
  });
}

function completeFixtureUsage(activeExecutionMs = 65_432) {
  return Object.freeze({
    active_execution_ms: activeExecutionMs,
    cache_eligible_lookups: 8,
    cache_hits: 6,
    first_response_ms: 842,
    generation_requests: 12,
    input_tokens: 12_345,
    output_tokens: 6_789,
    schema_version: 1,
    token_reporting: "complete",
  });
}

function fixtureUsageForTitle(title) {
  if (title.includes("Unavailable")) return undefined;
  if (title.includes("Partial")) {
    return Object.freeze({
      active_execution_ms: 4_000,
      cache_eligible_lookups: null,
      cache_hits: null,
      first_response_ms: null,
      generation_requests: 2,
      input_tokens: null,
      output_tokens: 678,
      schema_version: 1,
      token_reporting: "partial",
    });
  }
  return completeFixtureUsage(title.includes("Running") ? 3_000 : 65_432);
}

const currentLayoutTask = Object.freeze({
  schema_version: 1, task_session_id: `task_session_${"l".repeat(26)}`,
  created_at: "2026-08-04T10:00:00Z", updated_at: "2026-08-04T10:02:00Z",
  display_title: "Current launch reel with a deliberately extended title that must wrap cleanly without moving controls or clipping the task row",
  kind: "manual", phase: "idle", revision: 1, output_policy: "global", run_count: 1,
  latest_run: { task_id: "task_history_layout_long", ordinal: 1, selected: true,
    status: "completed", artifact_available: true, updated_at: "2026-08-04T10:02:00Z" },
});

function fixtureTaskSessionSummary(task) {
  return {
    schema_version: 1,
    task_session_id: `task_session_${require("node:crypto").createHash("sha256").update(task.task_id).digest("hex").slice(0, 26)}`,
    created_at: task.created_at, updated_at: task.updated_at,
    display_title: task.title, kind: "manual", phase: task.status === "running" ? "running" : "idle",
    revision: task.revision ?? 1, output_policy: task.project_id === undefined ? "global" : "project",
    ...(task.project_id === undefined ? {} : { project_id: task.project_id }), run_count: 1,
    latest_run: { task_id: task.task_id, ordinal: 1, selected: true, status: task.status,
      artifact_available: true, updated_at: task.updated_at },
  };
}

function fixtureHistorySummary(task) {
  return Object.freeze({
    completed_at: task.completed_at,
    created_at: task.created_at,
    diagnostic_code: task.diagnostic_code,
    duration_seconds: task.duration_seconds,
    export_available: task.export_available,
    frame_count: task.frame_count,
    has_final_video: task.has_final_video,
    persistence_warning: task.persistence_warning,
    pipeline_id: task.pipeline_id,
    ...(task.project_id === undefined ? {} : { project_id: task.project_id }),
    resumable: task.resumable,
    schema_version: 1,
    status: task.status,
    task_id: task.task_id,
    title: task.title,
    updated_at: task.updated_at,
  });
}

function transitionFixtureTask(title, transition) {
  const state = readFixtureProjectState();
  const index = (state.tasks ?? []).findIndex((task) => task.title === title);
  if (index < 0) throw new Error("Project workspace fixture task is unavailable");
  const task = state.tasks[index];
  if (task.status !== "running" || task.resource_usage === undefined) {
    throw new Error("Project workspace fixture task cannot transition");
  }
  if (transition === "pause" && task.usage_phase !== "running") {
    throw new Error("Project workspace fixture task is not running");
  }
  if (transition === "resume" && task.usage_phase !== "paused") {
    throw new Error("Project workspace fixture task is not paused");
  }
  if (transition !== "pause" && transition !== "resume") {
    throw new Error("Project workspace fixture transition is invalid");
  }
  const next = Object.freeze({
    ...task,
    resource_usage: transition === "resume"
      ? Object.freeze({
        ...task.resource_usage,
        active_execution_ms: task.resource_usage.active_execution_ms + 2_000,
      })
      : task.resource_usage,
    simulated_elapsed_ms: task.simulated_elapsed_ms +
      (transition === "pause" ? 60_000 : 2_000),
    updated_at: transition === "pause"
      ? "2026-08-15T00:01:00.000Z"
      : "2026-08-15T00:01:02.000Z",
    usage_phase: transition === "pause" ? "paused" : "running",
  });
  const tasks = [...state.tasks];
  tasks[index] = next;
  writeFixtureProjectState({ ...state, tasks });
  recordWorkspaceFixtureCall(transition === "pause" ? "pauseTask" : "resumeTask", {
    task_id: task.task_id,
  });
  if (layoutWindow !== undefined && !layoutWindow.isDestroyed()) {
    layoutWindow.webContents.send(taskEventChannel, Object.freeze({
      action: "Fixture resource usage changed",
      event_type: "progress",
      progress: 0.5,
    }));
  }
}

function fixtureProjectFiles(scope, parentNodeId, cursor) {
  const project = readFixtureProjectState().project;
  if (scope?.kind === "project" && (
    project === undefined || scope.project_id !== fixtureProjectId ||
    fixtureProjectAvailability(project) !== "available"
  )) {
    throw new Error("Project fixture root is unavailable");
  }
  const root = parentNodeId === null;
  const sourceNode = `project_node_${"d".repeat(26)}`;
  const noteNode = `project_node_${"t".repeat(26)}`;
  const imageNode = `project_node_${"i".repeat(26)}`;
  const directory = scope?.kind === "project" && project !== undefined
    ? parentNodeId === sourceNode
      ? path.join(fixtureProjectRoot(project), "Source")
      : parentNodeId === null ? fixtureProjectRoot(project) : undefined
    : undefined;
  const relativeParent = parentNodeId === sourceNode ? "Source" : "";
  const items = directory === undefined || cursor !== null
    ? []
    : fs.readdirSync(directory, { withFileTypes: true })
      .filter((entry) => !entry.isSymbolicLink())
      .sort((left, right) => left.name.localeCompare(right.name))
      .map((entry, index) => {
        const entryPath = path.join(directory, entry.name);
        const relativePath = relativeParent.length === 0
          ? entry.name
          : `${relativeParent}/${entry.name}`;
        const nodeId = entry.name === "Source" ? sourceNode
          : entry.name === "brief.txt" || entry.name === "safe-note.txt" ? noteNode
          : entry.name === "reference.png" ? imageNode
          : `project_node_${String(index + 1).padStart(26, "0")}`;
        return Object.freeze({
          expandable: entry.isDirectory(),
          kind: entry.isDirectory() ? "directory" : "file",
          label: entry.name,
          ...(entry.name.endsWith(".png") ? { media_type: "image/png" } : {}),
          node_id: nodeId,
          relative_path: relativePath,
          schema_version: 1,
          ...(entry.isFile() ? { size: fs.statSync(entryPath).size } : {}),
        });
      });
  return Object.freeze({
    cursor: null,
    items: Object.freeze(items),
    schema_version: 1,
    scope,
    scope_revision: scope?.kind === "global" ? 0 : project?.revision ?? 0,
  });
}

ipcMain.handle(workspaceFixtureChannel, (_event, request) => {
  const state = readFixtureProjectState();
  const project = state.project;
  switch (request?.operation) {
    case "pickFolder":
      ensureDefaultFixtureRoot();
      return Object.freeze({
        derived_display_name: "Spring launch",
        expires_at: "2099-01-01T00:00:00.000Z",
        selection_id: fixtureSelectionId,
      });
    case "create": {
      if (request.selectionId !== fixtureSelectionId) throw new Error("Invalid fixture selection");
      const created = {
        display_name: request.displayName,
        revision: 0,
        root_location: "selected",
      };
      recordWorkspaceFixtureCall("create", { selection_id: request.selectionId });
      writeFixtureProjectState({ ...state, project: created });
      return fixtureProjectSummary(created);
    }
    case "list":
      recordWorkspaceFixtureCall("list");
      return Object.freeze(project === undefined ? [] : [fixtureProjectSummary(project)]);
    case "rename": {
      recordWorkspaceFixtureCall("rename", { project_id: request.projectId });
      if (project === undefined || request.projectId !== fixtureProjectId ||
          request.expectedRevision !== project.revision) throw new Error("Project fixture revision conflict");
      const next = { ...project, display_name: request.displayName, revision: project.revision + 1 };
      writeFixtureProjectState({ ...state, project: next });
      return fixtureProjectSummary(next);
    }
    case "remove":
      recordWorkspaceFixtureCall("remove", { project_id: request.projectId });
      if (project === undefined || request.projectId !== fixtureProjectId ||
          request.expectedRevision !== project.revision) throw new Error("Project fixture revision conflict");
      writeFixtureProjectState({ ...state, project: undefined });
      return Object.freeze({ removed: true });
    case "relocate": {
      recordWorkspaceFixtureCall("relocate", { project_id: request.projectId });
      if (project === undefined || request.projectId !== fixtureProjectId ||
          request.expectedRevision !== project.revision) return undefined;
      if (fixtureProjectAvailability({ ...project, root_location: "relocated" }) !== "available") {
        return undefined;
      }
      const next = {
        ...project,
        revision: project.revision + 1,
        root_location: "relocated",
      };
      writeFixtureProjectState({ ...state, project: next });
      return fixtureProjectSummary(next);
    }
    case "listFiles":
      recordWorkspaceFixtureCall("listFiles", { parent_node_id: request.parentNodeId, scope: request.scope });
      return fixtureProjectFiles(request.scope, request.parentNodeId, request.cursor);
    case "previewFile":
      recordWorkspaceFixtureCall("previewFile", { node_id: request.nodeId, scope: request.scope });
      return Object.freeze({
        kind: "text",
        label: "brief.txt",
        node_id: request.nodeId,
        schema_version: 1,
        text: "Safe fixture preview",
      });
    case "referenceFile":
      recordWorkspaceFixtureCall("referenceFile", { node_id: request.nodeId, scope: request.scope });
      return Object.freeze({
        display_name: "reference.png",
        resource: Object.freeze({
          digest: "c".repeat(64),
          id: `res_${"r".repeat(26)}`,
          schema_version: 1,
          task_id: request.taskId,
        }),
      });
    case "referenceFileForAgent":
      recordWorkspaceFixtureCall("referenceFileForAgent", { node_id: request.nodeId, scope: request.scope });
      return Object.freeze({
        display_label: "brief.txt",
        document_id: "project_fixture_document",
        scope: Object.freeze({ id: fixtureProjectId, kind: "project" }),
        source_sha256: "c".repeat(64),
      });
    case "captureFileForCreation": {
      // Controlled renderer receipt only. This fixture does not attest native custody.
      if (request.scope?.kind !== "project" || request.scope.project_id !== fixtureProjectId ||
          project === undefined || fixtureProjectAvailability(project) !== "available") {
        throw new Error("Project fixture capture scope is unavailable");
      }
      if (request.taskSessionId !== undefined && !(state.tasks ?? []).some(task =>
        fixtureTaskSessionSummary(task).task_session_id === request.taskSessionId &&
        task.project_id === request.scope.project_id) && !(conversationDetail?.task_session_id===request.taskSessionId&&conversationDetail.project_id===request.scope.project_id)) throw new Error("Project fixture capture task scope is unavailable");
      const node = fixtureProjectFiles(request.scope, null, null).items.find(item => item.node_id === request.nodeId);
      if (!node || node.kind === "file" && (node.size < 1 || node.size > 16 * 1024 * 1024)) throw new Error("Unknown project fixture capture node");
      const selected = path.join(fixtureProjectRoot(project), node.relative_path);
      if (fs.lstatSync(selected).isSymbolicLink() || !(node.kind==="directory"?fs.lstatSync(selected).isDirectory():fs.lstatSync(selected).isFile())) throw new Error("Project fixture capture requires a regular node");
      const bytes = node.kind==="directory"?Buffer.from(JSON.stringify({kind:"directory",relative_path:node.relative_path,schema_version:1})+"\n"):fs.readFileSync(selected), digest = createHash("sha256").update(bytes).digest("hex"),
        kind = node.kind==="directory"?"directory":node.media_type?.startsWith("image/") ? "image" : /\.(?:txt|md|json|srt|vtt|yaml|yml)$/u.test(node.label) ? "text" : undefined;
      if (kind === undefined) throw new Error("Unsupported project fixture capture type");
      const receipt = Object.freeze({ schema_version: 1, id: `agent_file_${createHash("sha256").update(JSON.stringify([request.scope, request.nodeId, digest])).digest("hex").slice(0, 32)}`, digest, display_name: node.label, kind, scope: request.scope });
      recordWorkspaceFixtureCall("captureFileForCreation", { node_id: request.nodeId, scope: request.scope, ...(request.taskSessionId === undefined ? {} : { task_session_id: request.taskSessionId }), receipt });
      return receipt;
    }
    case "getWorkspaceGrant": {
      if(!conversationDetail||request.taskSessionId!==conversationDetail.task_session_id)throw Error("Unknown conversation workspace fixture");
      return {schema_version:1,root_id:"root_fixture",task_id:"task_workspace_fixture",output_prefix:"onepix-output/task_workspace_fixture",writable_prefixes:[],revoked:false,revision:0};
    }
    case "openFolder":
      recordWorkspaceFixtureCall("openFolder", { scope: request.scope });
      if (request.scope?.kind === "project") {
        if (project === undefined || request.scope.project_id !== fixtureProjectId ||
            fixtureProjectAvailability(project) !== "available") {
          throw new Error("Project fixture root is unavailable");
        }
        openedFixtureRoots.push(fixtureProjectRoot(project));
      }
      return undefined;
    case "renameTask":
      recordWorkspaceFixtureCall("renameTask", { task_id: request.taskId });
      writeFixtureProjectState({
        ...state,
        tasks: (state.tasks ?? []).map((task) => task.task_id === request.taskId
          ? { ...task, title: request.displayName }
          : task),
      });
      return Object.freeze({
        created_at: "2026-08-15T00:00:00.000Z",
        display_title: request.displayName,
        output_policy: "global",
        schema_version: 1,
        task_id: request.taskId,
        updated_at: "2026-08-15T00:00:00.000Z",
      });
    case "getTaskSession": {
      if (!conversationDetail || conversationDetail.task_session_id !== request.request.task_session_id) throw Error("Unknown conversation layout fixture");
      return conversationDetail;
    }
    case "listTaskSessions": {
      const query = request.request;
      const items = [currentLayoutTask, ...(conversationDetail ? [{schema_version:1,task_session_id:conversationDetail.task_session_id,display_title:conversationDetail.display_title,kind:conversationDetail.kind,phase:conversationDetail.phase,revision:conversationDetail.revision,output_policy:conversationDetail.output_policy,...(conversationDetail.project_id?{project_id:conversationDetail.project_id}:{}),created_at:conversationDetail.created_at,updated_at:conversationDetail.updated_at,run_count:0}] : []), ...(state.tasks ?? []).map(fixtureTaskSessionSummary)].filter(item =>
        query.project_id === null ? item.project_id === undefined : query.project_id === undefined || item.project_id === query.project_id);
      return { schema_version: 1, items };
    }
    case "updateTaskSession":
    case "deleteTaskSession": {
      const input = request.request;
      if(request.operation==="updateTaskSession"&&conversationDetail?.task_session_id===input.task_session_id){
        if(conversationDetail.revision!==input.expected_revision)throw Error("Conversation fixture revision conflict");
        Object.assign(conversationDetail,{...(input.agent_composition?{agent_composition:input.agent_composition}:{}),revision:input.expected_revision+1});
        recordWorkspaceFixtureCall("updateTaskSession",{task_session_id:input.task_session_id,agent_composition:conversationDetail.agent_composition});return conversationDetail;
      }
      const index = (state.tasks ?? []).findIndex(task => fixtureTaskSessionSummary(task).task_session_id === input.task_session_id);
      if (index < 0) throw Error("Current fixture task is unavailable");
      const task = state.tasks[index];
      if (fixtureTaskSessionSummary(task).revision !== input.expected_revision) throw Error("Current fixture task revision conflict");
      if (request.operation === "deleteTaskSession") {
        if (task.status === "running") throw Error("Current fixture task is active");
        writeFixtureProjectState({ ...state, tasks: state.tasks.filter((_, i) => i !== index) });
        return { removed: true, task_session_id: input.task_session_id };
      }
      const updated = { ...task, title: input.display_title, revision: input.expected_revision + 1 };
      writeFixtureProjectState({ ...state, tasks: state.tasks.map((item, i) => i === index ? updated : item) });
      const { run_count, latest_run, ...summary } = fixtureTaskSessionSummary(updated);
      return { ...summary, agent_attempt_ids: [], conversation: [], runs: latest_run ? [latest_run] : [] };
    }
    case "startTask": {
      recordWorkspaceFixtureCall("startTask", { workspace: request.workspace });
      const workspace = request.workspace ?? { output_policy: "global" };
      const title = workspace.display_title ?? request.taskId;
      const running = title.includes("Running");
      const resourceUsage = fixtureUsageForTitle(title);
      const task = Object.freeze({
        completed_at: running ? null : "2026-08-15T00:02:00.000Z",
        created_at: "2026-08-15T00:00:00.000Z",
        diagnostic_code: null,
        duration_seconds: running ? null : 2,
        export_available: false,
        frame_count: 0,
        has_final_video: false,
        persistence_warning: false,
        pipeline_id: "fixture-project-workspace",
        project_id: workspace.project_id,
        resource_usage: resourceUsage,
        resumable: false,
        schema_version: 1,
        simulated_elapsed_ms: running ? 3_000 : 65_432,
        status: running ? "running" : "completed",
        task_id: request.taskId,
        title,
        updated_at: running ? "2026-08-15T00:00:03.000Z" : "2026-08-15T00:02:00.000Z",
        usage_phase: running ? "running" : "completed",
      });
      writeFixtureProjectState({
        ...state,
        tasks: [...(state.tasks ?? []).filter((item) => item.task_id !== task.task_id), task],
      });
      return Object.freeze({ task_id: request.taskId });
    }
    case "resourceUsage": {
      const task = (state.tasks ?? []).find((item) => item.task_id === request.taskId);
      recordWorkspaceFixtureCall("resourceUsage", { task_id: request.taskId });
      if (request.taskId === historyTaskId) return completeFixtureUsage();
      if (task === undefined || task.resource_usage === undefined) {
        throw new Error("Fixture usage unavailable");
      }
      return task.resource_usage;
    }
    default:
      throw new Error("Unknown project workspace fixture operation");
  }
});

function historyPage(query = {}) {
  const workspace = readFixtureProjectState();
  const fixtureTasks = (workspace.tasks ?? []).map(fixtureHistorySummary);
  const candidates = historyAvailable ? [historySummary, ...fixtureTasks] : fixtureTasks;
  const allItems = candidates.filter((item) => {
    const unresolvedProject = item.project_id !== undefined && workspace.project === undefined;
    const groupMatches = query.group === undefined || query.group.kind === "other"
      ? item.project_id === undefined || unresolvedProject
      : item.project_id === query.group.project_id;
    return groupMatches &&
      (query.pipeline_id === undefined || query.pipeline_id === item.pipeline_id) &&
      (query.status === undefined || query.status === item.status) &&
      (query.search === undefined || item.title.toLowerCase().includes(
        String(query.search).toLowerCase(),
      ));
  });
  const page = Number.isSafeInteger(query.page) ? query.page : 1;
  const pageSize = Number.isSafeInteger(query.page_size) ? query.page_size : 20;
  const offset = (page - 1) * pageSize;
  return Object.freeze({
    items: Object.freeze(allItems.slice(offset, offset + pageSize)),
    page,
    page_size: pageSize,
    schema_version: 1,
    stats: Object.freeze({
      cancelled: 0,
      completed: allItems.filter((item) => item.status === "completed").length,
      failed: 0,
      interrupted: 0,
      pending: 0,
      running: allItems.filter((item) => item.status === "running").length,
      schema_version: 1,
      total: allItems.length,
    }),
    total: allItems.length,
    total_pages: allItems.length === 0 ? 0 : Math.ceil(allItems.length / pageSize),
  });
}

ipcMain.handle(historyFixtureChannel, (_event, request) => {
  switch (request?.operation) {
    case "deleteTask":
      {
        const state = readFixtureProjectState();
        if ((state.tasks ?? []).some((task) => task.task_id === request.taskId)) {
          writeFixtureProjectState({
            ...state,
            tasks: state.tasks.filter((task) => task.task_id !== request.taskId),
          });
        } else {
      historyAvailable = false;
        }
      return Object.freeze({
        schema_version: 1,
        status: "deleted",
        task_id: request.taskId,
      });
      }
    case "exportTask":
      return Object.freeze({
        display_name: "layout-history.zip",
        schema_version: 1,
        status: "exported",
      });
    case "get":
      if (request.taskId !== historyTaskId) {
        const task = (readFixtureProjectState().tasks ?? []).find(
          (candidate) => candidate.task_id === request.taskId,
        );
        if (task !== undefined) {
          return Object.freeze({
            ...historyDetail,
            summary: fixtureHistorySummary(task),
          });
        }
      }
      if (!historyAvailable || request.taskId !== historyTaskId) {
        throw new Error("History fixture task is unavailable");
      }
      return historyDetail;
    case "list":
      return historyPage(request.query);
    case "saveVideo":
      return Object.freeze({
        display_name: "layout-history.mp4",
        schema_version: 1,
        status: "saved",
      });
    default:
      throw new Error("Unknown history fixture operation");
  }
});

ipcMain.handle(providerFixtureChannel, (_event, request) => {
  switch (request?.operation) {
    case "agentCurrent":
      return {
        availability: {
          available: true,
          capability_defaults: { text: fixtureCapabilitySelection },
          capability_catalog: [{
            ...fixtureCapabilitySelection,
            alias: "Production",
            capabilities: ["image", "speech", "text", "transcription", "video", "vision"],
            model_display_name: "fixture",
            provider_display_name: "Deterministic",
          }],
          planning_default: fixtureCapabilitySelection,
        },
        session: null,
      };
    case "capabilityCatalog":
      return fixtureCapabilityCatalog;
    case "catalog":
      return [];
    case "templates":
      return providerTemplates;
    case "list":
      return providerProfiles;
    case "settings":
      return Object.freeze({
        global_model_settings: providerGlobalModelSettings,
        profiles: providerProfiles,
      });
    case "probeModelCapabilities":
      return {
        schema_version: 1,
        profile_id: request.request.profile_id,
        model_id: request.request.model_id,
        snapshot_id: `provider_snapshot_${"a".repeat(64)}`,
        observation: {
          schema_version: 1,
          feature: "json_object",
          source: "probe",
          state: "unknown",
          execution_fingerprint: "a".repeat(64),
          observed_at: "2026-10-23T00:00:00.000Z",
          reason: "timeout",
        },
      };
    case "workflowCatalog":
      return [];
    case "voices":
    case "refreshVoices": {
      const profile = providerProfiles.find(({ profile_id }) =>
        profile_id === request.profileId
      );
      if (
        profile?.provider_id !== "chatterbox-local" ||
        !profile.enabled ||
        profile.models.length !== 1 ||
        profile.models[0].model_id !== request.modelId
      ) {
        throw new Error("Provider voice catalog unavailable");
      }
      return Object.freeze({
        catalog: null,
        custom_voice_id_allowed: true,
      });
    }
    case "setCredential":
      {
        const index = providerProfiles.findIndex(({ profile_id }) =>
          profile_id === request.profileId
        );
        if (index < 0) throw new Error("Invalid provider credential request");
        const profile = providerProfiles[index];
        const bearerValid =
          profile.credential_kind === "bearer" &&
          request.credential?.kind === "bearer" &&
          typeof request.credential.secret === "string" &&
          request.credential.secret.length > 0;
        const klingValid =
          profile.credential_kind === "kling-access-secret" &&
          request.credential?.kind === "kling-access-secret" &&
          typeof request.credential.access_key === "string" &&
          request.credential.access_key.length > 0 &&
          typeof request.credential.secret_key === "string" &&
          request.credential.secret_key.length > 0;
        if (!bearerValid && !klingValid) {
          throw new Error("Invalid provider credential request");
        }
        providerProfiles = providerProfiles.map((profile, profileIndex) =>
          profileIndex === index
            ? { ...profile, credential_configured: true }
            : profile
        );
        persistProviderProfiles();
      }
      credentialWrites += 1;
      return { credential_configured: true };
    case "test":
      {
        const profile = providerProfiles.find(({ profile_id }) =>
          profile_id === request.profileId
        );
        if (
          profile === undefined ||
          (profile.endpoint.kind === "https" && !profile.credential_configured)
        ) {
          throw new Error("Provider connection unavailable");
        }
        providerTests += 1;
        if (profile.adapter.id === "comfyui" || profile.adapter.id === "runninghub") {
          const attempts = (workflowProviderTestAttempts.get(profile.profile_id) ?? 0) + 1;
          workflowProviderTestAttempts.set(profile.profile_id, attempts);
          if (attempts === 2) {
            throw new Error(
              "Authorization: Bearer provider-fixture-secret " +
                "https://private.example/remote-workflow-123 raw response body",
            );
          }
        }
        return {
          mode: profile.connection_mode,
          model_id: profile.models[0].model_id,
          provider_id: profile.provider_id,
        };
      }
    case "refresh": {
      const profile = providerProfiles.find(({ profile_id }) =>
        profile_id === request.profileId
      );
      if (
        profile?.provider_id !== "runninghub" ||
        !profile.credential_configured
      ) {
        throw new Error("Provider workflow refresh unavailable");
      }
      workflowRefreshes += 1;
      return {
        profile_id: profile.profile_id,
        workflow_availability: {
          mapping_required: 0,
          ready: 21,
          total: 21,
          unsupported_output: 0,
        },
      };
    }
    case "create": {
      const template = providerTemplates.find(({ template_id }) =>
        template_id === request.command?.template_id
      );
      if (template === undefined || typeof request.command?.alias !== "string") {
        throw new Error("Invalid provider create request");
      }
      const normalizedAlias = request.command.alias.trim().replace(/\s+/gu, " ");
      if (
        normalizedAlias.length === 0 ||
        providerProfiles.some((profile) =>
          profile.provider_id === template.provider_id &&
          profile.alias.normalize("NFKC").toLowerCase() ===
            normalizedAlias.normalize("NFKC").toLowerCase()
        )
      ) {
        throw new Error("Invalid provider create request");
      }
      const profileId = `provider_profile_01j00000000000000000000${String(
        providerProfiles.length,
      ).padStart(3, "0")}`;
      const defaultEndpoint = template.profile_defaults.endpoint;
      const endpoint = request.command.endpoint?.origin === undefined ||
          defaultEndpoint.kind === "edge-speech"
        ? defaultEndpoint
        : {
            ...defaultEndpoint,
            origin: request.command.endpoint.origin,
            ...(request.command.endpoint.progress === undefined
              ? {}
              : { progress: request.command.endpoint.progress }),
          };
      const defaultModels = template.profile_defaults.models;
      const editableModels = template.editable_fields.some(({ kind, name }) =>
        kind === "model-id" && name === "model_id"
      );
      const modelIds = request.command.model_ids ?? (editableModels ? [] : undefined);
      const created = {
        ...template.profile_defaults,
        alias: normalizedAlias,
        connection_mode: template.provider_id === "openai-image" ||
            template.provider_id === "runninghub" ||
            template.provider_id === "comfyui.local" ||
            template.provider_id === "edge-speech"
          ? "remote-safe"
          : "local-validation",
        credential_configured: false,
        display_name: template.display_name,
        editable_config: { ...request.command.config },
        editable_limits: { ...request.command.limits },
        enabled: false,
        endpoint,
        limits: {
          ...template.profile_defaults.limits,
          ...request.command.limits,
        },
        models: modelIds === undefined
          ? defaultModels
          : modelIds.map((model_id) => ({ ...defaultModels[0], model_id })),
        profile_id: profileId,
        provider_id: template.provider_id,
        template_id: template.template_id,
        template_version: template.template_version,
      };
      providerProfiles = [...providerProfiles, created];
      providerCreates += 1;
      persistProviderProfiles();
      return { alias: created.alias, enabled: false, profile_id: profileId };
    }
    case "update": {
      if (request.command === null || typeof request.command !== "object") {
        throw new Error("Invalid provider profile request");
      }
      const index = providerProfiles.findIndex(({ profile_id }) =>
        profile_id === request.command.profile_id
      );
      if (index < 0) {
        throw new Error("Invalid provider profile request");
      }
      const current = providerProfiles[index];
      const template = providerTemplates.find(({ template_id }) => template_id === current.template_id);
      const updated = {
        ...current,
        alias: request.command.alias ?? current.alias,
        enabled: request.command.enabled ?? current.enabled,
        endpoint: request.command.endpoint === undefined
          ? current.endpoint
          : { ...current.endpoint, ...request.command.endpoint },
        editable_config: {
          ...current.editable_config,
          ...request.command.config,
        },
        editable_limits: {
          ...current.editable_limits,
          ...request.command.limits,
        },
        limits: {
          ...current.limits,
          ...request.command.limits,
        },
        models: request.command.model_ids?.map((model_id) =>
          current.models.find((model) => model.model_id === model_id) ??
          { ...template.profile_defaults.models[0], model_id }
        ) ?? current.models,
      };
      providerUpdates += 1;
      providerProfiles = providerProfiles.map((profile, profileIndex) =>
        profileIndex === index ? updated : profile
      );
      persistProviderProfiles();
      return updated;
    }
    case "setDefault": {
      const profile = providerProfiles.find(({ profile_id }) =>
        profile_id === request.command?.profile_id
      );
      if (profile === undefined) throw new Error("Invalid provider default request");
      providerDefaultSets += 1;
      return { ...request.command, provider_id: profile.provider_id };
    }
    case "setGlobalModelSettings":
      providerGlobalModelSettings = Object.freeze({
        agent_defaults: Object.freeze({ ...request.command.agent_defaults }),
        defaults: Object.freeze({ ...request.command.defaults }),
      });
      return providerGlobalModelSettings;
    case "remove": {
      const index = providerProfiles.findIndex(({ profile_id }) =>
        profile_id === request.command?.profile_id
      );
      if (index < 0) throw new Error("Invalid provider remove request");
      const [removed] = providerProfiles.splice(index, 1);
      providerRemoves += 1;
      persistProviderProfiles();
      return { profile_id: removed.profile_id };
    }
    default:
      throw new Error("Unknown provider fixture operation");
  }
});

ipcMain.handle(updateCheckChannel, () => updateRuntime?.check() ?? updateIdle);
ipcMain.handle(updateDismissReminderChannel, () => updateRuntime?.dismissReminder() ?? updateIdle);
ipcMain.handle(updateDownloadChannel, () => updateRuntime?.download() ?? updateIdle);
ipcMain.handle(updateGetChannel, () => updateRuntime?.get() ?? updateIdle);
ipcMain.handle(updateInstallChannel, () =>
  updateRuntime?.restartAndInstall() ?? updateIdle
);

async function createUpdateFixtureRuntime() {
  const certificatePath = process.env.ONEPIX_RELEASE_HARDENING_UPDATE_FIXTURE_CERTIFICATE;
  const downloadDirectory = process.env.ONEPIX_RELEASE_HARDENING_UPDATE_FIXTURE_DOWNLOAD_ROOT;
  const fixtureOrigin = process.env.ONEPIX_RELEASE_HARDENING_UPDATE_FIXTURE_ORIGIN;
  const runtimePath = process.env.ONEPIX_RELEASE_HARDENING_UPDATE_FIXTURE_RUNTIME;
  const values = [certificatePath, downloadDirectory, fixtureOrigin, runtimePath];
  if (values.every((value) => value === undefined)) return undefined;
  if (values.some((value) => typeof value !== "string" || value.length === 0)) {
    throw new Error("Update fixture runtime configuration is incomplete");
  }
  const runtimeModule = require(runtimePath);
  if (typeof runtimeModule.createUpdateFixtureElectronRuntime !== "function") {
    throw new Error("Update fixture runtime module is invalid");
  }
  return runtimeModule.createUpdateFixtureElectronRuntime({
    certificatePath,
    downloadDirectory,
    origin: fixtureOrigin,
  });
}

app.whenReady().then(async () => {
  updateRuntime = await createUpdateFixtureRuntime();
  if (updateRuntime !== undefined) {
    updateRuntimeUnsubscribe = updateRuntime.subscribe((status) => {
      if (layoutWindow !== undefined && !layoutWindow.isDestroyed()) {
        layoutWindow.webContents.send(updateStatusChannel, status);
      }
    });
    Object.defineProperty(app, updateDiagnosticsKey, {
      configurable: true,
      value: Object.freeze({
        dispose: () => updateRuntime.dispose(),
        setActive: (active) => updateRuntime.setActive(active),
        snapshot: () => updateRuntime.snapshot(),
      }),
    });
  }
  layoutWindow = new BrowserWindow({
    frame: false,
    height,
    show: false,
    useContentSize: true,
    webPreferences,
    width,
  });

  await layoutWindow.loadURL(`${origin}/test/fixtures/renderer-layout.html`);
}).catch((error) => {
  console.error("Renderer layout fixture failed to start", error);
  app.exit(1);
});

app.on("window-all-closed", () => app.quit());
app.on("will-quit", () => {
  ipcMain.removeHandler(historyFixtureChannel);
  ipcMain.removeHandler(workspaceFixtureChannel);
  ipcMain.removeHandler(providerFixtureChannel);
  ipcMain.removeHandler(updateCheckChannel);
  ipcMain.removeHandler(updateDismissReminderChannel);
  ipcMain.removeHandler(updateDownloadChannel);
  ipcMain.removeHandler(updateGetChannel);
  ipcMain.removeHandler(updateInstallChannel);
  updateRuntimeUnsubscribe?.();
  void updateRuntime?.dispose();
  Reflect.deleteProperty(app, providerDiagnosticsKey);
  Reflect.deleteProperty(app, workspaceDiagnosticsKey);
  Reflect.deleteProperty(app, updateDiagnosticsKey);
});
