const { app, BrowserWindow } = require("electron");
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
const webPreferences = Object.freeze({
  backgroundThrottling: false,
  contextIsolation: true,
  nodeIntegration: false,
  preload: path.join(__dirname, "renderer-layout-electron-preload.cjs"),
  sandbox: true,
  webSecurity: true,
});
globalThis.__onePixLayoutWebPreferences = webPreferences;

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
