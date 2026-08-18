import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

import { runProviderCoreBoundedProcess } from "../provider-core/bounded-process.mjs";
import {
  canonicalJson,
  writeCanonicalJsonAtomic,
} from "../../release/canonical-json.mjs";
import {
  assertIsolatedLifecycleRoots,
  evaluateBootstrapPolicy,
  lifecycleBootstrapVersion,
  lifecyclePhaseOrder,
  parseLifecycleReport,
  parseRetentionFixture,
} from "./lifecycle-policy.mjs";
import {
  assertProtectedUserDataUnchanged,
  snapshotProtectedUserData,
} from "./protected-user-data.mjs";

const repositoryRoot = resolve(import.meta.dirname, "../../..");
const releaseCredentialNames = Object.freeze([
  "APPLE_API_ISSUER",
  "APPLE_API_KEY",
  "APPLE_API_KEY_ID",
  "APPLE_TEAM_ID",
  "CSC_KEY_PASSWORD",
  "CSC_LINK",
  "MAC_CODE_SIGN_IDENTITY",
  "RELEASE_CANDIDATE_MANIFEST",
  "RELEASE_PROTECTED",
  "WINDOWS_CERTIFICATE_SHA1",
  "WINDOWS_CERTIFICATE_SUBJECT",
]);

function clone(value) {
  return structuredClone(value);
}

function exact(value, expected) {
  return canonicalJson(value) === canonicalJson(expected);
}

function targetFor(platform, architecture) {
  if (platform === "win32" && architecture === "x64") return "win32-x64";
  if (platform === "darwin" && architecture === "x64") return "darwin-x64";
  if (platform === "darwin" && architecture === "arm64") return "darwin-arm64";
  throw new TypeError("Lifecycle current host target is unsupported");
}

async function pathMissing(path) {
  try {
    await stat(path);
    return false;
  } catch (error) {
    if (error?.code === "ENOENT") return true;
    throw error;
  }
}

async function persistSimulator(path, state) {
  await writeCanonicalJsonAtomic(path, state, {
    prefix: ".onepix-release-hardening-retention-",
  });
}

export async function createRetentionPublicApiSimulator(input) {
  const fixture = parseRetentionFixture(input.retentionFixture);
  if (
    typeof input.onePixRoot !== "string" ||
    !isAbsolute(input.onePixRoot) ||
    input.onePixRoot.includes("\0")
  ) {
    throw new TypeError("Retention simulator onePix root is invalid");
  }
  await Promise.all([
    mkdir(join(input.onePixRoot, "config"), { recursive: true, mode: 0o700 }),
    mkdir(join(input.onePixRoot, "data"), { recursive: true, mode: 0o700 }),
    mkdir(join(input.onePixRoot, "cache"), { recursive: true, mode: 0o700 }),
  ]);
  const onePixRoot = await realpath(input.onePixRoot);
  const statePath = join(onePixRoot, "data", "retention-state.json");
  const state = {
    credential_references: [],
    history: [],
    providers: [],
    resources: [],
    schema_version: 1,
    settings: {},
    tasks: [],
    templates: [fixture.template],
  };
  const save = () => persistSimulator(statePath, state);
  await save();

  return Object.freeze({
    history: Object.freeze({
      async get(taskId) {
        const record = state.history.find((entry) => entry.task_id === taskId);
        if (record === undefined) throw new TypeError("Retention history is unavailable");
        return clone(record);
      },
      async list() {
        return clone(state.history);
      },
    }),
    providers: Object.freeze({
      async list() {
        return clone(state.providers);
      },
      async setCredential(profileId, credential) {
        if (
          profileId !== fixture.provider.profile_id ||
          typeof credential !== "string" ||
          credential.length < 16 ||
          credential.length > 256
        ) {
          throw new TypeError("Retention credential request is invalid");
        }
        const provider = state.providers.find((entry) =>
          entry.profile_id === profileId
        );
        if (provider === undefined) {
          throw new TypeError("Retention provider is unavailable");
        }
        provider.credential_configured = true;
        state.credential_references = [{
          id: fixture.credential_reference_id,
          profile_id: profileId,
        }];
        await save();
        return { credential_configured: true };
      },
      async upsert(profile) {
        if (!exact(profile, fixture.provider)) {
          throw new TypeError("Retention provider metadata is invalid");
        }
        const current = state.providers.find((entry) =>
          entry.profile_id === fixture.provider.profile_id
        );
        const record = {
          ...fixture.provider,
          credential_configured: current?.credential_configured === true,
        };
        state.providers = [record];
        await save();
        return clone(record);
      },
    }),
    resource: Object.freeze({
      async select(taskId) {
        if (taskId !== fixture.task.task_id) {
          throw new TypeError("Retention resource task is invalid");
        }
        state.resources = [fixture.resource];
        await save();
        return {
          display_name: fixture.resource.display_name,
          resource: {
            digest: fixture.resource.digest,
            id: fixture.resource.id,
            schema_version: 1,
            task_id: taskId,
          },
        };
      },
    }),
    settings: Object.freeze({
      async get() {
        return clone(state.settings);
      },
      async update(settings) {
        if (!exact(settings, fixture.settings)) {
          throw new TypeError("Retention settings are invalid");
        }
        state.settings = clone(fixture.settings);
        await save();
        return clone(state.settings);
      },
    }),
    task: Object.freeze({
      async prepare() {
        state.tasks = [{ ...fixture.task, status: "prepared" }];
        await save();
        return { task_id: fixture.task.task_id };
      },
      async start(taskId) {
        if (taskId !== fixture.task.task_id) {
          throw new TypeError("Retention task identity is invalid");
        }
        state.tasks = [{ ...fixture.task, status: "completed" }];
        state.history = [fixture.history];
        await save();
        return { task_id: taskId };
      },
    }),
    templates: Object.freeze({
      async list() {
        return clone(state.templates);
      },
    }),
  });
}

