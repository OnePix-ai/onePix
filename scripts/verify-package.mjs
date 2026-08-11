import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { runPROVIDER_COREPublicEntrypoint } from "./quality/provider-core/public-entrypoint.mjs";

function exactContainedFile(root, path) {
  try {
    const metadata = lstatSync(path);
    const exactRoot = realpathSync(root);
    const exactPath = realpathSync(path);
    const child = relative(exactRoot, exactPath);
    if (
      !metadata.isFile() ||
      metadata.isSymbolicLink() ||
      child === "" ||
      child === ".." ||
      child.startsWith(`..${sep}`) ||
      isAbsolute(child)
    ) {
      return undefined;
    }
    return exactPath;
  } catch {
    return undefined;
  }
}

export function resolvePROVIDER_COREPackageBootstrapPolicy(
  argv = process.argv,
  platform = process.platform,
  architecture = process.arch,
) {
  const args = argv.slice(2);
  const smoke = args[0] === "--smoke";
  const rootValue = smoke ? args[1] : args[0];
  if (typeof rootValue !== "string") {
    return Object.freeze({
      mediaRuntimeExecutables: Object.freeze({}),
      packageSmokeExecutable: undefined,
    });
  }
  const root = resolve(rootValue);
  const resourceSuffixes = platform === "win32"
    ? [
      ["resources"],
      ["win-unpacked", "resources"],
    ]
    : [
      ["Contents", "Resources"],
      ["onePix.app", "Contents", "Resources"],
      [
        architecture === "arm64" ? "mac-arm64" : "mac",
        "onePix.app",
        "Contents",
        "Resources",
      ],
    ];
  const executableName = platform === "win32"
    ? { ffmpeg: "ffmpeg.exe", ffprobe: "ffprobe.exe" }
    : { ffmpeg: "ffmpeg", ffprobe: "ffprobe" };
  const mediaRuntimeExecutables = {};
  for (const suffix of resourceSuffixes) {
    const resourcesRoot = join(root, ...suffix);
    const archive = exactContainedFile(root, join(resourcesRoot, "app.asar"));
    if (archive === undefined) continue;
    for (const [role, name] of Object.entries(executableName)) {
      const executable = exactContainedFile(
        root,
        join(resourcesRoot, "ffmpeg", name),
      );
      if (executable !== undefined) {
        mediaRuntimeExecutables[executable] = role;
      }
    }
  }
  let packageSmokeExecutable;
  if (smoke) {
    const executableSuffixes = platform === "win32"
      ? [
        ["onePix.exe"],
        ["win-unpacked", "onePix.exe"],
      ]
      : [
        ["Contents", "MacOS", "onePix"],
        ["onePix.app", "Contents", "MacOS", "onePix"],
        [
          architecture === "arm64" ? "mac-arm64" : "mac",
          "onePix.app",
          "Contents",
          "MacOS",
          "onePix",
        ],
      ];
    const matches = executableSuffixes
      .map((suffix) => exactContainedFile(root, join(root, ...suffix)))
      .filter((value) => value !== undefined);
    if (new Set(matches).size === 1) {
      packageSmokeExecutable = matches[0];
    }
  }
  return Object.freeze({
    mediaRuntimeExecutables: Object.freeze(mediaRuntimeExecutables),
    packageSmokeExecutable,
  });
}

if (
  process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === process.argv[1]
) {
  const policy = resolvePROVIDER_COREPackageBootstrapPolicy();
  void runPROVIDER_COREPublicEntrypoint({
    mediaRuntimeExecutables: policy.mediaRuntimeExecutables,
    packageSmokeExecutable: policy.packageSmokeExecutable,
    run: (runtime, context) => runtime.runVerifyPackageCli(context),
    runtimeUrl: new URL("./verify-package.runtime.mjs", import.meta.url),
  }).catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
