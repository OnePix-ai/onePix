import { existsSync, realpathSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const mediaSourceRoot = new URL("../packages/media/src/", import.meta.url);

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.startsWith(mediaSourceRoot.href) &&
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      specifier.endsWith(".js")
    ) {
      const sourceUrl = new URL(specifier.replace(/\.js$/u, ".ts"), context.parentURL);
      if (sourceUrl.href.startsWith(mediaSourceRoot.href) && existsSync(sourceUrl)) {
        return nextResolve(sourceUrl.href, context);
      }
    }
    return nextResolve(specifier, context);
  },
});

const {
  FfmpegRuntimeResolver,
  isRuntimeTarget,
} = await import("@onepix/media/node/ffmpeg-runtime");

const scriptPath = fileURLToPath(import.meta.url);
const repositoryRoot = realpathSync(dirname(dirname(scriptPath)));

export function parseVerifyArguments(argv) {
  const args = argv[0] === "--" ? argv.slice(1) : [...argv];
  let packagedRoot;
  let target;
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index];
    const value = args[index + 1];
    if (
      value === undefined ||
      (flag !== "--target" && flag !== "--packaged-root") ||
      (flag === "--target" && target !== undefined) ||
      (flag === "--packaged-root" && packagedRoot !== undefined)
    ) {
      throw usageError();
    }
    if (flag === "--target") {
      target = value;
    } else {
      packagedRoot = value;
    }
  }
  if (
    target === undefined ||
    !isRuntimeTarget(target) ||
    (packagedRoot !== undefined && !isAbsolute(packagedRoot))
  ) {
    throw usageError();
  }
  return Object.freeze({ packagedRoot, target });
}

export async function verifyRuntimeFromCli(argv) {
  const runtime = await new FfmpegRuntimeResolver().resolve(
    createVerifyRuntimeContext(argv),
  );
  return runtime.metadata;
}

export function createVerifyRuntimeContext(argv) {
  const { packagedRoot, target } = parseVerifyArguments(argv);
  return packagedRoot === undefined
    ? Object.freeze({
      isPackaged: false,
      repositoryRoot,
      target,
    })
    : Object.freeze({
      isPackaged: true,
      resourcesPath: packagedRoot,
      target,
    });
}

function usageError() {
  return new Error(
    "Usage: node scripts/verify-ffmpeg-runtime.mjs --target <darwin-x64|darwin-arm64|win32-x64> [--packaged-root <absolute-resources-path>]",
  );
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === scriptPath) {
  void verifyRuntimeFromCli(process.argv.slice(2))
    .then((metadata) => {
      process.stdout.write(
        `Verified ${metadata.target} FFmpeg ${metadata.ffmpegVersion} (${metadata.provider}); capabilities ${JSON.stringify(metadata.capabilities)}\n`,
      );
    })
    .catch((error) => {
      process.stderr.write(`${errorMessage(error)}\n`);
      process.exitCode = 1;
    });
}