async function exerciseRetention(api, fixture) {
  await api.settings.update(fixture.settings);
  await api.providers.upsert(fixture.provider);
  const credentialResult = await api.providers.setCredential(
    fixture.provider.profile_id,
    "onepix-release-hardening-synthetic-retention-credential",
  );
  const prepared = await api.task.prepare();
  await api.task.start(prepared.task_id, fixture.task);
  const selected = await api.resource.select(fixture.task.task_id, "image");
  const [settings, providers, history, detail, templates] = await Promise.all([
    api.settings.get(),
    api.providers.list(),
    api.history.list({}),
    api.history.get(fixture.task.task_id),
    api.templates.list(),
  ]);
  const provider = providers.find(({ profile_id }) =>
    profile_id === fixture.provider.profile_id
  );
  return Object.freeze({
    credential_reference:
      credentialResult.credential_configured === true &&
      provider?.credential_configured === true,
    history:
      history.some(({ task_id }) => task_id === fixture.history.task_id) &&
      exact(detail, fixture.history),
    imported_resource:
      selected.resource.id === fixture.resource.id &&
      selected.resource.digest === fixture.resource.digest,
    provider_metadata:
      provider !== undefined &&
      provider.adapter_id === fixture.provider.adapter_id &&
      provider.provider_id === fixture.provider.provider_id,
    settings: exact(settings, fixture.settings),
    task: prepared.task_id === fixture.task.task_id,
    template: templates.some((template) => exact(template, fixture.template)),
  });
}

async function findApplications(root, platform) {
  const found = [];
  async function visit(path) {
    const entries = await readdir(path, { withFileTypes: true });
    if (platform === "win32" && entries.some((entry) =>
      entry.isFile() && entry.name.toLowerCase() === "onepix.exe"
    )) {
      found.push(path);
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      if (!entry.isDirectory()) continue;
      const child = join(path, entry.name);
      if (platform === "darwin" && entry.name === "onePix.app") {
        found.push(child);
      } else {
        await visit(child);
      }
    }
  }
  await visit(root);
  return found;
}

async function copyCurrentApplication(source, target, platform) {
  if (platform === "darwin") {
    const result = await runProviderCoreBoundedProcess("/usr/bin/ditto", [source, target], {
      maxStderrBytes: 1024 * 1024,
      maxStdoutBytes: 1024 * 1024,
      maxTotalBytes: 2 * 1024 * 1024,
      platform,
      timeoutMs: 60_000,
    });
    if (result.code !== 0 || result.signal !== null) {
      throw new Error(
        `Lifecycle macOS install copy failed: ${result.stderr.toString("utf8").trim()}`,
      );
    }
    return;
  }
  await cp(source, target, {
    errorOnExist: true,
    force: false,
    preserveTimestamps: true,
    recursive: true,
    verbatimSymlinks: true,
  });
}

