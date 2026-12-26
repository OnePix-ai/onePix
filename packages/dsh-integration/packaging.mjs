import { lstatSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

// DSH distributes both its .ts checkout launcher and the compiled launcher in
// one module. The desktop and CLI bundles are always JS. Specialize only the
// published subprocess module before bundling, leaving upstream files intact.
export const runnerModuleFilter = /[\\/]@deepseek-ai[\\/]dsh-subprocess-local[\\/]lib[\\/][^\\/]+\.js$/;
export const optionalLoader = /^@deepseek-ai\/dsh-lazy-require$/;
export function packagedRunnerSource(id, source) {
  if (!runnerModuleFilter.test(id) || !source.includes("TSX_TSCONFIG_PATH")) return;
  const compiled = source
    .replace('const SOURCE_TSCONFIG_PATH = fileURLToPath(new URL("../../../../tsconfig.base.json", import.meta.url));', "")
    .replace('...entry?.endsWith(".ts") === true ? { TSX_TSCONFIG_PATH: SOURCE_TSCONFIG_PATH } : {}', "")
    .replace('if (extname(fileURLToPath(import.meta.url)) !== ".ts") return', "return")
    .replace(/return \[\s*process\.execPath,\s*"--import",\s*import\.meta\.resolve\("tsx\/esm"\),\s*fileURLToPath\(new URL\("\.\/bin\.ts", import\.meta\.url\)\)\s*\];/u, "");
  if (!compiled.includes('return [process.execPath, fileURLToPath(import.meta.resolve("@deepseek-ai/dsh-subprocess-local/runner"))]') ||
      /SOURCE_TSCONFIG_PATH|TSX_TSCONFIG_PATH|tsx\/esm|\.\/bin\.ts|tsconfig\.base\.json|extname\(fileURLToPath\(import\.meta\.url\)\)/u.test(compiled)) {
    throw Error("unexpected_dsh_runner_source");
  }
  return compiled;
}

// Shared search imports can move attribution out of the conversation chunk.
// Resolve the exact package which reads ../package.json at module load.
export function hostAttributionEntry(repositoryRoot) {
  const local = createRequire(join(repositoryRoot, "packages/dsh-integration/package.json"));
  return local.resolve("@deepseek-ai/dsh-llm");
}

// DSH time imports the default Node export of rrule. Its "module" entry
// has only named exports, so resolve the same Node entry used by the CLI.
export function hostRecurrenceEntry(repositoryRoot) {
  const local = createRequire(join(repositoryRoot, "packages/dsh-integration/package.json"));
  return createRequire(local.resolve("@deepseek-ai/dsh-util-time")).resolve("rrule");
}

// The published adapter reads its version one directory above its module.
// Ship only the attribution data and the ESM marker, never dependency scripts.
export function hostPackageMetadata(repositoryRoot) {
  const local = createRequire(join(repositoryRoot, "packages/dsh-integration/package.json"));
  const { version } = local("@deepseek-ai/dsh-llm/package.json");
  if (!/^\d+\.\d+\.\d+(?:-rc\.\d+)?$/u.test(version) ||
      version !== local("./package.json").dependencies["@deepseek-ai/dsh-llm"]) {
    throw Error("host_dependency_version_mismatch");
  }
  return JSON.stringify({ type: "module", version }) + "\n";
}

// Resolve relative to the pinned provider. Its worker loads the native binding
// at runtime, so a missing optional platform package must fail the build.
export function voiceHostFiles(repositoryRoot, { platform, arch } = process) {
  const local = createRequire(join(repositoryRoot, "packages/dsh-integration/package.json"));
  const provider = "@deepseek-ai/dsh-experimental-speech-to-text-sensevoice";
  const entry = local.resolve(provider);
  const manifest = local(`${provider}/package.json`);
  const fromProvider = createRequire(entry);
  const sherpa = fromProvider.resolve("sherpa-onnx-node");
  const wrapper = fromProvider("sherpa-onnx-node/package.json");
  // Sherpa uses "win" in npm names and "win32" in its platform selectors.
  const native = `sherpa-onnx-${platform === "win32" ? "win" : platform}-${arch}`;
  const fromSherpa = createRequire(sherpa);
  const nativeManifest = fromSherpa(`${native}/package.json`);
  if (manifest.version !== local("./package.json").dependencies[provider] ||
      wrapper.version !== manifest.dependencies["sherpa-onnx-node"] ||
      nativeManifest.name !== native || nativeManifest.version !== wrapper.version ||
      !nativeManifest.os?.includes(platform) || !nativeManifest.cpu?.includes(arch)) {
    throw Error("voice_dependency_version_mismatch");
  }
  const binding = join(dirname(fromSherpa.resolve(`${native}/package.json`)), "sherpa-onnx.node");
  if (!lstatSync(binding).isFile()) throw Error("Invalid sherpa-onnx.node");
  return { entry, sherpa, native, binding };
}
