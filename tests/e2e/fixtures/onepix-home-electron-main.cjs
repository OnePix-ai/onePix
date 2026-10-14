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
const storageRoot = path.dirname(home);
if (
  home === userData ||
  path.dirname(userData) !== storageRoot ||
  home !== path.join(storageRoot, "home") ||
  userData !== path.join(storageRoot, "electron-user-data")
) {
  throw new TypeError("onePix fixture roots must remain independent");
}

function exactOwnedStorageRoot() {
  const repositoryRoot = path.resolve(__dirname, "..", "..", "..");
  const exactRepositoryRoot = fs.realpathSync(repositoryRoot);
  const child = path.relative(repositoryRoot, storageRoot);
  const segments = child.split(path.sep);
  if (
    child === "" ||
    child === ".." ||
    child.startsWith(`..${path.sep}`) ||
    path.isAbsolute(child) ||
    segments.length < 3 ||
    segments[0] !== "test-results" ||
    segments[1] !== "playwright"
  ) {
    throw new TypeError("onePix fixture storage root is invalid");
  }
  let current = exactRepositoryRoot;
  for (const segment of segments) {
    current = path.join(current, segment);
    const metadata = fs.lstatSync(current);
    if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
      throw new TypeError("onePix fixture storage root is invalid");
    }
  }
  return fs.realpathSync(storageRoot);
}

function createOwnedRoot(root, name) {
  fs.mkdirSync(root, { mode: 0o700, recursive: true });
  const exactStorageRoot = exactOwnedStorageRoot();
  const metadata = fs.lstatSync(root);
  if (
    !metadata.isDirectory() ||
    metadata.isSymbolicLink() ||
    fs.realpathSync(root) !== path.join(exactStorageRoot, name)
  ) {
    throw new TypeError(`onePix ${name} fixture root is invalid`);
  }
}

exactOwnedStorageRoot();
createOwnedRoot(home, "home");
createOwnedRoot(userData, "electron-user-data");

app.setPath("home", home);
app.setPath("userData", userData);

if (process.env.ONEPIX_TASK_ADMISSION_OBSERVATION === "1" && process.env.ONEPIX_E2E_TEST_MODE === "1") {
  const { ipcMain } = require("electron");
  const { createHash } = require("node:crypto");
  const originalHandle = ipcMain.handle;
  const digest = value => createHash("sha256").update(JSON.stringify(value ?? null)).digest("hex");
  let observed = 0;
  ipcMain.handle = function observedHandle(channel, listener) {
    if (!["task-session:get", "task-session:update", "task:start"].includes(channel)) {
      return Reflect.apply(originalHandle, this, [channel, listener]);
    }
    return Reflect.apply(originalHandle, this, [channel, async (...args) => {
      const response = await Reflect.apply(listener, this, args);
      if (++observed <= 2048) {
        const request = args[1], detail = response?.ok === true ? response.value : undefined;
        try {
          fs.appendFileSync(path.join(storageRoot, "task-admission-observation.jsonl"), JSON.stringify({
            channel, at: new Date().toISOString(), ok: response?.ok,
            code: response?.ok === false ? response.error?.code : undefined,
            expected_revision: request?.expected_revision, task_session_id: request?.task_session_id,
            revision: detail?.revision, phase: detail?.phase,
            draft_digest: detail?.manual_draft === undefined ? undefined : digest(detail.manual_draft),
            composition_digest: detail?.manual_draft === undefined ? undefined : digest(detail.agent_composition),
            mode: detail?.creation?.requested_mode ?? detail?.creation?.current_mode,
          }) + "\n");
        } catch {
          try { process.stderr.write("task_admission_observation_write_failed\n"); } catch {}
        }
      }
      return response;
    }]);
  };
}

if (process.env.ONEPIX_CLEANUP_EVIDENCE_ROOT) {
  const journalRoot = exactAbsoluteRoot(process.env.ONEPIX_CLEANUP_EVIDENCE_ROOT, "cleanup evidence");
  if (path.dirname(journalRoot) !== storageRoot) throw TypeError("Cleanup journal must belong to this exact fixture");
  const { utilityProcess } = require("electron");
  require("./configuration-cleanup-process-observer.cjs").install({
    journalRoot,
    role: "main",
    deadlineMs: 150_000,
    utilityProcess,
  });
}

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
