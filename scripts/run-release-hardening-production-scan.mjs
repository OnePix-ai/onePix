import { readFile, readdir } from "node:fs/promises";
import { extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { parse as parseYaml } from "yaml";

import { assertWorkspaceAllowBuilds } from "./quality/repository/workspace-builds.mjs";
import { scanDesktopWorkflowsProductionSources } from "./run-desktop-workflows-production-scan.mjs";

const expectedUpdateMethods = Object.freeze([
  "check",
  "dismissReminder",
  "download",
  "get",
  "restartAndInstall",
  "subscribe",
]);
const updaterOwner = "apps/desktop/src/main/electron-update-adapter.ts";

export async function scanReleaseHardeningProductionSources(repositoryRoot, options = {}) {
  const root = resolve(repositoryRoot);
  const readText = options.readText ?? ((path) => readFile(path, "utf8"));
  const scanBaseline = options.scanBaseline ?? scanDesktopWorkflowsProductionSources;
  const validateWorkflow = options.validateWorkflow ?? await loadWorkflowPolicy();
  await scanBaseline(root, { readText });

  const [desktopSources, packageSources] = await Promise.all([
    readSources(join(root, "apps", "desktop", "src"), readText),
    readPackageSources(join(root, "packages"), readText),
  ]);
  const sourceFiles = [...desktopSources, ...packageSources];
  const paths = {
    localConfig: join(root, "electron-builder.yml"),
    releaseConfig: join(root, "electron-builder.release.yml"),
    updateApi: join(root, "apps", "desktop", "src", "preload", "update-api.ts"),
    workflow: join(root, ".github", "workflows", "desktop-build.yml"),
    workspace: join(root, "pnpm-workspace.yaml"),
  };
  const [localConfigSource, releaseConfigSource, updateApiSource, workflowSource, workspaceSource] =
    await Promise.all([
      readText(paths.localConfig),
      readText(paths.releaseConfig),
      readText(paths.updateApi),
      readText(paths.workflow),
      readText(paths.workspace),
    ]);

  assertUpdaterImports(sourceFiles, root);
  assertUpdateFeedAuthority(desktopSources, root);
  assertNoReleaseSecretsInRendererOrPreload(desktopSources, root);
  assertNoPrivateSigningMaterial(
    [...sourceFiles, {
      path: paths.releaseConfig,
      source: releaseConfigSource,
    }, {
      path: paths.localConfig,
      source: localConfigSource,
    }, {
      path: paths.workflow,
      source: workflowSource,
    }],
    root,
  );
  assertUpdateMethods(updateApiSource);
  assertNoUpdateModal(desktopSources, root);
  assertProtectedReleaseConfig(localConfigSource, releaseConfigSource);
  assertNoMutableBinarySources([
    { path: paths.localConfig, source: localConfigSource },
    { path: paths.releaseConfig, source: releaseConfigSource },
    { path: paths.workflow, source: workflowSource },
  ], root);
  assertNoPythonRuntime(sourceFiles, root);
  assertWorkspaceAllowBuilds(workspaceSource, "ReleaseHardening");
  validateWorkflow(parseYaml(workflowSource));
  return "pass";
}

async function loadWorkflowPolicy() {
  await import("./register-typescript-relative-loader.mjs");
  const { assertReleaseHardeningWorkflowPolicy } = await import(
    "./quality/release-hardening/aggregate-audit.mjs"
  );
  return assertReleaseHardeningWorkflowPolicy;
}

function assertUpdaterImports(files, repositoryRoot) {
  const importPattern = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s*|\brequire\s*\(\s*)["']electron-updater["']/gu;
  let ownerImports = 0;
  for (const file of files) {
    const matches = file.source.match(importPattern) ?? [];
    if (matches.length === 0) continue;
    const path = relative(repositoryRoot, file.path).split("\\").join("/");
    if (path !== updaterOwner) {
      throw new Error(`ReleaseHardening updater import escaped Main release module: ${path}`);
    }
    ownerImports += matches.length;
  }
  if (ownerImports !== 1) {
    throw new Error("ReleaseHardening updater import owner is missing or duplicated");
  }
}

function assertUpdateFeedAuthority(files, repositoryRoot) {
  const owner = files.find((file) =>
    relative(repositoryRoot, file.path).split("\\").join("/") === updaterOwner
  );
  if (
    owner === undefined ||
    (owner.source.match(/\.setFeedURL\s*\(/gu) ?? []).length !== 1 ||
    !owner.source.includes(
      "updater.setFeedURL({ ...githubFeedIdentity, channel: nativeChannel });",
    )
  ) {
    throw new Error("ReleaseHardening update feed authority is dynamic, duplicated, or missing");
  }
  for (const file of files) {
    const path = relative(repositoryRoot, file.path).split("\\").join("/");
    if (
      path !== updaterOwner &&
      (/\.setFeedURL\s*\(/u.test(file.source) || /updateFeedUrl|feed[_-]?url/iu.test(file.source))
    ) {
      throw new Error(`ReleaseHardening update feed authority escaped its Main owner: ${path}`);
    }
  }
}

function assertNoReleaseSecretsInRendererOrPreload(files, repositoryRoot) {
  const secretName = /\b(?:APPLE_API_(?:ISSUER|KEY|KEY_ID)|APPLE_TEAM_ID|CSC_(?:KEY_PASSWORD|LINK)|MAC_CODE_SIGN_IDENTITY|RELEASE_(?:CANDIDATE_MANIFEST|PROTECTED)|WINDOWS_CERTIFICATE_(?:SHA1|SUBJECT))\b/u;
  for (const file of files) {
    const path = relative(repositoryRoot, file.path).split("\\").join("/");
    if (
      (path.includes("/renderer/") || path.includes("/preload/")) &&
      secretName.test(file.source)
    ) {
      throw new Error(`ReleaseHardening release secret reached Renderer or Preload: ${path}`);
    }
  }
}

function assertNoPrivateSigningMaterial(files, repositoryRoot) {
  const privateMaterial = /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|\bfile:[^\s"'`]+\.(?:p12|pfx|key)(?=["'`\s]|$)|["'`](?:file:)?(?:[A-Za-z]:[\\/]|[./~]|[A-Za-z0-9_@+-])[A-Za-z0-9_~./\\ @+-]*\.(?:p12|pfx|key)["'`]/iu;
  for (const file of files) {
    // The owner-only application credential store is a runtime filename. Match
    // just that declaration in its Main owner, never other key references.
    const path = relative(repositoryRoot, file.path).split("\\").join("/");
    const source = path === "apps/desktop/src/main/local-credential-storage.ts"
      ? file.source.replace(/^  const file = createAtomicFileAdapter\(root, "credentials\.key", \{ ownerOnly: true \}\);$/mu, "")
      : file.source;
    if (privateMaterial.test(source)) {
      throw new Error(
        `ReleaseHardening private signing material entered source or package input: ${relative(repositoryRoot, file.path)}`,
      );
    }
  }
}

function assertUpdateMethods(source) {
  const interfaceBlock = source.match(
    /export interface UpdatesApi\s*\{([\s\S]*?)\n\}/u,
  )?.[1];
  const implementationBlock = source.match(
    /return Object\.freeze\(\{([\s\S]*?)\n  \}\);/u,
  )?.[1];
  if (interfaceBlock === undefined || implementationBlock === undefined) {
    throw new Error("ReleaseHardening exact update methods surface is missing");
  }
  const interfaceMethods = [
    ...interfaceBlock.matchAll(/^  ([A-Za-z][A-Za-z0-9]*)\(/gmu),
  ].map((match) => match[1]).sort();
  const implementationMethods = [
    ...implementationBlock.matchAll(/^    ([A-Za-z][A-Za-z0-9]*)(?::|,)/gmu),
  ].map((match) => match[1]).sort();
  if (
    interfaceMethods.join("\n") !== expectedUpdateMethods.join("\n") ||
    implementationMethods.join("\n") !== expectedUpdateMethods.join("\n")
  ) {
    throw new Error("ReleaseHardening update methods must match the reviewed Preload surface");
  }
}

function assertNoUpdateModal(files, repositoryRoot) {
  for (const file of files) {
    const path = relative(repositoryRoot, file.path).split("\\").join("/");
    if (
      /update/iu.test(path) &&
      /\bnew\s+BrowserWindow\s*\(|\bshowMessageBox\s*\(|\bmodal\s*:\s*true/iu
        .test(file.source)
    ) {
      throw new Error(`ReleaseHardening update modal or second user window detected: ${path}`);
    }
  }
}

function assertProtectedReleaseConfig(localSource, releaseSource) {
  const local = parseYaml(localSource);
  const value = parseYaml(releaseSource);
  if (
    value?.directories?.output !== "../../release/protected" ||
    value?.publish?.provider !== "github" ||
    value?.publish?.owner !== "OnePix-ai" ||
    value?.publish?.repo !== "onePix" ||
    value?.mac?.identity !== "${env.MAC_CODE_SIGN_IDENTITY}" ||
    value?.mac?.hardenedRuntime !== true ||
    value?.mac?.notarize !== true ||
    value?.win?.certificateSubjectName !== "${env.WINDOWS_CERTIFICATE_SUBJECT}" ||
    value?.win?.signAndEditExecutable !== true
  ) {
    throw new Error("ReleaseHardening protected publication is unsigned or has invalid signing policy");
  }
  const nsis = { ...(local?.nsis ?? {}), ...(value?.nsis ?? {}) };
  const nsisKeys = Object.keys(nsis).sort();
  const expectedNsisKeys = [
    "allowToChangeInstallationDirectory",
    "deleteAppDataOnUninstall",
    "oneClick",
    "perMachine",
  ];
  if (nsisKeys.join("\n") !== expectedNsisKeys.join("\n")) {
    throw new Error(
      "ReleaseHardening unreviewed custom installer hook or NSIS policy is forbidden",
    );
  }
  if (nsis.deleteAppDataOnUninstall !== false) {
    throw new Error("ReleaseHardening uninstall policy must retain user data");
  }
  if (
    nsis.oneClick !== false ||
    nsis.perMachine !== false ||
    nsis.allowToChangeInstallationDirectory !== false
  ) {
    throw new Error(
      "ReleaseHardening Windows installation directory must remain fixed and per-user",
    );
  }
  assertNoProtectedUserDataPackageTargets(local);
  assertNoProtectedUserDataPackageTargets(value);
}

function assertNoProtectedUserDataPackageTargets(value) {
  const pathKeys = new Set(["from", "include", "script", "to"]);
  const protectedSegment = /(?:^|[\\/~])\.onepix(?:[\\/]|$)/iu;
  function visit(candidate, key = "") {
    if (typeof candidate === "string") {
      if (pathKeys.has(key) && protectedSegment.test(candidate)) {
        throw new Error(
          "ReleaseHardening package resource or installer hook targets protected .onepix user data",
        );
      }
      return;
    }
    if (Array.isArray(candidate)) {
      for (const entry of candidate) visit(entry, key);
      return;
    }
    if (candidate === null || typeof candidate !== "object") return;
    for (const [childKey, child] of Object.entries(candidate)) {
      visit(child, childKey);
    }
  }
  visit(value);
}

function assertNoMutableBinarySources(files, repositoryRoot) {
  for (const file of files) {
    const path = relative(repositoryRoot, file.path).split("\\").join("/");
    if (path !== ".github/workflows/desktop-build.yml") {
      if (/releases\/latest|\/latest\/download|binarySource\s*:/iu.test(file.source)) {
        throw new Error(`ReleaseHardening mutable binary source detected: ${path}`);
      }
      continue;
    }
    const workflow = parseYaml(file.source);
    for (const job of Object.values(workflow?.jobs ?? {})) {
      for (const step of job?.steps ?? []) {
        if (
          typeof step?.uses === "string" &&
          !step.uses.startsWith("./") &&
          !/@[a-f0-9]{40}$/u.test(step.uses)
        ) {
          throw new Error(`ReleaseHardening mutable binary source detected: ${path}`);
        }
        if (
          step?.uses?.startsWith("actions/checkout@") &&
          typeof step?.with?.repository === "string" &&
          !/^[a-f0-9]{40}$/u.test(step.with.ref ?? "")
        ) {
          throw new Error(`ReleaseHardening mutable binary source detected: ${path}`);
        }
        if (
          typeof step?.run === "string" &&
          /(?:curl|wget|Invoke-WebRequest)[^\n]*(?:releases\/latest|\/latest\/download|refs\/heads\/(?:main|master))/iu
            .test(step.run)
        ) {
          throw new Error(`ReleaseHardening mutable binary source detected: ${path}`);
        }
      }
    }
    if (!plainWorkflow(workflow)) {
      throw new Error(
        `ReleaseHardening mutable binary source detected: ${path}`,
      );
    }
  }
}

function plainWorkflow(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function assertNoPythonRuntime(files, repositoryRoot) {
  const forbidden = /python(?:3)?\s+-m|spawn\([^\n]*["']python|execFile\([^\n]*["']python|reference\/python/iu;
  for (const file of files) {
    if (forbidden.test(file.source)) {
      throw new Error(
        `ReleaseHardening Python production runtime detected: ${relative(repositoryRoot, file.path)}`,
      );
    }
  }
}

async function readSources(root, readText) {
  const files = [];
  async function visit(path) {
    const entries = await readdir(path, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const child = join(path, entry.name);
      if (entry.isDirectory()) {
        await visit(child);
      } else if ([".js", ".mjs", ".ts", ".tsx"].includes(extname(entry.name))) {
        files.push({ path: child, source: await readText(child) });
      }
    }
  }
  await visit(root);
  return files;
}

async function readPackageSources(packagesRoot, readText) {
  const files = [];
  for (const entry of await readdir(packagesRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const sourceRoot = join(packagesRoot, entry.name, "src");
    try {
      files.push(...await readSources(sourceRoot, readText));
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
  return files;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await scanReleaseHardeningProductionSources(process.cwd());
    process.stdout.write("RELEASE_HARDENING_PRODUCTION_SCAN_PASS\n");
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
