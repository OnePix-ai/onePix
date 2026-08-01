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
let providerProfiles = [{
  adapter: { id: "openai-compatible", version: "1.0.0" },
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
}, {
  adapter: { id: "runninghub", version: "1.0.0" },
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
}, {
  adapter: { id: "comfyui", version: "1.0.0" },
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
      if (typeof request.secret !== "string" || request.secret.length === 0) {
        throw new Error("Invalid provider credential request");
      }
      {
        const index = providerProfiles.findIndex(({ profile_id }) =>
          profile_id === request.profileId
        );
        if (index < 0) throw new Error("Invalid provider credential request");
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
