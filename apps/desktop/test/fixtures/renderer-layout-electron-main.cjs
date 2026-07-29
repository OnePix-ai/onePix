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
let providerProfile = {
  adapter: { id: "openai-compatible", version: "1.0.0" },
  credential_configured: false,
  display_name: "OpenAI-compatible Text",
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
    model_id: longProviderModelId,
    output_modalities: ["text", "json"],
    parameter_schema: {},
    provider_id: "openai-compatible",
    verified: false,
    version: "2025-04-14",
  }],
  origin: "https://api.openai.com",
  profile_id: "provider_profile_01j00000000000000000000000",
  provider_id: "openai-compatible",
  proxy: null,
};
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
      profile: providerProfile,
      providerTests,
      providerUpserts,
    }),
  }),
});

ipcMain.handle(providerFixtureChannel, (_event, request) => {
  switch (request?.operation) {
    case "catalog":
      return [];
    case "list":
      return [providerProfile];
    case "setCredential":
      if (
        request.profileId !== providerProfile.profile_id ||
        typeof request.secret !== "string" ||
        request.secret.length === 0
      ) {
        throw new Error("Invalid provider credential request");
      }
      credentialWrites += 1;
      providerProfile = { ...providerProfile, credential_configured: true };
      return { credential_configured: true };
    case "test":
      if (
        request.profileId !== providerProfile.profile_id ||
        !providerProfile.enabled ||
        !providerProfile.credential_configured
      ) {
        throw new Error("Provider connection unavailable");
      }
      providerTests += 1;
      return {
        model_id: providerProfile.models[0].model_id,
        provider_id: providerProfile.provider_id,
      };
    case "upsert":
      if (
        request.profile === null ||
        typeof request.profile !== "object" ||
        request.profile.profile_id !== providerProfile.profile_id
      ) {
        throw new Error("Invalid provider profile request");
      }
      providerUpserts += 1;
      providerProfile = {
        ...request.profile,
        credential_configured: providerProfile.credential_configured,
      };
      return providerProfile;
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
