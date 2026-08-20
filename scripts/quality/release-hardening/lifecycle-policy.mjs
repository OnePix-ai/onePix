import { basename, isAbsolute, join, normalize, relative, sep } from "node:path";

export const lifecycleBootstrapVersion = "0.0.0-release-hardening-bootstrap.1";
export const lifecyclePhaseOrder = Object.freeze([
  "isolated-roots",
  "bootstrap",
  "retention",
  "install",
  "launch",
  "upgrade",
  "rollback",
  "reinstall",
  "uninstall-retains-data",
  "cleanup",
]);

const candidatePattern = /^[a-f0-9]{40}$/u;
const digestPattern = /^[a-f0-9]{64}$/u;
const identifierPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/u;
const releaseVersionPattern =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-rc\.[1-9]\d*)?$/u;

function fail(message) {
  throw new TypeError(message);
}

function plainRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function exactKeys(value, keys) {
  return plainRecord(value) &&
    Object.keys(value).sort().join("\n") === [...keys].sort().join("\n");
}

function absolutePath(value, label) {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.includes("\0") ||
    !isAbsolute(value) ||
    normalize(value) !== value
  ) {
    fail(`Lifecycle ${label} must be an absolute normalized path`);
  }
  return value;
}

function contained(root, child) {
  const candidate = relative(root, child);
  return candidate !== "" &&
    candidate !== ".." &&
    !candidate.startsWith(`..${sep}`) &&
    !isAbsolute(candidate);
}

export function assertIsolatedLifecycleRoots(input) {
  if (!exactKeys(input, ["installRoot", "onePixRoot", "sessionRoot"])) {
    fail("Lifecycle roots are invalid");
  }
  const sessionRoot = absolutePath(input.sessionRoot, "session root");
  const installRoot = absolutePath(input.installRoot, "install root");
  const onePixRoot = absolutePath(input.onePixRoot, "onePix root");
  if (basename(onePixRoot) !== ".onepix") {
    fail("Lifecycle onePix root must end with .onepix");
  }
  if (installRoot === onePixRoot) {
    fail("Lifecycle install and onePix roots must be distinct");
  }
  if (!contained(sessionRoot, installRoot) || !contained(sessionRoot, onePixRoot)) {
    fail("Lifecycle roots must remain inside the session root");
  }
  return Object.freeze({ installRoot, onePixRoot, sessionRoot });
}

function command(executable, args) {
  if (
    typeof executable !== "string" ||
    executable.length === 0 ||
    !Array.isArray(args) ||
    args.some((value) => typeof value !== "string" || value.includes("\0"))
  ) {
    fail("Lifecycle command argv is invalid");
  }
  return Object.freeze({ args: Object.freeze([...args]), executable });
}

export function createLifecycleCommandPlan(input) {
  if (!plainRecord(input)) fail("Lifecycle command plan input is invalid");
  const roots = assertIsolatedLifecycleRoots({
    installRoot: input.installRoot,
    onePixRoot: input.onePixRoot,
    sessionRoot: input.sessionRoot,
  });
  const artifactPath = absolutePath(input.artifactPath, "artifact path");
  if (input.platform === "darwin") {
    const mountRoot = absolutePath(input.mountRoot, "mount root");
    if (!contained(roots.sessionRoot, mountRoot)) {
      fail("Lifecycle mount root must remain inside the session root");
    }
    const appSource = join(mountRoot, "onePix.app");
    const appTarget = join(roots.installRoot, "onePix.app");
    let install;
    if (input.artifactKind === "dmg") {
      install = [
        command("/usr/bin/hdiutil", [
          "attach",
          artifactPath,
          "-mountpoint",
          mountRoot,
          "-nobrowse",
          "-readonly",
        ]),
        command("/usr/bin/ditto", [appSource, appTarget]),
        command("/usr/bin/hdiutil", ["detach", mountRoot]),
      ];
    } else if (input.artifactKind === "zip") {
      install = [
        command("/usr/bin/ditto", ["-x", "-k", artifactPath, mountRoot]),
        command("/usr/bin/ditto", [appSource, appTarget]),
      ];
    } else {
      fail("Lifecycle macOS artifact kind is invalid");
    }
    return Object.freeze({
      install: Object.freeze(install),
      uninstall: Object.freeze({
        appPath: appTarget,
        retainOnePixRoot: roots.onePixRoot,
      }),
    });
  }
  if (input.platform === "win32" && input.artifactKind === "nsis") {
    return Object.freeze({
      install: Object.freeze([
        command(artifactPath, ["/S", `/D=${roots.installRoot}`]),
      ]),
      uninstall: Object.freeze({
        args: Object.freeze(["/S"]),
        executable: join(roots.installRoot, "Uninstall onePix.exe"),
        perUser: true,
        retainOnePixRoot: roots.onePixRoot,
      }),
    });
  }
  fail("Lifecycle platform or artifact kind is invalid");
}

