import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
} from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";
import { build } from "vite";

const require = createRequire(import.meta.url);
const electronExecutable = require("electron") as string;
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const fixtureEntry = join(
  repositoryRoot,
  "tests/e2e/fixtures/render-window-electron-main.ts",
);
const renderHostRoot = join(
  repositoryRoot,
  "apps/desktop/src/render-window",
);
const fixtureFont = require.resolve(
  "@fontsource-variable/noto-sans/files/noto-sans-latin-wght-normal.woff2",
);

interface FixtureResult {
  readonly backgroundReadyAtCapture: boolean;
  readonly crash: { readonly message?: string; readonly rejected: boolean };
  readonly electron: string;
  readonly executable: string;
  readonly fatal?: string;
  readonly fontReadAtCapture: boolean;
  readonly fontReads: number;
  readonly fontReadyAtCapture: boolean;
  readonly navigation: { readonly message?: string; readonly rejected: boolean };
  readonly nonblank: boolean;
  readonly probe: {
    readonly arbitraryIpc: string;
    readonly clipboardDenied: boolean;
    readonly crossSchemeFetchDenied: boolean;
    readonly dpr: number;
    readonly electron: string;
    readonly gatewayScriptDenied: boolean;
    readonly geolocationDenied: boolean;
    readonly height: number;
    readonly httpFetchDenied: boolean;
    readonly httpsFetchDenied: boolean;
    readonly onePixPreload: string;
    readonly popupDenied: boolean;
    readonly process: string;
    readonly require: string;
    readonly sameOriginFetch: boolean;
    readonly webSocketDenied: boolean;
    readonly width: number;
    readonly workerDenied: boolean;
  };
  readonly render: {
    readonly hasAlpha: boolean;
    readonly height: number;
    readonly pngBytes: number;
    readonly width: number;
  };
  readonly resourceReads: {
    readonly backdrop: number;
    readonly poster: number;
    readonly script: number;
    readonly shape: number;
  };
  readonly runtimeArch: string;
  readonly unsafeStyle: {
    readonly message?: string;
    readonly rejected: boolean;
  };
  readonly visualResourcesReadyAtCapture: boolean;
}

async function listen(
  server: ReturnType<typeof createHttpServer> | ReturnType<typeof createNetServer>,
): Promise<number> {
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", rejectListen);
      resolveListen();
    });
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Fixture server has no TCP address");
  }
  return address.port;
}

async function waitForResult(
  path: string,
  progressPath: string,
  stdoutPath: string,
  stderrPath: string,
): Promise<FixtureResult> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      return JSON.parse(await readFile(path, "utf8")) as FixtureResult;
    } catch {
      await delay(50);
    }
  }
  const [progress, stdout, stderr] = await Promise.all([
    readFile(progressPath, "utf8").catch(() => "no fixture progress"),
    readFile(stdoutPath, "utf8").catch(() => ""),
    readFile(stderrPath, "utf8").catch(() => ""),
  ]);
  throw new Error(
    `Timed out waiting for RenderWindow fixture result; progress: ${progress}; ` +
      `stdout: ${stdout}; stderr: ${stderr}`,
  );
}

async function readResultAfterLaunch(
  launch: Promise<unknown>,
  resultPath: string,
): Promise<FixtureResult> {
  try {
    const value = await launch;
    try {
      return JSON.parse(await readFile(resultPath, "utf8")) as FixtureResult;
    } catch {
      const output = value as { stderr?: unknown; stdout?: unknown };
      throw new Error(
        `Electron fixture exited without a result; stdout: ${String(output.stdout ?? "")}; ` +
          `stderr: ${String(output.stderr ?? "")}`,
      );
    }
  } catch (error) {
    const output = error as { message?: unknown; stderr?: unknown; stdout?: unknown };
    throw new Error(
      `Electron fixture failed before producing a result: ${String(output.message ?? error)}; ` +
        `stdout: ${String(output.stdout ?? "")}; stderr: ${String(output.stderr ?? "")}`,
    );
  }
}

function launchElectron(
  args: readonly string[],
  stdoutPath: string,
  stderrPath: string,
): { child: ChildProcess; completion: Promise<void> } {
  const stdout = openSync(stdoutPath, "w");
  const stderr = openSync(stderrPath, "w");
  let child: ChildProcess;
  try {
    child = spawn(electronExecutable, [...args], {
      detached: true,
      env: { ...process.env, ELECTRON_ENABLE_LOGGING: "1" },
      stdio: ["ignore", stdout, stderr],
    });
  } finally {
    closeSync(stdout);
    closeSync(stderr);
  }
  const completion = new Promise<void>((resolveCompletion, rejectCompletion) => {
    child.once("error", rejectCompletion);
    child.once("close", (code, signal) => {
      if (code === 0) {
        resolveCompletion();
        return;
      }
      rejectCompletion(
        new Error(`Electron fixture exited with code ${String(code)} and signal ${String(signal)}`),
      );
    });
  });
  return { child, completion };
}

function processGroupExists(child: ChildProcess): boolean {
  if (child.pid === undefined) return false;
  try {
    process.kill(-child.pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function signalProcessGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH" && !child.kill(signal)) {
      throw error;
    }
  }
}