async function installCurrentApplication(
  packageRoot,
  installRoot,
  platform,
  copyApplication,
) {
  const applications = await findApplications(packageRoot, platform);
  if (applications.length !== 1) {
    throw new TypeError(
      `Lifecycle requires exactly one current packaged application, found ${applications.length}`,
    );
  }
  const target = platform === "darwin"
    ? join(installRoot, "onePix.app")
    : join(installRoot, "onePix");
  await copyApplication(applications[0], target, platform);
  return target;
}

function localEnvironment(environment) {
  const result = { ...environment };
  for (const name of releaseCredentialNames) delete result[name];
  return result;
}

async function smokeCurrentInstall(installRoot, platform) {
  const result = await runProviderCoreBoundedProcess(
    process.execPath,
    [join(repositoryRoot, "scripts", "verify-package.mjs"), "--smoke", installRoot],
    {
      cwd: repositoryRoot,
      env: localEnvironment(process.env),
      maxStderrBytes: 4 * 1024 * 1024,
      maxStdoutBytes: 4 * 1024 * 1024,
      maxTotalBytes: 8 * 1024 * 1024,
      platform,
      timeoutMs: 60_000,
    },
  );
  if (result.code !== 0 || result.signal !== null) {
    throw new Error(
      `Lifecycle installed launch failed: ${result.stderr.toString("utf8").trim()}`,
    );
  }
}

async function verifyExplicitRollback(installRoot, version) {
  const identityPath = join(installRoot, "lifecycle-version.json");
  const backupPath = join(installRoot, ".lifecycle-version.rollback");
  await writeCanonicalJsonAtomic(identityPath, { schema_version: 1, version });
  const original = await readFile(identityPath, "utf8");
  await rename(identityPath, backupPath);
  try {
    await writeCanonicalJsonAtomic(identityPath, {
      schema_version: 1,
      version: `${version}-interrupted-reinstall`,
    });
    throw new Error("synthetic reinstall interruption");
  } catch {
    await rm(identityPath, { force: true });
    await rename(backupPath, identityPath);
  }
  if (await readFile(identityPath, "utf8") !== original) {
    throw new TypeError("Lifecycle reinstall rollback did not restore identity");
  }
}

