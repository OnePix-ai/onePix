import { spawn } from "node:child_process";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  recoverDirectorySwap,
  replaceDirectoryWithRollback,
} from "./visual-baseline-swap.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const visualRoot = join(repositoryRoot, "resources", "visual-baselines");
const requestedPlatform = parsePlatform(process.argv.slice(2));
const currentPlatform =
  process.platform === "darwin"
    ? "macos"
    : process.platform === "win32"
      ? "windows"
      : undefined;

if (process.env.ONEPIX_ACCEPT_VISUALS !== "1") {
  fail("Visual baseline updates require ONEPIX_ACCEPT_VISUALS=1");
}
if (process.env.ONEPIX_VISUAL_TEMPLATE_ID !== undefined) {
  fail("ONEPIX_VISUAL_TEMPLATE_ID must be unset for baseline updates");
}
if (requestedPlatform === undefined) {
  fail("Usage: visual:update -- --platform macos|windows");
}
if (currentPlatform === undefined || requestedPlatform !== currentPlatform) {
  fail(
    `Requested visual platform ${requestedPlatform} does not match current ` +
      `${process.platform}`,
  );
}

await mkdir(visualRoot, { recursive: true });
const targetPlatformRoot = join(visualRoot, requestedPlatform);
const backupPlatformRoot = join(
  visualRoot,
  `.${requestedPlatform}.reviewed-backup`,
);
await recoverDirectorySwap({
  backupRoot: backupPlatformRoot,
  targetRoot: targetPlatformRoot,
});
const temporaryRoot = await mkdtemp(join(visualRoot, ".update-"));
const stagedPlatformRoot = join(temporaryRoot, requestedPlatform);

try {
  await mkdir(stagedPlatformRoot);
  const exitCode = await runPlaywright({
    ...process.env,
    ONEPIX_VISUAL_UPDATE_DIR: stagedPlatformRoot,
    ONEPIX_VISUAL_UPDATE_PLATFORM: requestedPlatform,
  });
  if (exitCode !== 0) {
    process.exitCode = exitCode;
  } else {
    await replaceDirectoryWithRollback({
      backupRoot: backupPlatformRoot,
      stagedRoot: stagedPlatformRoot,
      targetRoot: targetPlatformRoot,
    });
    process.stdout.write(
      `Updated reviewed ${requestedPlatform} visual baselines\n`,
    );
  }
} finally {
  await rm(temporaryRoot, { force: true, recursive: true });
}

function parsePlatform(args) {
  const normalizedArgs = args[0] === "--" ? args.slice(1) : args;

  if (
    normalizedArgs.length !== 2 ||
    normalizedArgs[0] !== "--platform" ||
    (normalizedArgs[1] !== "macos" && normalizedArgs[1] !== "windows")
  ) {
    return undefined;
  }
  return normalizedArgs[1];
}

function runPlaywright(env) {
  const playwrightArgs = [
    "exec",
    "playwright",
    "test",
    "tests/visual/templates.electron.spec.ts",
  ];
  const executable =
    process.platform === "win32"
      ? env.ComSpec ?? env.COMSPEC ?? "cmd.exe"
      : "pnpm";
  const args =
    process.platform === "win32"
      ? ["/d", "/s", "/c", "pnpm.cmd", ...playwrightArgs]
      : playwrightArgs;
  return new Promise((resolveExit, rejectExit) => {
    const child = spawn(executable, args, {
      cwd: repositoryRoot,
      env,
      stdio: "inherit",
    });
    child.once("error", rejectExit);
    child.once("exit", (code, signal) => {
      if (signal !== null) {
        rejectExit(new Error(`Visual baseline update stopped by ${signal}`));
        return;
      }
      resolveExit(code ?? 1);
    });
  });
}

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}
