const { app } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const [homeRoot, userDataRoot] = process.argv.slice(-2);

function exactAbsoluteRoot(value, label) {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.includes("\0") ||
    !path.isAbsolute(value) ||
    path.normalize(value) !== value
  ) {
    throw new TypeError(`onePix ${label} fixture root is invalid`);
  }
  return value;
}

const home = exactAbsoluteRoot(homeRoot, "home");
const userData = exactAbsoluteRoot(userDataRoot, "userData");
if (home === userData || path.relative(home, userData) === ".onepix") {
  throw new TypeError("onePix fixture roots must remain independent");
}

fs.mkdirSync(home, { mode: 0o700, recursive: true });
fs.mkdirSync(userData, { mode: 0o700, recursive: true });

app.setPath("home", home);
app.setPath("userData", userData);

const desktopMain = path.join(
  __dirname,
  "..",
  "..",
  "..",
  "apps",
  "desktop",
  "out",
  "main",
  "index.js",
);
const desktopManifest = JSON.parse(fs.readFileSync(path.join(
  __dirname,
  "..",
  "..",
  "..",
  "apps",
  "desktop",
  "package.json",
), "utf8"));
if (
  desktopManifest === null ||
  typeof desktopManifest !== "object" ||
  typeof desktopManifest.version !== "string" ||
  !/^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-rc\.[1-9][0-9]*)?$/u
    .test(desktopManifest.version)
) {
  throw new TypeError("onePix fixture package version is invalid");
}
Object.defineProperty(app, "getVersion", {
  configurable: true,
  value: () => desktopManifest.version,
});

void import(pathToFileURL(desktopMain).href).catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  app.exit(1);
});