export async function runCurrentLifecycle(options) {
  const platform = options.platform;
  const architecture = options.architecture ??
    (platform === "win32" ? "x64" : process.arch === "x64" ? "x64" : "arm64");
  const target = targetFor(platform, architecture);
  const packageRoot = await realpath(resolve(options.packageRoot));
  const fixturePath = await realpath(resolve(options.fixturePath));
  const fixture = parseRetentionFixture(JSON.parse(await readFile(fixturePath, "utf8")));
  const createSessionRoot = options.createSessionRoot ?? (() =>
    mkdtemp(join(tmpdir(), "onepix-release-hardening-lifecycle-"))
  );
  const smokeInstalled = options.smokeInstalled ?? smokeCurrentInstall;
  const copyApplication = options.copyApplication ?? copyCurrentApplication;
  const removeInstallation = options.removeInstallation ?? ((installRoot) =>
    rm(installRoot, { force: true, recursive: true })
  );
  let sessionRoot;
  let failure;
  const phases = [];
  let retention;
  try {
    sessionRoot = await realpath(resolve(await createSessionRoot()));
    const roots = assertIsolatedLifecycleRoots({
      installRoot: join(sessionRoot, "install"),
      onePixRoot: join(sessionRoot, "home", ".onepix"),
      sessionRoot,
    });
    await mkdir(roots.installRoot, { recursive: true });
    const api = await createRetentionPublicApiSimulator({
      onePixRoot: roots.onePixRoot,
      retentionFixture: fixture,
    });
    retention = await exerciseRetention(api, fixture);
    if (Object.values(retention).some((value) => value !== true)) {
      throw new TypeError("Lifecycle retention observations are incomplete");
    }
    const protectedBaseline = await snapshotProtectedUserData(roots.onePixRoot);
    const verifyProtected = async () => assertProtectedUserDataUnchanged(
      protectedBaseline,
      await snapshotProtectedUserData(roots.onePixRoot),
    );
    phases.push({
      phase: "isolated-roots",
      protected_user_data: "BASELINE",
      status: "PASS",
    });

    const bootstrapPolicy = evaluateBootstrapPolicy({
      channel: options.channel,
      priorSameChannelSignedRelease:
        options.priorSameChannelSignedRelease ?? false,
      version: lifecycleBootstrapVersion,
    });
    const bootstrapRoot = join(sessionRoot, "bootstrap");
    await mkdir(bootstrapRoot, { recursive: true });
    await writeCanonicalJsonAtomic(join(bootstrapRoot, "identity.json"), {
      ...bootstrapPolicy,
      schema_version: 1,
      version: lifecycleBootstrapVersion,
    });
    await verifyProtected();
    phases.push({
      phase: "bootstrap",
      protected_user_data: "UNCHANGED",
      status: "PASS",
    });

    const retainedBeforeInstall = await exerciseRetention(api, fixture);
    if (Object.values(retainedBeforeInstall).some((value) => value !== true)) {
      throw new TypeError("Lifecycle retention observations changed before install");
    }
    await verifyProtected();
    phases.push({
      phase: "retention",
      protected_user_data: "UNCHANGED",
      status: "PASS",
    });

    const installedIdentity = join(roots.installRoot, "lifecycle-version.json");
    await writeCanonicalJsonAtomic(installedIdentity, {
      schema_version: 1,
      version: lifecycleBootstrapVersion,
    });
    let installedApplication = await installCurrentApplication(
      packageRoot,
      roots.installRoot,
      platform,
      copyApplication,
    );
    await verifyProtected();
    phases.push({
      phase: "install",
      protected_user_data: "UNCHANGED",
      status: "PASS",
    });

    await smokeInstalled(roots.installRoot, platform, roots.onePixRoot);
    await verifyProtected();
    phases.push({
      phase: "launch",
      protected_user_data: "UNCHANGED",
      status: "PASS",
    });

    await rm(installedApplication, { force: true, recursive: true });
    installedApplication = await installCurrentApplication(
      packageRoot,
      roots.installRoot,
      platform,
      copyApplication,
    );
    await writeCanonicalJsonAtomic(installedIdentity, {
      schema_version: 1,
      version: options.version,
    });
    await rm(bootstrapRoot, { force: true, recursive: true });
    if (!await pathMissing(bootstrapRoot)) {
      throw new TypeError("Lifecycle bootstrap was not destroyed after upgrade");
    }
    await verifyProtected();
    phases.push({
      phase: "upgrade",
      protected_user_data: "UNCHANGED",
      status: "PASS",
    });

    await verifyExplicitRollback(roots.installRoot, options.version);
    await verifyProtected();
    phases.push({
      phase: "rollback",
      protected_user_data: "UNCHANGED",
      status: "PASS",
    });

    await rm(installedApplication, { force: true, recursive: true });
    installedApplication = await installCurrentApplication(
      packageRoot,
      roots.installRoot,
      platform,
      copyApplication,
    );
    await verifyProtected();
    phases.push({
      phase: "reinstall",
      protected_user_data: "UNCHANGED",
      status: "PASS",
    });

    await removeInstallation(roots.installRoot);
    await verifyProtected();
    if (!await pathMissing(roots.installRoot) || !await pathMissing(installedApplication)) {
      throw new TypeError("Lifecycle uninstall retained installation content");
    }
    await stat(join(roots.onePixRoot, "data", "retention-state.json"));
    const retained = await exerciseRetention(api, fixture);
    if (Object.values(retained).some((value) => value !== true)) {
      throw new TypeError("Lifecycle uninstall did not retain application data");
    }
    await verifyProtected();
    phases.push({
      phase: "uninstall-retains-data",
      protected_user_data: "UNCHANGED",
      status: "PASS",
    });
  } catch (error) {
    failure = error;
  }

  let cleanupFailure;
  if (sessionRoot !== undefined) {
    try {
      await rm(sessionRoot, { force: true, recursive: true });
      if (!await pathMissing(sessionRoot)) {
        throw new TypeError("Lifecycle session cleanup is incomplete");
      }
    } catch (error) {
      cleanupFailure = error;
    }
  }
  if (failure !== undefined && cleanupFailure !== undefined) {
    throw new AggregateError(
      [failure, cleanupFailure],
      "Lifecycle operation and cleanup failed",
    );
  }
  if (cleanupFailure !== undefined) throw cleanupFailure;
  if (failure !== undefined) throw failure;
  phases.push({
    phase: "cleanup",
    protected_user_data: "DESTROYED_TEST_FIXTURE",
    status: "PASS",
  });

  if (
    canonicalJson(phases.map(({ phase }) => phase)) !==
      canonicalJson(lifecyclePhaseOrder)
  ) {
    throw new TypeError("Lifecycle phase order is incomplete");
  }
  return parseLifecycleReport({
    candidate_sha: options.candidateSha,
    channel: options.channel,
    local_status: "PASS",
    mode: options.mode ?? "current_unsigned_simulation",
    phases,
    retention,
    schema_version: 1,
    target,
    trusted_status: "TRUSTED_DEFERRED",
    version: options.version,
  });
}