test("renders through a DPR1 isolated Session and denies every untrusted capability", async () => {
  test.setTimeout(90_000);
  test.skip(process.platform !== "darwin", "requires macOS Electron runtime");
  const outputRoot = await mkdtemp(join(tmpdir(), "onepix-render-window-e2e-"));
  const mainOutput = join(outputRoot, "main");
  const hostOutput = join(outputRoot, "host");
  const resultPath = join(outputRoot, "result.json");
  const progressPath = `${resultPath}.progress`;
  const stderrPath = join(outputRoot, "electron.stderr.log");
  const stdoutPath = join(outputRoot, "electron.stdout.log");
  const userDataRoot = join(outputRoot, "profile");
  let electronChild: ChildProcess | undefined;
  let launch: Promise<void> | undefined;
  let httpConnections = 0;
  let httpRequests = 0;
  let webSocketUpgrades = 0;
  let tlsConnections = 0;
  const httpServer = createHttpServer((_request, response) => {
    httpRequests += 1;
    response.writeHead(204).end();
  });
  httpServer.on("connection", () => {
    httpConnections += 1;
  });
  httpServer.on("upgrade", (_request, socket) => {
    webSocketUpgrades += 1;
    socket.destroy();
  });
  const tlsSink = createNetServer((socket) => {
    tlsConnections += 1;
    socket.destroy();
  });

  try {
    await mkdir(userDataRoot);
    const httpPort = await listen(httpServer);
    const tlsPort = await listen(tlsSink);
    await build({
      build: {
        emptyOutDir: true,
        outDir: mainOutput,
        rollupOptions: {
          external: ["electron"],
          input: fixtureEntry,
          output: {
            entryFileNames: "main.cjs",
            format: "cjs",
          },
        },
        sourcemap: true,
        ssr: true,
        target: "node24",
      },
      configFile: false,
      logLevel: "silent",
      ssr: { noExternal: true },
    });
    await build({
      base: "./",
      build: {
        assetsDir: ".",
        cssCodeSplit: false,
        emptyOutDir: true,
        outDir: hostOutput,
        rollupOptions: {
          input: join(renderHostRoot, "index.html"),
          output: {
            assetFileNames: (asset) =>
              asset.names.some((name) => name.endsWith(".css"))
                ? "host.css"
                : "[name][extname]",
            chunkFileNames: "[name].js",
            entryFileNames: "host.js",
          },
        },
      },
      configFile: false,
      logLevel: "silent",
      root: renderHostRoot,
    });

    const launched = launchElectron([
      join(mainOutput, "main.cjs"),
      resultPath,
      hostOutput,
      `http://127.0.0.1:${httpPort}/hit`,
      `https://127.0.0.1:${tlsPort}/hit`,
      `ws://127.0.0.1:${httpPort}/socket`,
      userDataRoot,
      fixtureFont,
    ], stdoutPath, stderrPath);
    electronChild = launched.child;
    launch = launched.completion;
    const result = await Promise.race([
      waitForResult(resultPath, progressPath, stdoutPath, stderrPath),
      readResultAfterLaunch(launch, resultPath),
    ]);
    await launch;

    expect(result.fatal).toBeUndefined();
    expect(result.electron).toBe("43.8.13");
    expect(result.runtimeArch).toBe(process.arch);
    expect(resolve(result.executable)).toBe(resolve(electronExecutable));
    expect(result.render).toMatchObject({
      hasAlpha: true,
      height: 180,
      pngBytes: expect.any(Number),
      width: 320,
    });
    expect(result.render.pngBytes).toBeGreaterThan(100);
    expect(result.nonblank).toBe(true);
    expect(result.backgroundReadyAtCapture).toBe(true);
    expect(result.fontReadAtCapture).toBe(true);
    expect(result.fontReads).toBeGreaterThan(0);
    expect(result.fontReadyAtCapture).toBe(true);
    expect(result.visualResourcesReadyAtCapture).toBe(true);
    expect(result.resourceReads.backdrop).toBeGreaterThan(0);
    expect(result.resourceReads.poster).toBeGreaterThan(0);
    expect(result.resourceReads.script).toBe(0);
    expect(result.resourceReads.shape).toBeGreaterThan(0);
    expect(result.probe).toMatchObject({
      arbitraryIpc: "undefined",
      clipboardDenied: true,
      crossSchemeFetchDenied: true,
      dpr: 1,
      electron: "undefined",
      gatewayScriptDenied: true,
      geolocationDenied: true,
      height: 180,
      httpFetchDenied: true,
      httpsFetchDenied: true,
      onePixPreload: "undefined",
      popupDenied: true,
      process: "undefined",
      require: "undefined",
      sameOriginFetch: true,
      webSocketDenied: true,
      width: 320,
      workerDenied: true,
    });
    expect(result.navigation).toMatchObject({ rejected: true });
    expect(result.crash).toMatchObject({ rejected: true });
    expect(result.unsafeStyle).toMatchObject({ rejected: true });
    expect({
      httpConnections,
      httpRequests,
      tlsConnections,
      webSocketUpgrades,
    }).toEqual({
      httpConnections: 0,
      httpRequests: 0,
      tlsConnections: 0,
      webSocketUpgrades: 0,
    });
  } finally {
    if (launch !== undefined) {
      if (electronChild !== undefined && processGroupExists(electronChild)) {
        signalProcessGroup(electronChild, "SIGTERM");
      }
      await Promise.race([launch.catch(() => undefined), delay(5_000)]);
      if (electronChild !== undefined && processGroupExists(electronChild)) {
        signalProcessGroup(electronChild, "SIGKILL");
        await Promise.race([launch.catch(() => undefined), delay(1_000)]);
      }
    }
    await Promise.all([
      new Promise<void>((resolveClose) => httpServer.close(() => resolveClose())),
      new Promise<void>((resolveClose) => tlsSink.close(() => resolveClose())),
    ]);
    await rm(outputRoot, { force: true, recursive: true });
  }
});
