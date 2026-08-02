const { app, BrowserWindow, ipcMain } = require("electron");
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
const providerDiagnosticsKey = Symbol.for("onepix.test.provider-fixture.v1");
const longProviderModelId = `model_${"x".repeat(120)}`;
let credentialWrites = 0;
let providerTests = 0;
let providerUpserts = 0;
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
      profiles: providerProfiles,
      providerTests,
      providerUpserts,
      workflowRefreshes,
    }),
  }),
});

ipcMain.handle(providerFixtureChannel, (_event, request) => {
  switch (request?.operation) {
    case "catalog":
      return [];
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
          !profile.enabled ||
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
    case "upsert": {
      if (request.profile === null || typeof request.profile !== "object") {
        throw new Error("Invalid provider profile request");
      }
      const index = providerProfiles.findIndex(({ profile_id }) =>
        profile_id === request.profile.profile_id
      );
      if (index < 0) {
        throw new Error("Invalid provider profile request");
      }
      const current = providerProfiles[index];
      const updated = {
        ...request.profile,
        connection_mode: current.connection_mode,
        credential_configured: current.credential_configured,
      };
      providerUpserts += 1;
      providerProfiles = providerProfiles.map((profile, profileIndex) =>
        profileIndex === index ? updated : profile
      );
      return updated;
    }
    default:
      throw new Error("Unknown provider fixture operation");
  }
});

app.whenReady().then(async () => {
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
  ipcMain.removeHandler(providerFixtureChannel);
  Reflect.deleteProperty(app, providerDiagnosticsKey);
});