export function evaluateBootstrapPolicy(input) {
  if (!exactKeys(input, [
    "channel",
    "priorSameChannelSignedRelease",
    "version",
  ])) {
    fail("Lifecycle bootstrap input is invalid");
  }
  if (input.channel !== "stable" && input.channel !== "rc") {
    fail("Lifecycle bootstrap channel is invalid");
  }
  if (input.version !== lifecycleBootstrapVersion) {
    fail("Lifecycle bootstrap version is invalid");
  }
  if (input.priorSameChannelSignedRelease !== false) {
    fail("Lifecycle bootstrap is forbidden after a prior same-channel signed release");
  }
  return Object.freeze({
    artifact_manifest: false,
    attestation: false,
    distributable: false,
    destroy_after_lifecycle: true,
    upload: false,
  });
}

function identifier(value, label) {
  if (typeof value !== "string" || !identifierPattern.test(value)) {
    fail(`Retention fixture ${label} is invalid`);
  }
  return value;
}

function digest(value, label) {
  if (typeof value !== "string" || !digestPattern.test(value)) {
    fail(`Retention fixture ${label} is invalid`);
  }
  return value;
}

export function parseRetentionFixture(value) {
  if (!exactKeys(value, [
    "credential_reference_id",
    "history",
    "provider",
    "resource",
    "schema_version",
    "settings",
    "task",
    "template",
  ]) || value.schema_version !== 1) {
    fail("Retention fixture root is invalid");
  }
  if (
    !exactKeys(value.settings, ["provider_url", "ui_language"]) ||
    value.settings.ui_language !== "zh-CN" ||
    typeof value.settings.provider_url !== "string"
  ) {
    fail("Retention fixture settings are invalid");
  }
  let providerUrl;
  try {
    providerUrl = new URL(value.settings.provider_url);
  } catch {
    fail("Retention fixture provider URL is invalid");
  }
  if (providerUrl.protocol !== "https:" || providerUrl.username || providerUrl.password) {
    fail("Retention fixture provider URL is invalid");
  }
  if (!exactKeys(value.provider, [
    "adapter_id",
    "display_name",
    "profile_id",
    "provider_id",
  ]) || typeof value.provider.display_name !== "string") {
    fail("Retention fixture provider is invalid");
  }
  if (!exactKeys(value.task, ["pipeline_id", "task_id"])) {
    fail("Retention fixture task is invalid");
  }
  if (!exactKeys(value.history, ["status", "task_id", "title"]) ||
      value.history.status !== "completed" ||
      value.history.task_id !== value.task.task_id ||
      typeof value.history.title !== "string") {
    fail("Retention fixture history is invalid");
  }
  if (!exactKeys(value.template, ["digest", "id", "version"]) ||
      !releaseVersionPattern.test(value.template.version)) {
    fail("Retention fixture template is invalid");
  }
  if (!exactKeys(value.resource, ["digest", "display_name", "id"]) ||
      typeof value.resource.display_name !== "string") {
    fail("Retention fixture resource is invalid");
  }
  identifier(value.credential_reference_id, "credential reference");
  for (const [label, candidate] of [
    ["adapter ID", value.provider.adapter_id],
    ["profile ID", value.provider.profile_id],
    ["provider ID", value.provider.provider_id],
    ["pipeline ID", value.task.pipeline_id],
    ["task ID", value.task.task_id],
    ["template ID", value.template.id],
    ["resource ID", value.resource.id],
  ]) {
    identifier(candidate, label);
  }
  digest(value.template.digest, "template digest");
  digest(value.resource.digest, "resource digest");
  return Object.freeze(structuredClone(value));
}

export function parseLifecycleReport(value) {
  if (!exactKeys(value, [
    "candidate_sha",
    "channel",
    "local_status",
    "mode",
    "phases",
    "retention",
    "schema_version",
    "target",
    "trusted_status",
    "version",
  ])) {
    fail("Lifecycle report root is invalid");
  }
  const targets = ["darwin-x64", "darwin-arm64", "win32-x64"];
  if (
    value.schema_version !== 1 ||
    !candidatePattern.test(value.candidate_sha) ||
    (value.channel !== "stable" && value.channel !== "rc") ||
    value.local_status !== "PASS" ||
    ![
      "current_unsigned_simulation",
      "protected_candidate_simulation",
    ].includes(value.mode) ||
    value.trusted_status !== "TRUSTED_DEFERRED" ||
    !targets.includes(value.target) ||
    !releaseVersionPattern.test(value.version)
  ) {
    fail("Lifecycle report identity is invalid");
  }
  if (
    !Array.isArray(value.phases) ||
    value.phases.length !== lifecyclePhaseOrder.length ||
    value.phases.some((entry, index) =>
      !exactKeys(entry, ["phase", "protected_user_data", "status"]) ||
      entry.phase !== lifecyclePhaseOrder[index] ||
      entry.status !== "PASS" ||
      entry.protected_user_data !== (
        entry.phase === "cleanup"
          ? "DESTROYED_TEST_FIXTURE"
          : index === 0
            ? "BASELINE"
            : "UNCHANGED"
      )
    )
  ) {
    fail("Lifecycle report phases are invalid");
  }
  const retentionKeys = [
    "credential_reference",
    "history",
    "imported_resource",
    "provider_metadata",
    "settings",
    "task",
    "template",
  ];
  if (
    !exactKeys(value.retention, retentionKeys) ||
    retentionKeys.some((key) => value.retention[key] !== true)
  ) {
    fail("Lifecycle report retention is invalid");
  }
  return Object.freeze(structuredClone(value));
}
