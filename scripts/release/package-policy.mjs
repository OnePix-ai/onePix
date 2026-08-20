import { spawn } from "node:child_process";
import { readFile, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  evaluatePackageSizeBudget,
} from "@onepix/release/budgets";
import {
  releaseCandidateManifestV1Schema,
  releaseVersionSchema,
} from "@onepix/release/identity";

const scriptPath = fileURLToPath(import.meta.url);
const defaultRepositoryRoot = resolve(dirname(scriptPath), "../..");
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
const macCredentialNames = Object.freeze([
  "APPLE_API_ISSUER",
  "APPLE_API_KEY",
  "APPLE_API_KEY_ID",
  "APPLE_TEAM_ID",
  "CSC_KEY_PASSWORD",
  "CSC_LINK",
  "MAC_CODE_SIGN_IDENTITY",
  "RELEASE_CANDIDATE_MANIFEST",
  "RELEASE_PROTECTED",
]);
const windowsCredentialNames = Object.freeze([
  "CSC_KEY_PASSWORD",
  "CSC_LINK",
  "RELEASE_CANDIDATE_MANIFEST",
  "RELEASE_PROTECTED",
  "WINDOWS_CERTIFICATE_SHA1",
  "WINDOWS_CERTIFICATE_SUBJECT",
]);
const linuxCredentialNames = Object.freeze([
  "RELEASE_CANDIDATE_MANIFEST",
  "RELEASE_PROTECTED",
]);
export const releasePackageTargets = Object.freeze([
  "darwin-x64",
  "darwin-arm64",
  "win32-x64",
  "linux-x64",
]);

function hasValue(environment, name) {
  return typeof environment[name] === "string" && environment[name].length > 0;
}

export function assertPackageEnvironment(input) {
  const environment = input.env ?? {};
  if (input.mode === "local") {
    if (releaseCredentialNames.some((name) => hasValue(environment, name))) {
      throw new TypeError("Local packaging rejects release credentials");
    }
    return Object.freeze({ mode: "local" });
  }
  if (input.mode !== "release" || !releasePackageTargets.includes(input.target)) {
    throw new TypeError("Package mode or target is invalid");
  }
  const required = input.target.startsWith("darwin-")
    ? macCredentialNames
    : input.target === "win32-x64"
      ? windowsCredentialNames
      : linuxCredentialNames;
  if (
    environment.RELEASE_PROTECTED !== "1" ||
    required.some((name) => !hasValue(environment, name))
  ) {
    throw new TypeError(`Package target ${input.target} requires a protected release environment`);
  }
  return Object.freeze({ mode: "release", target: input.target });
}

export async function readExpectedDesktopPackageMetadata(repositoryRoot) {
  const root = resolve(repositoryRoot);
  const [rootManifest, desktopManifest] = await Promise.all([
    readFile(join(root, "package.json"), "utf8").then(JSON.parse),
    readFile(join(root, "apps/desktop/package.json"), "utf8").then(JSON.parse),
  ]);
  const version = releaseVersionSchema.parse(desktopManifest.version);
  if (
    rootManifest.version !== version ||
    desktopManifest.name !== "@onepix/desktop" ||
    desktopManifest.main !== "out/main/index.js"
  ) {
    throw new TypeError("Expected desktop package metadata is invalid");
  }
  return Object.freeze({
    main: desktopManifest.main,
    name: desktopManifest.name,
    version,
  });
}

export function assertReleaseFileSize(subject, bytes) {
  const result = evaluatePackageSizeBudget(subject, bytes);
  if (!result.pass) {
    throw new TypeError(
      `Release ${subject} exceeds size budget: ${result.actual_bytes} > ${result.budget_bytes}`,
    );
  }
  return result;
}

function contained(root, path) {
  const child = relative(root, path);
  return child !== "" &&
    child !== ".." &&
    !child.startsWith(`..${sep}`) &&
    !isAbsolute(child);
}

async function readProtectedCandidate(repositoryRoot, environment) {
  const root = await realpath(repositoryRoot);
  const configured = resolve(repositoryRoot, environment.RELEASE_CANDIDATE_MANIFEST);
  const path = await realpath(configured);
  if (!contained(root, path)) {
    throw new TypeError("Protected release candidate manifest is outside the repository");
  }
  const candidate = releaseCandidateManifestV1Schema.parse(
    JSON.parse(await readFile(path, "utf8")),
  );
  const desktop = await readExpectedDesktopPackageMetadata(root);
  if (candidate.version !== desktop.version) {
    throw new TypeError("Protected release candidate version does not match the desktop package");
  }
  return candidate;
}

function electronBuilderInvocation(repositoryRoot, target) {
  const executable = join(
    repositoryRoot,
    "node_modules",
    ".bin",
    process.platform === "win32" ? "electron-builder.cmd" : "electron-builder",
  );
  const platform = target.startsWith("darwin-")
    ? "--mac"
    : target === "win32-x64" ? "--win" : "--linux";
  const architecture = target === "darwin-arm64" ? "--arm64" : "--x64";
  return {
    args: [
      "--config",
      "../../electron-builder.release.yml",
      platform,
      architecture,
      "--publish",
      "never",
    ],
    executable,
  };
}

async function runProtectedPackage(target, context = process) {
  const repositoryRoot = defaultRepositoryRoot;
  assertPackageEnvironment({
    env: context.env,
    mode: "release",
    target,
  });
  await readProtectedCandidate(repositoryRoot, context.env);
  const invocation = electronBuilderInvocation(repositoryRoot, target);
  const exitCode = await new Promise((resolveExit, reject) => {
    const child = spawn(invocation.executable, invocation.args, {
      cwd: join(repositoryRoot, "apps/desktop"),
      env: context.env,
      shell: false,
      stdio: "inherit",
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (signal !== null) reject(new Error(`Release package terminated by ${signal}`));
      else resolveExit(code ?? 1);
    });
  });
  if (exitCode !== 0) throw new Error(`Release package failed with exit code ${exitCode}`);
}

function parseCli(args) {
  const values = args.filter((value) => value !== "--");
  if (values.length === 2 && values[0] === "--mode" && values[1] === "local") {
    return { mode: "local" };
  }
  if (values.length === 2 && values[0] === "--package" && releasePackageTargets.includes(values[1])) {
    return { mode: "package", target: values[1] };
  }
  throw new TypeError("Usage: package-policy.mjs --mode local | --package <runtime-target>");
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const command = parseCli(process.argv.slice(2));
  const operation = command.mode === "local"
    ? Promise.resolve(assertPackageEnvironment({ env: process.env, mode: "local" }))
    : runProtectedPackage(command.target);
  operation.then(() => {
    if (command.mode === "local") process.stdout.write("PACKAGE_LOCAL_POLICY_PASS\n");
  }).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