async function currentCandidateSha() {
  const result = await runProviderCoreBoundedProcess("git", [
    "rev-parse",
    "--verify",
    "HEAD^{commit}",
  ], {
    cwd: repositoryRoot,
    maxStderrBytes: 64 * 1024,
    maxStdoutBytes: 64 * 1024,
    maxTotalBytes: 128 * 1024,
    timeoutMs: 10_000,
  });
  if (result.code !== 0 || result.signal !== null) {
    throw new Error("Lifecycle cannot resolve the current candidate");
  }
  return result.stdout.toString("utf8").trim();
}

export function resolveLifecyclePackageRoot(environment = process.env) {
  const releaseRoot = join(repositoryRoot, "release");
  const configured = environment.ONEPIX_RELEASE_HARDENING_PACKAGE_ROOT;
  if (configured === undefined) return releaseRoot;
  if (
    typeof configured !== "string" ||
    configured.length === 0 ||
    configured.includes("\0")
  ) {
    throw new TypeError("Lifecycle protected package root is invalid");
  }
  const packageRoot = resolve(repositoryRoot, configured);
  const protectedRoot = join(releaseRoot, "protected");
  const child = relative(protectedRoot, packageRoot);
  if (
    child === ".." ||
    child.startsWith(`..${sep}`) ||
    isAbsolute(child)
  ) {
    throw new TypeError("Lifecycle protected package root escapes the release tree");
  }
  return packageRoot;
}

export function resolveLifecycleEvidenceMode(environment = process.env) {
  const protectedRoot = environment.ONEPIX_RELEASE_HARDENING_PACKAGE_ROOT !== undefined;
  const protectedMode = environment.RELEASE_PROTECTED === "1";
  if (protectedRoot !== protectedMode) {
    throw new TypeError("Lifecycle protected package root and mode must be enabled together");
  }
  return protectedMode
    ? "protected_candidate_simulation"
    : "current_unsigned_simulation";
}

export async function runLifecycleCli() {
  if (process.platform !== "darwin" && process.platform !== "win32") {
    throw new TypeError("Lifecycle current-host simulation requires macOS or Windows");
  }
  const [rootManifest, desktopManifest, candidateSha] = await Promise.all([
    readFile(join(repositoryRoot, "package.json"), "utf8").then(JSON.parse),
    readFile(join(repositoryRoot, "apps", "desktop", "package.json"), "utf8")
      .then(JSON.parse),
    currentCandidateSha(),
  ]);
  if (rootManifest.version !== desktopManifest.version) {
    throw new TypeError("Lifecycle package versions are inconsistent");
  }
  const report = await runCurrentLifecycle({
    candidateSha,
    channel: desktopManifest.version.includes("-rc.") ? "rc" : "stable",
    fixturePath: join(repositoryRoot, "tests", "fixtures", "release-hardening", "retention-v1.json"),
    mode: resolveLifecycleEvidenceMode(),
    packageRoot: resolveLifecyclePackageRoot(),
    platform: process.platform,
    version: desktopManifest.version,
  });
  const outputPath = join(
    repositoryRoot,
    "test-results",
    "release-hardening",
    candidateSha,
    "local",
    "lifecycle-current.json",
  );
  await mkdir(dirname(outputPath), { recursive: true });
  await writeCanonicalJsonAtomic(outputPath, report, {
    prefix: ".onepix-release-hardening-lifecycle-report-",
  });
  return report;
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  runLifecycleCli().then(() => {
    process.stdout.write(
      "RELEASE_HARDENING_LIFECYCLE_CURRENT_PASS local=PASS trusted=TRUSTED_DEFERRED\n",
    );
  }).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
