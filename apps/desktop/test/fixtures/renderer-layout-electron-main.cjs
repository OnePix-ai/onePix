const { app, BrowserWindow, ipcMain } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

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
const historyFixtureChannel = "onepix-test:history-fixture";
const updateCheckChannel = "onepix-test:update-check";
const updateDownloadChannel = "onepix-test:update-download";
const updateGetChannel = "onepix-test:update-get";
const updateInstallChannel = "onepix-test:update-install";
const updateStatusChannel = "onepix-test:update-status";
const providerDiagnosticsKey = Symbol.for("onepix.test.provider-fixture.v1");
const updateDiagnosticsKey = Symbol.for("onepix.test.update-fixture.v1");
const updateIdle = Object.freeze({
  current_version: "0.1.0",
  schema_version: 1,
  state: "idle",
});
let updateRuntime;
let updateRuntimeUnsubscribe;
const historyTaskId = "task_history_layout_long";
const historyTitle =
  "Legacy launch reel with a deliberately extended title that must wrap cleanly without moving controls or clipping the task row";
const historySummary = Object.freeze({
  completed_at: "2026-08-04T10:02:00.000Z",
  created_at: "2026-08-04T10:00:00.000Z",
  diagnostic_code: null,
  duration_seconds: 65,
  export_available: true,
  frame_count: 26,
  has_final_video: true,
  persistence_warning: true,
  pipeline_id: "legacy-history",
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
const historyFrames = Object.freeze(Array.from({ length: 26 }, (_, index) =>
  Object.freeze({
    duration_seconds: 2.5,
    index,
    media: historyFrameMedia,
    media_kind: "image",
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
    Object.freeze({ key: "source", label: "Source", value: "Legacy import" }),
  ]),
  final_media: historyFinalMedia,
  frames: historyFrames,
  schema_version: 1,
  summary: historySummary,
  terminal_diagnostic: null,
  warnings: Object.freeze([
    "One source preview was recovered from a legacy task and remains safe to inspect.",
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
})), namedOpenAiTemplate]);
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
  backgroundThrottling: false,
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
        model_id: profile.models[0].model_id,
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

function historyPage(query = {}) {
  const matches = historyAvailable &&
    (query.pipeline_id === undefined || query.pipeline_id === historySummary.pipeline_id) &&
    (query.status === undefined || query.status === historySummary.status) &&
    (query.search === undefined || historyTitle.toLowerCase().includes(
      String(query.search).toLowerCase(),
    ));
  const allItems = matches ? [historySummary] : [];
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
      completed: historyAvailable ? 1 : 0,
      failed: 0,
      interrupted: 0,
      pending: 0,
      running: 0,
      schema_version: 1,
      total: historyAvailable ? 1 : 0,
    }),
    total: allItems.length,
    total_pages: allItems.length === 0 ? 0 : Math.ceil(allItems.length / pageSize),
  });
}

ipcMain.handle(historyFixtureChannel, (_event, request) => {
  switch (request?.operation) {
    case "deleteTask":
      historyAvailable = false;
      return Object.freeze({
        schema_version: 1,
        status: "deleted",
        task_id: request.taskId,
      });
    case "exportTask":
      return Object.freeze({
        display_name: "layout-history.zip",
        schema_version: 1,
        status: "exported",
      });
    case "get":
      if (!historyAvailable || request.taskId !== historyTaskId) {
        throw new Error("History fixture task is unavailable");
      }
      return historyDetail;
    case "importLegacy":
      historyAvailable = true;
      return Object.freeze({
        counts: Object.freeze({
          already_imported: 1,
          conflict: 0,
          imported: 0,
          invalid: 0,
          total: 1,
        }),
        items: Object.freeze([
          Object.freeze({ status: "already_imported", task_id: historyTaskId }),
        ]),
        schema_version: 1,
        status: "completed",
      });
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
    case "capabilityCatalog":
      return Object.freeze({
        defaults: Object.freeze({}),
        entries: Object.freeze(providerProfiles.flatMap((profile) =>
          profile.models.flatMap((model) => model.capabilities.flatMap((capability) =>
            capability === "workflow"
              ? []
              : [Object.freeze({
                  alias: profile.alias,
                  capability,
                  enabled: profile.enabled,
                  model_display_name: model.model_id,
                  model_id: model.model_id,
                  profile_id: profile.profile_id,
                  provider_display_name: profile.display_name,
                  provider_id: profile.provider_id,
                  verified: model.verified,
                })]
          ))
        )),
      });
    case "catalog":
      return [];
    case "templates":
      return providerTemplates;
    case "list":
      return providerProfiles;
    case "workflowCatalog":
      return [];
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
        models: template.profile_defaults.models.map((model, index) => ({
          ...model,
          model_id: request.command.model_ids?.[index] ?? model.model_id,
        })),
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
        models: request.command.model_ids === undefined
          ? current.models
          : current.models.map((model, modelIndex) => ({
              ...model,
              model_id: request.command.model_ids[modelIndex] ?? model.model_id,
            })),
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
  ipcMain.removeHandler(providerFixtureChannel);
  ipcMain.removeHandler(updateCheckChannel);
  ipcMain.removeHandler(updateDownloadChannel);
  ipcMain.removeHandler(updateGetChannel);
  ipcMain.removeHandler(updateInstallChannel);
  updateRuntimeUnsubscribe?.();
  void updateRuntime?.dispose();
  Reflect.deleteProperty(app, providerDiagnosticsKey);
  Reflect.deleteProperty(app, updateDiagnosticsKey);
});
