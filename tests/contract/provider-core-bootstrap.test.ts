import { execFile } from "node:child_process";
import { EventEmitter } from "node:events";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { PassThrough } from "node:stream";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { afterEach, describe, expect, it, vi } from "vitest";

// @ts-expect-error Executable Node scripts intentionally have no declarations.
import { bootstrapProviderCoreGuard, captureProviderCoreBootstrapSnapshot } from "../../scripts/quality/provider-core/bootstrap.mjs";
// @ts-expect-error Executable Node scripts intentionally have no declarations.
import { createProviderCoreExecutionContext, createProviderCoreGitEnvironment, snapshotEnvironment } from "../../scripts/quality/provider-core/execution-context.mjs";
// @ts-expect-error Executable Node scripts intentionally have no declarations.
import { captureProviderCoreGitSnapshot } from "../../scripts/quality/provider-core/git-snapshot.mjs";
// @ts-expect-error Executable Node scripts intentionally have no declarations.
import { runProviderCoreBoundedProcess } from "../../scripts/quality/provider-core/bounded-process.mjs";
// @ts-expect-error Executable Node scripts intentionally have no declarations.
import { createProviderCoreWindowsCleanupScript, resolveProviderCoreWindowsCleanupExecutable, terminateProviderCoreProcessTree } from "../../scripts/quality/provider-core/process-tree.mjs";
// @ts-expect-error Executable Node scripts intentionally have no declarations.
import { createProviderCoreGuardedChildProcessApi } from "../../scripts/quality/provider-core/process-policy.mjs";
// @ts-expect-error Executable Node scripts intentionally have no declarations.
import * as providerCoreNetworkGuard from "../../scripts/quality/provider-core/network-guard.mjs";
// @ts-expect-error Executable Node scripts intentionally have no declarations.
import * as networkPolicy from "../../scripts/quality/provider-core/network-policy.mjs";

const execFileAsync = promisify(execFile);
const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, {
    force: true,
    recursive: true,
  })));
});

describe("PROVIDER_CORE bootstrap", () => {
  it("reads the Node executable once and freezes the forwarded value", () => {
    let reads = 0;
    const runtime = {
      arch: "arm64",
      argv: ["node", "gate"],
      execArgv: [],
      get execPath() {
        reads += 1;
        return reads === 1 ? process.execPath : "/usr/bin/true";
      },
      env: Object.freeze({ PATH: process.env.PATH ?? "" }),
      pid: 123,
      platform: process.platform,
    };

    const snapshot = captureProviderCoreBootstrapSnapshot(runtime);

    expect(reads).toBe(1);
    expect(snapshot.architecture).toBe("arm64");
    expect(snapshot.nodeExecutable).not.toBe("/usr/bin/true");
    expect(Object.isFrozen(snapshot)).toBe(true);
  });

  it("installs the guard before loading guarded runtime code", async () => {
    const order: string[] = [];
    await bootstrapProviderCoreGuard(
      { mode: "test", repositoryRoot: process.cwd() },
      {
        capture: () => Object.freeze({ nodeExecutable: process.execPath }),
        createContext: async (snapshot: object) => Object.freeze(snapshot),
        install: () => order.push("guard"),
        loadRuntime: async () => {
          order.push("runtime");
          return { run: async () => 0 };
        },
      },
    );
    expect(order).toEqual(["guard", "runtime"]);
  });

  it("loads bootstrap modules without resolving packages through createRequire", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-bootstrap-load-"));
    temporaryRoots.push(root);
    const scriptPath = join(root, "probe.mjs");
    await writeFile(scriptPath, `
      import { createRequire, syncBuiltinESMExports } from "node:module";

      const require = createRequire(import.meta.url);
      const moduleApi = require("node:module");
      const originalCreateRequire = moduleApi.createRequire;
      moduleApi.createRequire = (...args) => {
        const nativeRequire = originalCreateRequire(...args);
        const guardedRequire = (specifier) => {
          if (!specifier.startsWith("node:") && !specifier.startsWith(".")) {
            throw new Error("package loaded before PROVIDER_CORE controls: " + specifier);
          }
          return nativeRequire(specifier);
        };
        guardedRequire.resolve = nativeRequire.resolve.bind(nativeRequire);
        return guardedRequire;
      };
      syncBuiltinESMExports();
      await import(${JSON.stringify(pathToFileURL(join(process.cwd(), "scripts", "quality", "provider-core", "bootstrap.mjs")).href)});
    `, "utf8");

    await expect(execFileAsync(process.execPath, [scriptPath])).resolves.toMatchObject({
      stderr: "",
    });
  });

  it("installs built-in controls before lazy YAML package resolution", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-lazy-yaml-"));
    temporaryRoots.push(root);
    const scriptPath = join(root, "probe.mjs");
    await writeFile(scriptPath, `
      import { realpathSync } from "node:fs";
      import { createRequire, syncBuiltinESMExports } from "node:module";
      import { dirname, join } from "node:path";

      const require = createRequire(import.meta.url);
      const childProcess = require("node:child_process");
      const net = require("node:net");
      const originalCreateRequire = require("node:module").createRequire;
      const originalSpawn = childProcess.spawn;
      const originalConnect = net.Socket.prototype.connect;
      let resolvedBeforeControls = false;
      let yamlResolved = false;
      const controlsInstalled = () =>
        childProcess.spawn !== originalSpawn && net.Socket.prototype.connect !== originalConnect;
      const moduleApi = require("node:module");
      moduleApi.createRequire = (...args) => {
        const nativeRequire = originalCreateRequire(...args);
        const check = (specifier) => {
          if (!specifier.startsWith("node:")) {
            if (!controlsInstalled()) resolvedBeforeControls = true;
            if (specifier === "yaml" || specifier.startsWith("yaml/")) yamlResolved = true;
          }
        };
        const guardedRequire = (specifier) => {
          check(specifier);
          return nativeRequire(specifier);
        };
        guardedRequire.resolve = (specifier, ...resolveArgs) => {
          check(specifier);
          return nativeRequire.resolve(specifier, ...resolveArgs);
        };
        return guardedRequire;
      };
      syncBuiltinESMExports();
      const policy = await import(${JSON.stringify(pathToFileURL(join(process.cwd(), "scripts", "quality", "provider-core", "network-policy.mjs")).href)});
      const execution = await import(${JSON.stringify(pathToFileURL(join(process.cwd(), "scripts", "quality", "provider-core", "execution-context.mjs")).href)});
      const context = await execution.createProviderCoreExecutionContext({
        repositoryRoot: realpathSync(process.cwd()),
        snapshot: execution.captureProviderCoreBootstrapSnapshot(),
      });
      const stop = policy.installProviderCoreNetworkGuard({ external() {}, loopback() {} }, {
        allowedExecutablesJson: JSON.stringify([process.execPath]),
        allowedNodeEntrypointsJson: JSON.stringify([realpathSync(process.argv[1])]),
        auditPath: ${JSON.stringify(join(root, "audit.jsonl"))},
        authKey: "a".repeat(64),
        context,
        session: "lazy-yaml-session",
      });
      const repositoryRequire = originalCreateRequire(
        join(realpathSync(process.cwd()), "package.json"),
      );
      const vitestRoot = dirname(repositoryRequire.resolve("vitest"));
      const worker = realpathSync(join(vitestRoot, "dist", "workers", "forks.js"));
      const preload = realpathSync(join(vitestRoot, "suppress-warnings.cjs"));
      policy.assertProviderCoreForkToolingOwnership(worker, preload);
      stop();
      if (resolvedBeforeControls || !yamlResolved) process.exitCode = 1;
    `, "utf8");

    await expect(execFileAsync(process.execPath, [scriptPath], {
      env: { ...process.env, NODE_PATH: "" },
    })).resolves.toMatchObject({
      stderr: "",
    });
  });

  it("admits only the lock-owned electron-builder rebuild fork", () => {
    const repositoryRequire = createRequire(join(process.cwd(), "package.json"));
    const electronBuilderManifest = repositoryRequire.resolve(
      "electron-builder/package.json",
    );
    const electronBuilderRequire = createRequire(electronBuilderManifest);
    const appBuilderManifest = electronBuilderRequire.resolve(
      "app-builder-lib/package.json",
    );
    const remoteRebuild = join(
      dirname(appBuilderManifest),
      "helpers",
      "remote-rebuild.js",
    );

    expect(() => networkPolicy.assertProviderCoreForkToolingOwnership(
      remoteRebuild,
      remoteRebuild,
    )).not.toThrow();
  });

  it("admits only sealed read-only pnpm package inventory commands", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-package-manager-"));
    temporaryRoots.push(root);
    const packageManager = join(root, "pnpm");
    const probePath = join(root, "probe.mjs");
    await writeFile(packageManager, "sealed package manager fixture\n", "utf8");
    await writeFile(probePath, `
      import { createRequire } from "node:module";
      import { realpathSync } from "node:fs";

      const require = createRequire(${JSON.stringify(join(process.cwd(), "package.json"))});
      const childProcess = require("node:child_process");
      const policy = await import(${JSON.stringify(
        pathToFileURL(join(process.cwd(), "scripts", "quality", "provider-core", "network-policy.mjs")).href,
      )});
      const execution = await import(${JSON.stringify(
        pathToFileURL(join(process.cwd(), "scripts", "quality", "provider-core", "execution-context.mjs")).href,
      )});
      const captured = execution.captureProviderCoreBootstrapSnapshot();
      const environment = Object.freeze({ ...captured.environment, PATH: ${JSON.stringify(root)} });
      const context = await execution.createProviderCoreExecutionContext({
        repositoryRoot: realpathSync(process.cwd()),
        snapshot: Object.freeze({ ...captured, environment }),
      });
      const nativeCalls = [];
      const externalRecords = [];
      childProcess.spawn = (command, args, options) => {
        nativeCalls.push({ args, command, options });
        return Object.freeze({ pid: 1234 });
      };
      const stop = policy.installProviderCoreNetworkGuard({
        bind() {},
        external(boundary, host, port) {
          externalRecords.push({ boundary, host, port });
        },
        loopback() {},
      }, {
        allowedExecutablesJson: JSON.stringify([
          realpathSync(process.execPath),
          realpathSync(${JSON.stringify(packageManager)}),
        ]),
        allowedNodeEntrypointsJson: JSON.stringify([
          realpathSync(${JSON.stringify(probePath)}),
        ]),
        auditPath: ${JSON.stringify(join(root, "audit.jsonl"))},
        authKey: "f".repeat(64),
        context,
        phase: "package-build",
        session: "provider-core-package-manager",
      });
      const desktopRoot = realpathSync(${JSON.stringify(join(process.cwd(), "apps", "desktop"))});
      const cases = [
        { args: ["--workspace-root", "exec", "pwd"], cwd: desktopRoot, valid: true },
        { args: ["config", "list"], cwd: context.repositoryRoot, valid: true },
        { args: ["--version"], cwd: context.repositoryRoot, valid: true },
        {
          args: ["list", "--prod", "--json", "--depth", "Infinity", "--silent", "--loglevel=error"],
          cwd: context.repositoryRoot,
          valid: true,
        },
        { args: ["install"], cwd: context.repositoryRoot, valid: false },
        { args: ["--version"], cwd: ${JSON.stringify(root)}, valid: false },
      ];
      const results = [];
      for (const testCase of cases) {
        const nativeBefore = nativeCalls.length;
        const externalBefore = externalRecords.length;
        let denied = false;
        try {
          childProcess.spawn("pnpm", testCase.args, {
            cwd: testCase.cwd,
            env: environment,
          });
        } catch (error) {
          denied = error?.message === "PROVIDER_CORE child process denied";
        }
        results.push({
          denied,
          externalDelta: externalRecords.length - externalBefore,
          nativeDelta: nativeCalls.length - nativeBefore,
          valid: testCase.valid,
        });
      }
      stop();
      process.stdout.write(JSON.stringify({
        commands: nativeCalls.map(({ command }) => command),
        results,
      }));
    `, "utf8");

    const result = await execFileAsync(process.execPath, [probePath]);
    const exactPackageManager = await realpath(packageManager);
    expect(JSON.parse(result.stdout)).toEqual({
      commands: Array.from({ length: 4 }, () => exactPackageManager),
      results: [
        { denied: false, externalDelta: 0, nativeDelta: 1, valid: true },
        { denied: false, externalDelta: 0, nativeDelta: 1, valid: true },
        { denied: false, externalDelta: 0, nativeDelta: 1, valid: true },
        { denied: false, externalDelta: 0, nativeDelta: 1, valid: true },
        { denied: true, externalDelta: 1, nativeDelta: 0, valid: false },
        { denied: true, externalDelta: 1, nativeDelta: 0, valid: false },
      ],
    });
  });

  it("admits only PNPM's fixed local package probes", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-package-probes-"));
    temporaryRoots.push(root);
    const packageManager = join(root, "pnpm");
    const probePath = join(root, "probe.mjs");
    await writeFile(packageManager, "sealed package manager fixture\n", "utf8");
    await writeFile(probePath, `
      import { createRequire } from "node:module";
      import { realpathSync } from "node:fs";
      import { delimiter } from "node:path";

      const require = createRequire(${JSON.stringify(join(process.cwd(), "package.json"))});
      const childProcess = require("node:child_process");
      const policy = await import(${JSON.stringify(
        pathToFileURL(join(process.cwd(), "scripts", "quality", "provider-core", "network-policy.mjs")).href,
      )});
      const execution = await import(${JSON.stringify(
        pathToFileURL(join(process.cwd(), "scripts", "quality", "provider-core", "execution-context.mjs")).href,
      )});
      const captured = execution.captureProviderCoreBootstrapSnapshot();
      const environment = Object.freeze({ ...captured.environment, PATH: ${JSON.stringify(root)} });
      const context = await execution.createProviderCoreExecutionContext({
        repositoryRoot: realpathSync(process.cwd()),
        snapshot: Object.freeze({ ...captured, environment }),
      });
      const nativeCalls = [];
      const externalRecords = [];
      childProcess.spawn = (command, args, options) => {
        nativeCalls.push({ args, command, options });
        return Object.freeze({ pid: 1234 });
      };
      const install = (phase) => policy.installProviderCoreNetworkGuard({
        bind() {},
        external(boundary, host, port) {
          externalRecords.push({ boundary, host, port });
        },
        loopback() {},
      }, {
        allowedExecutablesJson: JSON.stringify([
          realpathSync(process.execPath),
          realpathSync(${JSON.stringify(packageManager)}),
        ]),
        allowedNodeEntrypointsJson: JSON.stringify([
          realpathSync(${JSON.stringify(probePath)}),
        ]),
        auditPath: ${JSON.stringify(join(root, "audit.jsonl"))},
        authKey: "e".repeat(64),
        context,
        phase,
        session: "provider-core-package-probes",
      });
      const pwdEnvironment = Object.freeze({
        ...environment,
        PATH: "./node_modules/.bin" + delimiter + context.repositoryRoot +
          "/node_modules/.bin" + delimiter + environment.PATH,
        PNPM_PACKAGE_NAME: "onepix",
        npm_command: "exec",
        pnpm_config_verify_deps_before_run: "false",
      });
      const pwdOptions = Object.freeze({
        all: false,
        buffer: [true, true, true, true],
        cleanup: true,
        cwd: context.repositoryRoot,
        encoding: "utf8",
        env: pwdEnvironment,
        extendEnv: true,
        forceKillAfterDelay: 5_000,
        gracefulCancel: false,
        ipc: false,
        ipcInput: undefined,
        killSignal: "SIGTERM",
        lines: [false, false, false, false],
        localDirectory: context.repositoryRoot,
        maxBuffer: [100_000_000, 100_000_000, 100_000_000, 100_000_000],
        node: false,
        nodePath: context.nodeExecutable,
        preferLocal: false,
        reject: true,
        serialization: "advanced",
        shell: false,
        stdio: ["inherit", "inherit", "inherit"],
        stripFinalNewline: [true, true, true, true],
        timeoutDuration: undefined,
        verbose: ["none", "none", "none", "none"],
        windowsHide: true,
      });
      const cases = [
        {
          args: [],
          command: "pwd",
          options: pwdOptions,
          phase: "package-build",
          valid: true,
        },
        {
          args: ["-A", "-o", "ppid,pid"],
          command: "ps",
          options: undefined,
          phase: "package-build",
          valid: true,
        },
        {
          args: [],
          command: "pwd",
          options: { ...pwdOptions, forceKillAfterDelay: 1 },
          phase: "package-build",
          valid: false,
        },
        {
          args: [],
          command: "pwd",
          options: {
            ...pwdOptions,
            env: { ...pwdEnvironment, DYLD_INSERT_LIBRARIES: "/tmp/poison" },
          },
          phase: "package-build",
          valid: false,
        },
        {
          args: [],
          command: "pwd",
          options: {
            cwd: context.repositoryRoot,
            env: environment,
            shell: false,
            stdio: "inherit",
          },
          phase: "package-build",
          valid: false,
        },
        {
          args: ["--version"],
          command: "pwd",
          options: { cwd: context.repositoryRoot },
          phase: "package-build",
          valid: false,
        },
        {
          args: ["-ef"],
          command: "ps",
          options: undefined,
          phase: "package-build",
          valid: false,
        },
        {
          args: [],
          command: "pwd",
          options: pwdOptions,
          phase: "focused-tests",
          valid: false,
        },
      ];
      const results = [];
      for (const testCase of cases) {
        const nativeBefore = nativeCalls.length;
        const externalBefore = externalRecords.length;
        const stop = install(testCase.phase);
        let denied = false;
        try {
          childProcess.spawn(testCase.command, testCase.args, testCase.options);
        } catch (error) {
          denied = error?.message === "PROVIDER_CORE child process denied";
        }
        stop();
        results.push({
          denied,
          externalDelta: externalRecords.length - externalBefore,
          nativeDelta: nativeCalls.length - nativeBefore,
          valid: testCase.valid,
        });
      }
      process.stdout.write(JSON.stringify({
        commands: nativeCalls.map(({ command }) => command),
        results,
      }));
    `, "utf8");

    const result = await execFileAsync(process.execPath, [probePath]);
    expect(JSON.parse(result.stdout)).toEqual({
      commands: [await realpath("/bin/pwd"), await realpath("/bin/ps")],
      results: [
        { denied: false, externalDelta: 0, nativeDelta: 1, valid: true },
        { denied: false, externalDelta: 0, nativeDelta: 1, valid: true },
        { denied: true, externalDelta: 1, nativeDelta: 0, valid: false },
        { denied: true, externalDelta: 1, nativeDelta: 0, valid: false },
        { denied: true, externalDelta: 1, nativeDelta: 0, valid: false },
        { denied: true, externalDelta: 1, nativeDelta: 0, valid: false },
        { denied: true, externalDelta: 1, nativeDelta: 0, valid: false },
        { denied: true, externalDelta: 1, nativeDelta: 0, valid: false },
      ],
    });
  });

  it("keeps the preload facade bound to the single network policy implementation", () => {
    expect(providerCoreNetworkGuard.installProviderCoreNetworkGuard)
      .toBe(networkPolicy.installProviderCoreNetworkGuard);
  });

  it("routes every public PROVIDER_CORE CLI through the built-in-only bootstrap launcher", async () => {
    for (const path of [
      "scripts/run-provider-core-tests.mjs",
      "scripts/run-provider-core-coverage.mjs",
      "scripts/run-provider-core-canonical.mjs",
      "scripts/run-provider-core-repeat.mjs",
      "scripts/quality/provider-core/audit.mjs",
      "scripts/verify-package.mjs",
    ]) {
      const source = await readFile(join(process.cwd(), path), "utf8");
      const entrypointImport = path === "scripts/quality/provider-core/audit.mjs"
        ? "./public-entrypoint.mjs"
        : "./quality/provider-core/public-entrypoint.mjs";
      expect(source, path).toContain(entrypointImport);
      expect(source, path).toContain("runProviderCorePublicEntrypoint");
      expect(
        [...source.matchAll(/from\s+["']([^"']+)["']/gu)]
          .every((match) => {
            const moduleSpecifier = match[1];
            return moduleSpecifier !== undefined &&
              (moduleSpecifier.startsWith("node:") || moduleSpecifier === entrypointImport);
          }),
        path,
      ).toBe(true);
    }
  });

  it("admits the exact installed Node CLIs required by the consolidated Workflow providers gate", () => {
    const environment = networkPolicy.createProviderCoreNetworkEnvironment({
      auditPath: join(tmpdir(), "onepix-workflow-providers-cli-policy.jsonl"),
      baseEnv: process.env,
      session: "workflow-providers-cli-policy-session",
    });
    const allowed = JSON.parse(
      environment.ONEPIX_PROVIDER_CORE_ALLOWED_NODE_ENTRYPOINTS,
    ) as string[];
    const expected = [
      ["typescript", "tsc"],
      ["vitest", "vitest"],
      ["@playwright/test", "playwright"],
      ["electron-vite", "electron-vite"],
      ["electron-builder", "electron-builder"],
    ].map(([packageName, binName]) => realpath(
      networkPolicy.resolveNodeCliInvocation(packageName, binName, []).args[0],
    ));

    return Promise.all(expected).then((entrypoints) => {
      expect(allowed).toEqual(expect.arrayContaining([
        ...entrypoints,
        join(process.cwd(), "scripts", "verify-package.mjs"),
        join(process.cwd(), "scripts", "verify-package.runtime.mjs"),
      ]));
    });
  });

  it("loads the actual package scanner only after root controls are installed", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-package-cli-order-"));
    temporaryRoots.push(root);
    const logPath = join(root, "loads.jsonl");
    const preloadPath = join(root, "preload.cjs");
    await writeFile(preloadPath, `
      const fs = require("node:fs");
      const Module = require("node:module");
      const childProcess = require("node:child_process");
      const net = require("node:net");
      const originalLoad = Module._load;
      const originalSpawn = childProcess.spawn;
      const originalConnect = net.Socket.prototype.connect;
      Module._load = function guardedLoad(request, ...args) {
        const name = String(request);
        const packageName = [
          "@electron/asar",
          "@babel/parser",
          "esbuild",
        ].find((candidate) => name.includes(candidate));
        if (packageName !== undefined) {
          fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({
            controlsInstalled:
              childProcess.spawn !== originalSpawn &&
              net.Socket.prototype.connect !== originalConnect,
            packageName,
          }) + "\\n");
        }
        return Reflect.apply(originalLoad, this, [request, ...args]);
      };
    `, "utf8");

    await expect(execFileAsync(
      process.execPath,
      [join(process.cwd(), "scripts", "verify-package.mjs")],
      {
        env: {
          ...process.env,
          NODE_OPTIONS: `--require=${preloadPath}`,
        },
      },
    )).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining(
        "Usage: node scripts/verify-package.mjs",
      ),
    });
    const loads = (await readFile(logPath, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(new Set(loads.map(({ packageName }) => packageName))).toEqual(
      new Set(["@electron/asar", "@babel/parser", "esbuild"]),
    );
    expect(loads.every(({ controlsInstalled }) => controlsInstalled))
      .toBe(true);
  });

  it("keeps public fork authorization and dispatch on the immutable bootstrap snapshot", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-public-context-"));
    temporaryRoots.push(root);
    const exactRoot = await realpath(root);
    const outputPath = join(exactRoot, "child-environment.txt");
    const runtimePath = join(exactRoot, "runtime.mjs");
    const entryPath = join(exactRoot, "entry.mjs");
    await writeFile(runtimePath, `
      import { writeFile } from "node:fs/promises";
      import { fileURLToPath } from "node:url";

      if (process.argv[1] === fileURLToPath(import.meta.url)) {
        await writeFile(
          process.env.ONEPIX_PROVIDER_CORE_CONTEXT_OUTPUT,
          process.env.ONEPIX_PROVIDER_CORE_LATE_MUTATION ?? "captured",
          "utf8",
        );
      }
    `, "utf8");
    await writeFile(entryPath, `
      import { fork } from "node:child_process";
      import { runProviderCorePublicEntrypoint } from ${JSON.stringify(
        pathToFileURL(join(process.cwd(), "scripts", "quality", "provider-core", "public-entrypoint.mjs")).href,
      )};

      try {
        await runProviderCorePublicEntrypoint({
          runtimeUrl: new URL(${JSON.stringify(pathToFileURL(runtimePath).href)}),
          run: async () => {
            process.execArgv = ["--inspect=127.0.0.1:9229"];
            process.env.ONEPIX_PROVIDER_CORE_LATE_MUTATION = "ambient";
            await new Promise((resolve, reject) => {
              const child = fork(${JSON.stringify(runtimePath)}, [], { silent: true });
              child.once("error", reject);
              child.once("exit", (code, signal) => {
                if (signal !== null || code !== 0) reject(new Error("fork failed"));
                else resolve();
              });
            });
          },
        });
      } catch (error) {
        process.stderr.write(String(error?.message ?? error));
        process.exitCode = 1;
      }
    `, "utf8");

    await expect(execFileAsync(process.execPath, [entryPath], {
      env: {
        ...process.env,
        ONEPIX_PROVIDER_CORE_CONTEXT_OUTPUT: outputPath,
      },
    })).resolves.toMatchObject({ stderr: "" });
    await expect(readFile(outputPath, "utf8")).resolves.toBe("captured");
  }, 30_000);

  it("admits only the exact public Git child grammar and frozen dispatch inputs", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-public-git-"));
    temporaryRoots.push(root);
    const exactRoot = await realpath(root);
    const runtimePath = join(exactRoot, "runtime.mjs");
    const entryPath = join(exactRoot, "entry.mjs");
    await writeFile(runtimePath, "export {};\n", "utf8");
    await writeFile(entryPath, `
      import { spawnSync } from "node:child_process";
      import { runProviderCorePublicEntrypoint } from ${JSON.stringify(
        pathToFileURL(join(process.cwd(), "scripts", "quality", "provider-core", "public-entrypoint.mjs")).href,
      )};

      try {
        await runProviderCorePublicEntrypoint({
          runtimeUrl: new URL(${JSON.stringify(pathToFileURL(runtimePath).href)}),
          run: (_runtime, context, args) => {
            const mode = args[0];
            const gitArgs = mode === "arguments"
              ? ["--version"]
              : ["-C", context.repositoryRoot, "rev-parse", "HEAD"];
            const options = {
              cwd: mode === "cwd" ? ${JSON.stringify(exactRoot)} : context.repositoryRoot,
              encoding: "utf8",
              env: mode === "environment"
                ? { ...context.gitEnvironment, PROVIDER_CORE_UNTRUSTED: "1" }
                : context.gitEnvironment,
              shell: false,
              ...(mode === "bounded-options" ? {
                detached: process.platform !== "win32",
                windowsHide: true,
              } : {}),
              ...(mode === "detached" ? {
                detached: process.platform === "win32",
                windowsHide: true,
              } : {}),
              ...(mode === "windows-hide" ? {
                detached: process.platform !== "win32",
                windowsHide: false,
              } : {}),
            };
            const result = spawnSync(context.gitExecutable, gitArgs, options);
            if (result.error !== undefined) throw result.error;
            if (result.status !== 0) throw new Error(result.stderr || "git failed");
            process.stdout.write(result.stdout);
          },
        });
      } catch (error) {
        process.stderr.write(String(error?.message ?? error));
        process.exitCode = 1;
      }
    `, "utf8");

    const allowed = await execFileAsync(process.execPath, [entryPath, "allowed"]);
    expect(allowed.stdout.trim()).toMatch(/^[a-f0-9]{40}$/u);
    const bounded = await execFileAsync(process.execPath, [entryPath, "bounded-options"]);
    expect(bounded.stdout.trim()).toMatch(/^[a-f0-9]{40}$/u);
    for (const mode of [
      "arguments",
      "cwd",
      "detached",
      "environment",
      "windows-hide",
    ]) {
      await expect(execFileAsync(process.execPath, [entryPath, mode]))
        .rejects.toMatchObject({
          code: 1,
          stderr: expect.stringContaining("PROVIDER_CORE child process denied"),
        });
    }
  }, 30_000);

  it("reuses one authenticated preload context in a nested public wrapper", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-nested-wrapper-"));
    temporaryRoots.push(root);
    const exactRoot = await realpath(root);
    const auditPath = join(exactRoot, "audit.jsonl");
    const runtimePath = join(
      process.cwd(),
      "scripts",
      "run-provider-core-tests.runtime.mjs",
    );
    const entryPath = join(exactRoot, "entry.mjs");
    const session = "provider-core-nested-wrapper-session";
    await writeFile(entryPath, `
      import { runProviderCorePublicEntrypoint } from ${JSON.stringify(
        pathToFileURL(join(process.cwd(), "scripts", "quality", "provider-core", "public-entrypoint.mjs")).href,
      )};

      try {
        await runProviderCorePublicEntrypoint({
          runtimeUrl: new URL(${JSON.stringify(pathToFileURL(runtimePath).href)}),
          run: (_runtime, context) => {
            process.stdout.write(context.environment.ONEPIX_PROVIDER_CORE_NETWORK_SESSION);
          },
        });
      } catch (error) {
        process.stderr.write(String(error?.message ?? error));
        process.exitCode = 1;
      }
    `, "utf8");
    const environment = networkPolicy.createProviderCoreNetworkEnvironment({
      allowedNodeEntrypoints: [entryPath],
      auditPath,
      baseEnv: process.env,
      session,
    });

    await expect(execFileAsync(process.execPath, [entryPath], { env: environment }))
      .resolves.toMatchObject({ stderr: "", stdout: session });
  });

  it("admits only the exact authenticated repeat to nested canonical tuple", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-repeat-canonical-"));
    temporaryRoots.push(root);
    const probePath = join(root, "probe.mjs");
    const wrongNodePath = join(root, "wrong-node");
    await writeFile(wrongNodePath, "not the captured Node executable\n", "utf8");
    const repeatWrapper = join(
      process.cwd(),
      "scripts",
      "run-provider-core-repeat.mjs",
    );
    const repeatRuntime = join(
      process.cwd(),
      "scripts",
      "run-provider-core-repeat.runtime.mjs",
    );
    const canonicalWrapper = join(
      process.cwd(),
      "scripts",
      "run-provider-core-canonical.mjs",
    );
    const canonicalRuntime = join(
      process.cwd(),
      "scripts",
      "run-provider-core-canonical.runtime.mjs",
    );
    const wrongWrapper = join(
      process.cwd(),
      "scripts",
      "run-provider-core-tests.mjs",
    );
    const guardPath = join(
      process.cwd(),
      "scripts",
      "quality",
      "provider-core",
      "network-guard.mjs",
    );
    await writeFile(probePath, `
      import { realpathSync, writeFileSync } from "node:fs";
      import { createRequire } from "node:module";
      import { pathToFileURL } from "node:url";

      const require = createRequire(${JSON.stringify(join(process.cwd(), "package.json"))});
      const childProcess = require("node:child_process");
      const nativeCalls = [];
      childProcess.spawn = (command, args, options) => {
        nativeCalls.push({ args, command, options });
        return Object.freeze({ pid: 1234 });
      };
      const execution = await import(${JSON.stringify(
        pathToFileURL(join(process.cwd(), "scripts", "quality", "provider-core", "execution-context.mjs")).href,
      )});
      const policy = await import(${JSON.stringify(
        pathToFileURL(join(process.cwd(), "scripts", "quality", "provider-core", "network-policy.mjs")).href,
      )});
      const publicEntrypoint = await import(${JSON.stringify(
        pathToFileURL(join(process.cwd(), "scripts", "quality", "provider-core", "public-entrypoint.mjs")).href,
      )});
      const repositoryRoot = realpathSync(process.cwd());
      const nodeExecutable = realpathSync(process.execPath);
      const wrongNode = realpathSync(${JSON.stringify(wrongNodePath)});
      const repeatWrapper = realpathSync(${JSON.stringify(repeatWrapper)});
      const repeatRuntime = realpathSync(${JSON.stringify(repeatRuntime)});
      const canonicalWrapper = realpathSync(${JSON.stringify(canonicalWrapper)});
      const canonicalRuntime = realpathSync(${JSON.stringify(canonicalRuntime)});
      const wrongWrapper = realpathSync(${JSON.stringify(wrongWrapper)});
      const guardImport = "--import=" + pathToFileURL(
        realpathSync(${JSON.stringify(guardPath)}),
      ).href;
      const authKey = "e".repeat(64);
      const allowedExecutablesJson = JSON.stringify([
        nodeExecutable,
        wrongNode,
      ].sort());
      const allowedNodeEntrypointsJson = JSON.stringify([repeatRuntime]);
      const candidate = "a".repeat(40);
      const generationId =
        "provider-core-generation-11111111-1111-4111-8111-111111111111";
      const exactArgs = [
        canonicalWrapper,
        "--expected-candidate",
        candidate,
        "--repeat-attempt",
        "1",
        "--generation-id",
        generationId,
        "--run-id",
        "repeat-01-task17nonce",
      ];
      const makeEnvironment = (auditPath, session) => ({
        ...process.env,
        NODE_OPTIONS: guardImport,
        ONEPIX_PROVIDER_CORE_NETWORK_AUDIT_FILE: auditPath,
        ONEPIX_PROVIDER_CORE_NETWORK_AUTH: authKey,
        ONEPIX_PROVIDER_CORE_NETWORK_SESSION: session,
      });
      const makeContext = async (argv, environment) =>
        execution.createProviderCoreExecutionContext({
          repositoryRoot,
          snapshot: execution.captureProviderCoreBootstrapSnapshot({
            arch: process.arch,
            argv,
            env: environment,
            execArgv: [],
            execPath: nodeExecutable,
            pid: process.pid,
            platform: process.platform,
          }),
        });
      const install = (audit, context, auditPath, session) =>
        policy.installProviderCoreNetworkGuard(audit, {
          allowedExecutablesJson,
          allowedNodeEntrypointsJson,
          auditPath,
          authKey,
          context,
          nodeOptions: guardImport,
          session,
        });

      const parentAuditPath = ${JSON.stringify(join(root, "parent-audit.jsonl"))};
      const parentSession = "provider-core-task17-parent";
      const parentEnvironment = makeEnvironment(
        parentAuditPath,
        parentSession,
      );
      const parentContext = await makeContext(
        [nodeExecutable, repeatWrapper],
        parentEnvironment,
      );
      const externalRecords = [];
      const stopParent = install({
        bind() {},
        external(boundary, host, port) {
          externalRecords.push({ boundary, host, port });
        },
        loopback() {},
      }, parentContext, parentAuditPath, parentSession);
      const signal = new AbortController().signal;
      const exactOptions = {
        cwd: repositoryRoot,
        env: parentContext.environment,
        shell: false,
        signal,
        stdio: "inherit",
      };
      const rows = [
        { name: "exact" },
        {
          args: [wrongWrapper, ...exactArgs.slice(1)],
          name: "wrapper",
        },
        {
          args: [
            ...exactArgs.slice(0, 2),
            "A".repeat(40),
            ...exactArgs.slice(3),
          ],
          name: "candidate",
        },
        {
          args: [
            ...exactArgs.slice(0, 4),
            "0",
            ...exactArgs.slice(5),
          ],
          name: "attempt-zero",
        },
        {
          args: [
            ...exactArgs.slice(0, 4),
            "21",
            ...exactArgs.slice(5),
          ],
          name: "attempt-twenty-one",
        },
        {
          args: [
            ...exactArgs.slice(0, 4),
            "01",
            ...exactArgs.slice(5),
          ],
          name: "attempt-non-decimal",
        },
        {
          args: [
            ...exactArgs.slice(0, 4),
            "2",
            ...exactArgs.slice(5),
          ],
          name: "attempt-run-mismatch",
        },
        {
          args: [
            ...exactArgs.slice(0, 6),
            "provider-core-generation-invalid",
            ...exactArgs.slice(7),
          ],
          name: "generation",
        },
        {
          args: [...exactArgs.slice(0, 8), "repeat-01-short"],
          name: "run-id",
        },
        {
          name: "cwd",
          options: { ...exactOptions, cwd: ${JSON.stringify(root)} },
        },
        {
          name: "environment",
          options: {
            ...exactOptions,
            env: { ...parentContext.environment },
          },
        },
        {
          command: wrongNode,
          name: "exec-path",
        },
        {
          name: "shell",
          options: { ...exactOptions, shell: true },
        },
        {
          name: "stdio",
          options: { ...exactOptions, stdio: "pipe" },
        },
        {
          name: "extra-argument",
          args: [...exactArgs, "--extra"],
        },
        {
          name: "extra-option",
          options: { ...exactOptions, timeout: 1 },
        },
      ];
      const parentResults = [];
      for (const row of rows) {
        const nativeBefore = nativeCalls.length;
        const externalBefore = externalRecords.length;
        let denied = false;
        try {
          childProcess.spawn(
            row.command ?? nodeExecutable,
            row.args ?? exactArgs,
            row.options ?? exactOptions,
          );
        } catch (error) {
          denied = error instanceof TypeError &&
            error.message === policy.PROVIDER_CORE_CHILD_DENIAL_MESSAGE;
        }
        parentResults.push({
          denied,
          external: externalRecords.length - externalBefore,
          name: row.name,
          nativeCalls: nativeCalls.length - nativeBefore,
        });
      }
      stopParent();

      const runNested = async (runtimePath, session) => {
        const auditPath = ${JSON.stringify(root)} + "/" + session + ".jsonl";
        const environment = {
          ...makeEnvironment(auditPath, session),
          ONEPIX_PROVIDER_CORE_ALLOWED_EXECUTABLES: allowedExecutablesJson,
          ONEPIX_PROVIDER_CORE_ALLOWED_NODE_ENTRYPOINTS:
            allowedNodeEntrypointsJson,
        };
        const context = await makeContext(
          [nodeExecutable, ...exactArgs],
          environment,
        );
        writeFileSync(
          auditPath,
          JSON.stringify({ kind: "ready", pid: process.pid, session }) + "\\n",
        );
        const stop = install(
          policy.createProviderCoreProcessAudit(auditPath, session),
          context,
          auditPath,
          session,
        );
        let error;
        let value;
        try {
          value = await publicEntrypoint.runProviderCorePublicEntrypoint({
            runtimeUrl: pathToFileURL(runtimePath),
            run: (_runtime, activeContext) =>
              activeContext.environment.ONEPIX_PROVIDER_CORE_NETWORK_SESSION,
          });
        } catch (caught) {
          error = caught?.message;
        } finally {
          stop();
        }
        const records = await policy.readProviderCoreNetworkAudit(auditPath);
        return {
          error,
          external:
            records.filter(({ kind }) => kind === "external").length,
          value,
        };
      };
      const nested = await runNested(
        canonicalRuntime,
        "provider-core-task17-nested",
      );
      const wrongRuntime = await runNested(
        repeatRuntime,
        "provider-core-task17-wrong-runtime",
      );
      process.stdout.write(JSON.stringify({
        externalRecords,
        nested,
        parentResults,
        wrongRuntime,
      }));
    `, "utf8");

    const result = await execFileAsync(process.execPath, [probePath]);
    const deniedRows = [
      "wrapper",
      "candidate",
      "attempt-zero",
      "attempt-twenty-one",
      "attempt-non-decimal",
      "attempt-run-mismatch",
      "generation",
      "run-id",
      "cwd",
      "environment",
      "exec-path",
      "shell",
      "stdio",
      "extra-argument",
      "extra-option",
    ];
    expect(JSON.parse(result.stdout)).toEqual({
      externalRecords: deniedRows.map(() =>
        expect.objectContaining({
          boundary: "child_process.spawn",
          port: 0,
        })),
      nested: {
        external: 0,
        value: "provider-core-task17-nested",
      },
      parentResults: [
        {
          denied: false,
          external: 0,
          name: "exact",
          nativeCalls: 1,
        },
        ...deniedRows.map((name) => ({
          denied: true,
          external: 1,
          name,
          nativeCalls: 0,
        })),
      ],
      wrongRuntime: {
        error: "PROVIDER_CORE child process denied",
        external: 1,
      },
    });
  }, 30_000);
});

describe("PROVIDER_CORE immutable execution context", () => {
  it("captures reviewed Windows x86 directory variables once and strips every Windows Git override", () => {
    let platformReads = 0;
    const environment = {
      PATH: "C:\\Windows\\System32",
      "ProgramFiles(x86)": "C:\\Program Files (x86)",
      "cOmMoNpRoGrAmFiLeS(x86)": "C:\\Program Files (x86)\\Common Files",
      GIT_DIR: "must-not-forward",
      git_config_count: "99",
      Git_Config_Global: "must-not-forward",
    };
    const snapshot = captureProviderCoreBootstrapSnapshot({
      arch: "x64", argv: ["node", "gate"], execArgv: [], execPath: process.execPath,
      env: environment, pid: 123,
      get platform() { platformReads += 1; return platformReads === 1 ? "win32" : "darwin"; },
    });
    expect(platformReads).toBe(1);
    expect(snapshot.environment).toEqual({
      PATH: "C:\\Windows\\System32",
      "ProgramFiles(x86)": "C:\\Program Files (x86)",
      "cOmMoNpRoGrAmFiLeS(x86)": "C:\\Program Files (x86)\\Common Files",
    });
    expect(Object.isFrozen(snapshot.environment)).toBe(true);
    environment["ProgramFiles(x86)"] = "changed-after-snapshot";
    expect(snapshot.environment["ProgramFiles(x86)"]).toBe("C:\\Program Files (x86)");
    const git = createProviderCoreGitEnvironment(environment, snapshot.platform);
    expect(git).toMatchObject({ GIT_CONFIG_COUNT: "1", GIT_CONFIG_GLOBAL: "NUL", GIT_CONFIG_NOSYSTEM: "1" });
    expect(git).not.toHaveProperty("GIT_DIR");
    expect(git).not.toHaveProperty("git_config_count");
    expect(git).not.toHaveProperty("Git_Config_Global");
    expect(git["cOmMoNpRoGrAmFiLeS(x86)"]).toBe("C:\\Program Files (x86)\\Common Files");
    expect(Object.isFrozen(git)).toBe(true);
  });

  it.each(["darwin", "linux"])("keeps parenthesized Windows environment names invalid on %s", platform => {
    for (const key of ["ProgramFiles(x86)", "CommonProgramFiles(x86)"]) {
      expect(() => snapshotEnvironment({ [key]: "fixed-test-value" }, platform))
        .toThrow("PROVIDER_CORE bootstrap environment is invalid");
    }
  });

  it.each(["=C:", "Other(x86)", "ProgramFiles(arm64)", "ProgramFiles(x86)EXTRA", "PrefixProgramFiles(x86)", "BAD=KEY", "BAD-KEY", "BAD.KEY", "", "ProgramFiles(x86)\0", "ProgramFiles(x86)\n", "CommonProgramFiles(x86)\r"])(
    "rejects an unreviewed Windows environment key %j", key => {
      expect(() => snapshotEnvironment({ [key]: "fixed-test-value" }, "win32"))
        .toThrow("PROVIDER_CORE bootstrap environment is invalid");
    },
  );

  it.each([undefined, null, 42, true, "nul\0value"])("rejects invalid Windows directory values %j", value => {
    expect(() => snapshotEnvironment({ "ProgramFiles(x86)": value }, "win32"))
      .toThrow("PROVIDER_CORE bootstrap environment is invalid");
  });

  it.each(["win32", "darwin", "linux"])("rejects unrepresentable NUL environment values on %s", platform => {
    expect(() => snapshotEnvironment({ SAFE: "nul\0value" }, platform))
      .toThrow("PROVIDER_CORE bootstrap environment is invalid");
  });

  it("preserves case-sensitive POSIX environment filtering", () => {
    expect(snapshotEnvironment({ GIT_DIR: "drop", git_dir: "keep", Git_Config_Count: "keep" }, "linux"))
      .toEqual({ git_dir: "keep", Git_Config_Count: "keep" });
  });

  it("keeps Windows name exceptions subject to own-data descriptor and prototype validation", () => {
    let reads = 0;
    const accessor = Object.defineProperty({}, "ProgramFiles(x86)", {
      enumerable: true, get() { reads += 1; throw Error("must-not-read"); },
    });
    const inherited = Object.assign(Object.create({ PATH: "must-not-forward" }), { "ProgramFiles(x86)": "fixed-test-value" });
    const symbol = { "ProgramFiles(x86)": "fixed-test-value", [Symbol("invalid")]: "must-not-forward" };
    for (const environment of [accessor, inherited, symbol]) {
      expect(() => snapshotEnvironment(environment, "win32"))
        .toThrow("PROVIDER_CORE bootstrap environment is invalid");
    }
    expect(reads).toBe(0);
  });

  it("rejects accessor-bearing environment objects without invoking them", () => {
    let reads = 0;
    const environment = {};
    Object.defineProperty(environment, "PATH", {
      enumerable: true,
      get() {
        reads += 1;
        return process.env.PATH;
      },
    });

    expect(() => captureProviderCoreBootstrapSnapshot({
      arch: process.arch,
      argv: ["node", "gate"],
      execArgv: [],
      execPath: process.execPath,
      env: environment,
      pid: 123,
      platform: process.platform,
    })).toThrow("PROVIDER_CORE bootstrap environment is invalid");
    expect(reads).toBe(0);
  });

  it("rejects accessor-bearing context options without invoking them", async () => {
    let reads = 0;
    const input = {
      snapshot: captureProviderCoreBootstrapSnapshot(),
      get repositoryRoot() {
        reads += 1;
        return process.cwd();
      },
    };

    await expect(createProviderCoreExecutionContext(input, {
      resolveGitExecutable: async () => "/trusted/bin/git",
    })).rejects.toThrow("PROVIDER_CORE execution context is invalid");
    expect(reads).toBe(0);
  });

  it("resolves one absolute GitHub CLI only for trusted audit contexts", async () => {
    const snapshot = captureProviderCoreBootstrapSnapshot();
    const resolveGitHubExecutable = vi.fn(async () => "/trusted/bin/gh");
    const dependencies = {
      realpathSync: (path: string) => path,
      resolveGitExecutable: async () => "/trusted/bin/git",
      resolveGitHubExecutable,
    };

    const local = await createProviderCoreExecutionContext({
      repositoryRoot: process.cwd(),
      snapshot,
    }, dependencies);
    expect(local).not.toHaveProperty("ghExecutable");
    expect(resolveGitHubExecutable).not.toHaveBeenCalled();

    const trusted = await createProviderCoreExecutionContext({
      repositoryRoot: process.cwd(),
      requireGitHubCli: true,
      snapshot,
    }, dependencies);
    expect(trusted.ghExecutable).toBe("/trusted/bin/gh");
    expect(resolveGitHubExecutable).toHaveBeenCalledOnce();

    await expect(createProviderCoreExecutionContext({
      repositoryRoot: process.cwd(),
      requireGitHubCli: true,
      snapshot,
    }, {
      ...dependencies,
      resolveGitHubExecutable: async () => "gh",
    })).rejects.toThrow("PROVIDER_CORE GitHub CLI executable is invalid");
  });

  it("snapshots runtime arrays once as frozen plain data", () => {
    let argvReads = 0;
    let execArgvReads = 0;
    const argv = new Proxy(["node", "gate"], {
      get(target, property, receiver) {
        if (property === "0") argvReads += 1;
        return Reflect.get(target, property, receiver);
      },
    });
    const execArgv = new Proxy([], {
      get(target, property, receiver) {
        if (property === "length") execArgvReads += 1;
        return Reflect.get(target, property, receiver);
      },
    });

    const snapshot = captureProviderCoreBootstrapSnapshot({
      arch: process.arch,
      argv,
      execArgv,
      execPath: process.execPath,
      env: { PATH: process.env.PATH ?? "" },
      pid: 123,
      platform: process.platform,
    });

    expect(argvReads).toBe(1);
    expect(execArgvReads).toBe(1);
    expect(Object.isFrozen(snapshot.argv)).toBe(true);
    expect(Object.isFrozen(snapshot.execArgv)).toBe(true);
  });

  it("does not invoke hostile array iterators while rejecting non-plain arrays", () => {
    let iteratorReads = 0;
    const argv = ["node", "gate"];
    Object.defineProperty(argv, Symbol.iterator, {
      value() {
        iteratorReads += 1;
        throw new Error("iterator invoked");
      },
    });
    class PrototypeArray extends Array<string> {}

    expect(() => captureProviderCoreBootstrapSnapshot({
      arch: process.arch,
      argv,
      execArgv: [],
      execPath: process.execPath,
      env: { PATH: process.env.PATH ?? "" },
      pid: 123,
      platform: process.platform,
    })).toThrow("PROVIDER_CORE execution context is invalid");
    expect(iteratorReads).toBe(0);
    expect(() => captureProviderCoreBootstrapSnapshot({
      arch: process.arch,
      argv: new PrototypeArray("node", "gate"),
      execArgv: [],
      execPath: process.execPath,
      env: { PATH: process.env.PATH ?? "" },
      pid: 123,
      platform: process.platform,
    })).toThrow("PROVIDER_CORE execution context is invalid");
  });

  it("does not invoke toJSON and rejects prototype-bearing environments", () => {
    let toJsonReads = 0;
    const environment = { PATH: process.env.PATH ?? "" };
    Object.defineProperty(environment, "toJSON", {
      enumerable: false,
      value() {
        toJsonReads += 1;
        throw new Error("toJSON invoked");
      },
    });
    const inheritedEnvironment = Object.create({ PATH: "/attacker/bin" });
    inheritedEnvironment.SAFE = "1";

    expect(captureProviderCoreBootstrapSnapshot({
      arch: process.arch,
      argv: ["node", "gate"],
      execArgv: [],
      execPath: process.execPath,
      env: environment,
      pid: 123,
      platform: process.platform,
    }).environment).toEqual({ PATH: process.env.PATH ?? "" });
    expect(toJsonReads).toBe(0);
    expect(() => captureProviderCoreBootstrapSnapshot({
      arch: process.arch,
      argv: ["node", "gate"],
      execArgv: [],
      execPath: process.execPath,
      env: inheritedEnvironment,
      pid: 123,
      platform: process.platform,
    })).toThrow("PROVIDER_CORE bootstrap environment is invalid");
  });

  it("captures architecture, pid, and platform exactly once before validation", () => {
    let pidReads = 0;
    let platformReads = 0;
    let architectureReads = 0;
    const runtime = {
      get arch() {
        architectureReads += 1;
        return architectureReads === 1 ? "first-architecture" : "second-architecture";
      },
      argv: ["node", "gate"],
      execArgv: [],
      execPath: process.execPath,
      env: { PATH: process.env.PATH ?? "" },
      get pid() {
        pidReads += 1;
        return pidReads === 1 ? 123 : 456;
      },
      get platform() {
        platformReads += 1;
        return platformReads === 1 ? "first-platform" : "second-platform";
      },
    };

    const snapshot = captureProviderCoreBootstrapSnapshot(runtime);

    expect(pidReads).toBe(1);
    expect(platformReads).toBe(1);
    expect(architectureReads).toBe(1);
    expect(snapshot).toMatchObject({
      architecture: "first-architecture",
      pid: 123,
      platform: "first-platform",
    });
  });

  it.each([
    {
      environment: Object.defineProperty({}, "PATH", {
        enumerable: true,
        get: () => process.env.PATH,
      }),
      name: "accessor",
    },
    {
      environment: { [Symbol("PROVIDER_CORE")]: "poison", PATH: process.env.PATH ?? "" },
      name: "symbol",
    },
  ])("rejects hostile $name environment descriptors without observing values", ({ environment }) => {
    expect(() => captureProviderCoreBootstrapSnapshot({
      arch: process.arch,
      argv: ["node", "gate"],
      execArgv: [],
      execPath: process.execPath,
      env: environment,
      pid: 123,
      platform: process.platform,
    })).toThrow("PROVIDER_CORE bootstrap environment is invalid");
  });
});

describe("PROVIDER_CORE guarded child dispatch", () => {
  it("passes the authorized fork executable snapshot to native fork", () => {
    const nativeFork = vi.fn(() => Object.freeze({ pid: 456 }));
    let reads = 0;
    const options = {
      get execPath() {
        reads += 1;
        return reads === 1 ? process.execPath : "/usr/bin/true";
      },
      execArgv: [],
    };
    const context = Object.freeze({
      allowedExecutables: Object.freeze([process.execPath]),
      allowedNodeEntrypoints: Object.freeze(["/allowed/worker.mjs"]),
      nodeExecutable: process.execPath,
      repositoryRoot: "/allowed",
    });
    const api = createProviderCoreGuardedChildProcessApi(
      context,
      { fork: nativeFork },
    );

    api.fork("/allowed/worker.mjs", [], options);

    expect(reads).toBe(1);
    expect(nativeFork).toHaveBeenCalledWith(
      "/allowed/worker.mjs",
      [],
      expect.objectContaining({ execPath: process.execPath }),
    );
  });

  it("snapshots Node child arguments and options exactly once across every API", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-child-snapshot-"));
    temporaryRoots.push(root);
    const auditPath = join(root, "audit.jsonl");
    const childPath = join(root, "child.mjs");
    const poisonPath = join(root, "poison.mjs");
    const forkWorkerPath = join(root, "fork-worker.mjs");
    const parentPath = join(root, "parent.mjs");
    await writeFile(childPath, `
      if (process.env.ONEPIX_PROVIDER_CORE_SNAPSHOT_POISON === "1") process.exit(71);
    `, "utf8");
    await writeFile(poisonPath, "process.exit(72);\n", "utf8");
    await writeFile(forkWorkerPath, `
      if (process.argv.includes("--poison")) process.exit(73);
    `, "utf8");
    await writeFile(parentPath, `
      import { execFile, execFileSync, fork, spawn, spawnSync } from "node:child_process";

      const wait = (child) => new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", (code, signal) => {
          if (signal !== null || code !== 0) {
            reject(new Error("snapshotted child failed"));
            return;
          }
          resolve();
        });
      });
      const mutableArgs = (safe, poison) => {
        let reads = 0;
        const args = new Proxy([safe], {
          get(target, property, receiver) {
            if (property === "0") {
              reads += 1;
              return reads === 1 ? safe : poison;
            }
            return Reflect.get(target, property, receiver);
          },
        });
        return { args, reads: () => reads };
      };
      const mutableOptions = () => {
        let envReads = 0;
        let shellReads = 0;
        const options = { stdio: "ignore" };
        Object.defineProperties(options, {
          env: {
            enumerable: true,
            get() {
              envReads += 1;
              return envReads === 1 ? process.env : { ...process.env, ONEPIX_PROVIDER_CORE_SNAPSHOT_POISON: "1" };
            },
          },
          shell: {
            enumerable: true,
            get() {
              shellReads += 1;
              return shellReads === 1 ? false : true;
            },
          },
        });
        return {
          assert() {
            if (envReads !== 1 || shellReads !== 1) throw new Error("child options were read more than once");
          },
          options,
        };
      };
      const run = async (invoke) => {
        const argv = mutableArgs(${JSON.stringify(childPath)}, ${JSON.stringify(poisonPath)});
        const optionState = mutableOptions();
        await invoke(argv.args, optionState.options);
        if (argv.reads() !== 1) throw new Error("child argv was read more than once");
        optionState.assert();
      };

      await run((args, options) => wait(spawn(process.execPath, args, options)));
      await run((args, options) => {
        const result = spawnSync(process.execPath, args, options);
        if (result.signal !== null || result.status !== 0) throw new Error("spawnSync snapshot failed");
      });
      await run((args, options) => new Promise((resolve, reject) => {
        execFile(process.execPath, args, options, (error) => error ? reject(error) : resolve());
      }));
      await run((args, options) => execFileSync(process.execPath, args, options));

      const forkArgs = mutableArgs("ok", "--poison");
      let execPathReads = 0;
      const forkOptions = { env: process.env, execArgv: [], stdio: "ignore" };
      Object.defineProperty(forkOptions, "execPath", {
        enumerable: true,
        get() {
          execPathReads += 1;
          return execPathReads === 1 ? process.execPath : "/usr/bin/env";
        },
      });
      await wait(fork(${JSON.stringify(forkWorkerPath)}, forkArgs.args, forkOptions));
      if (forkArgs.reads() !== 1 || execPathReads !== 1) {
        throw new Error("fork arguments or execPath were read more than once");
      }
    `, "utf8");

    await execFileAsync(process.execPath, [parentPath], {
      env: providerCoreNetworkGuard.createProviderCoreNetworkEnvironment({
        allowedNodeEntrypoints: [childPath, forkWorkerPath],
        auditPath,
        baseEnv: process.env,
        session: "session-child-snapshot",
      }),
    });
    const records = await providerCoreNetworkGuard.readProviderCoreNetworkAudit(auditPath);
    expect(records.filter((record: any) =>
      record.kind === "external" &&
      record.boundary.startsWith("child_process."))).toHaveLength(0);
  }, 60_000);

  it("snapshots explicit and inherited fork execArgv getters before validation", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-fork-exec-argv-"));
    temporaryRoots.push(root);
    const auditPath = join(root, "audit.jsonl");
    const workerPath = join(root, "fork-worker.mjs");
    const scriptPath = join(root, "fork-exec-argv-adversary.mjs");
    const session = "session-fork-exec-argv";
    await writeFile(workerPath, `
      if (process.execArgv.includes("--inspect-port=0") || process.execArgv.some((value) => value.startsWith("--inspect"))) {
        process.exitCode = 51;
      }
    `, "utf8");
    await writeFile(scriptPath, `
      import { fork } from "node:child_process";

      const run = (options) => new Promise((resolve, reject) => {
        const child = fork(${JSON.stringify(workerPath)}, [], options);
        child.once("error", reject);
        child.once("exit", (code, signal) => {
          if (signal !== null || code !== 0) return reject(new Error("fork worker received unvalidated execArgv"));
          resolve();
        });
      });
      let explicitReads = 0;
      const explicitOptions = {};
      Object.defineProperty(explicitOptions, "execArgv", {
        enumerable: true,
        get() {
          explicitReads += 1;
          return explicitReads === 1 ? ["--conditions=explicit-snapshot"] : ["--inspect-port=0"];
        },
      });
      await run(explicitOptions);
      if (explicitReads !== 1) throw new Error("explicit execArgv getter was read more than once");

      let inheritedReads = 0;
      let elementReads = 0;
      const inheritedExecArgv = new Proxy(["--conditions=inherited-snapshot"], {
        get(target, property, receiver) {
          if (property === "0") {
            elementReads += 1;
            return elementReads === 1 ? "--conditions=inherited-snapshot" : "--inspect-port=0";
          }
          return Reflect.get(target, property, receiver);
        },
      });
      const inheritedOptions = Object.create({
        get execArgv() {
          inheritedReads += 1;
          return inheritedExecArgv;
        },
      });
      await run(inheritedOptions);
      if (inheritedReads !== 1 || elementReads !== 1) {
        throw new Error("inherited execArgv source was read more than once");
      }
    `, "utf8");

    await execFileAsync(process.execPath, [scriptPath], {
      env: providerCoreNetworkGuard.createProviderCoreNetworkEnvironment({
        allowedNodeEntrypoints: [workerPath],
        auditPath,
        baseEnv: process.env,
        session,
      }),
    });
    const records = await providerCoreNetworkGuard.readProviderCoreNetworkAudit(auditPath);
    expect(records.filter((record: any) =>
      record.kind === "external" &&
      record.boundary === "child_process.fork")).toHaveLength(0);
  }, 30_000);

  it.each([
    {
      args: [
        "--inspect=0",
        "--remote-debugging-port=0",
        "/allowed/fixture.cjs",
        "http://127.0.0.1:4173",
        "/allowed/results",
        "9222",
        "9223",
      ],
      cwd: "/allowed/apps/desktop",
      phase: "renderer-layout",
      shell: false,
      valid: true,
    },
    {
      args: [
        "--inspect=0",
        "--remote-debugging-port=0",
        "/allowed/fixture.cjs",
        "http://127.0.0.1:4173",
        "/allowed/results",
        "9222",
        "9223",
      ],
      cwd: "/allowed/apps/desktop",
      phase: "e2e",
      shell: false,
      valid: true,
    },
    {
      args: [
        "--inspect=0",
        "--remote-debugging-port=0",
        "/allowed/other.mjs",
        "http://127.0.0.1:4173",
        "/allowed/results",
        "9222",
        "9223",
      ],
      cwd: "/allowed/apps/desktop",
      phase: "e2e",
      shell: false,
      valid: false,
    },
    {
      args: [
        "--inspect=0",
        "--remote-debugging-port=0",
        "/allowed/fixture.cjs",
        "http://127.0.0.1:4173",
        "/allowed/results",
        "9222",
        "9223",
        "--extra",
      ],
      cwd: "/allowed/apps/desktop",
      phase: "e2e",
      shell: false,
      valid: false,
    },
    {
      args: [
        "--inspect=0",
        "--remote-debugging-port=0",
        "/allowed/fixture.cjs",
        "http://127.0.0.1:4173",
        "/allowed/results",
        "9222",
        "9223",
      ],
      cwd: "/allowed",
      phase: "e2e",
      shell: false,
      valid: false,
    },
    {
      args: [
        "--inspect=0",
        "--remote-debugging-port=0",
        "/allowed/fixture.cjs",
        "http://127.0.0.1:4173",
        "/allowed/results",
        "9222",
        "9223",
      ],
      cwd: "/allowed/apps/desktop",
      phase: "unit",
      shell: false,
      valid: false,
    },
    {
      args: [
        "--inspect=0",
        "--remote-debugging-port=0",
        "/allowed/fixture.cjs",
        "http://127.0.0.1:4173",
        "/allowed/results",
        "9222",
        "9223",
      ],
      cwd: "/allowed/apps/desktop",
      phase: "e2e",
      shell: true,
      valid: false,
    },
    {
      args: [
        "--inspect=0",
        "--remote-debugging-port=0",
        "/allowed/fixture.cjs",
        "http://0.0.0.0:4173",
        "/allowed/results",
        "9222",
        "9223",
      ],
      cwd: "/allowed/apps/desktop",
      phase: "e2e",
      shell: false,
      valid: false,
    },
  ])("allows Electron inspection only for an exact reviewed fixture tuple", ({ args, cwd, phase, shell, valid }) => {
    const nativeSpawn = vi.fn(() => Object.freeze({ pid: 456 }));
    const context = Object.freeze({
      allowedExecutables: Object.freeze(["/allowed/electron"]),
      allowedNodeEntrypoints: Object.freeze(["/allowed/fixture.cjs", "/allowed/other.mjs"]),
      electronExecutable: "/allowed/electron",
      electronFixtureLauncher: "/allowed/fixture.cjs",
      electronFixtureWorkingDirectory: "/allowed/apps/desktop",
      phase,
      repositoryRoot: "/allowed",
    });
    const api = createProviderCoreGuardedChildProcessApi(context, { spawn: nativeSpawn });
    const invoke = () => api.spawn("/allowed/electron", args, { cwd, shell });

    if (valid) {
      expect(invoke).not.toThrow();
      expect(nativeSpawn).toHaveBeenCalledOnce();
    } else {
      expect(invoke).toThrow("PROVIDER_CORE child process denied");
    }
  });

  it("pins the live preload fork authorization and native dispatch to one Node snapshot", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-live-fork-"));
    temporaryRoots.push(root);
    const workerPath = join(root, "worker.mjs");
    const probePath = join(root, "probe.mjs");
    await writeFile(workerPath, "process.exitCode = 0;\n", "utf8");
    await writeFile(probePath, `
      import { realpathSync } from "node:fs";
      import { createRequire } from "node:module";

      const require = createRequire(import.meta.url);
      const childProcess = require("node:child_process");
      const policy = await import(${JSON.stringify(
        pathToFileURL(join(process.cwd(), "scripts", "quality", "provider-core", "network-policy.mjs")).href,
      )});
      const execution = await import(${JSON.stringify(
        pathToFileURL(join(process.cwd(), "scripts", "quality", "provider-core", "execution-context.mjs")).href,
      )});
      const nodeExecutable = realpathSync(process.execPath);
      const workerPath = realpathSync(${JSON.stringify(workerPath)});
      let nativeOptions;
      childProcess.fork = (_modulePath, _args, options) => {
        nativeOptions = options;
        return Object.freeze({ pid: 1234 });
      };
      let reads = 0;
      Object.defineProperty(process, "execPath", {
        configurable: true,
        enumerable: true,
        get() {
          reads += 1;
          return reads === 1 ? nodeExecutable : "/usr/bin/true";
        },
      });
      const context = await execution.createProviderCoreExecutionContext({
        repositoryRoot: realpathSync(process.cwd()),
        snapshot: execution.captureProviderCoreBootstrapSnapshot(),
      });
      const audit = {
        bind() {},
        external() {
          throw new Error("live fork was denied");
        },
        loopback() {},
      };
      policy.installProviderCoreNetworkGuard(audit, {
        allowedExecutablesJson: JSON.stringify([nodeExecutable]),
        allowedNodeEntrypointsJson: JSON.stringify([workerPath]),
        auditPath: ${JSON.stringify(join(root, "audit.jsonl"))},
        authKey: "a".repeat(64),
        context,
        session: "provider-core-live-fork",
      });
      childProcess.fork(workerPath, [], { execArgv: [] });
      process.stdout.write(JSON.stringify({
        dispatchedExecPath: nativeOptions?.execPath,
        reads,
      }));
    `, "utf8");

    const result = await execFileAsync(process.execPath, [probePath]);
    expect(JSON.parse(result.stdout)).toEqual({
      dispatchedExecPath: process.execPath,
      reads: 1,
    });
  });

  it("uses the strict renderer-layout and E2E Electron tuples in the live preload path", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-live-electron-"));
    temporaryRoots.push(root);
    const probePath = join(root, "probe.mjs");
    const fixturePath = join(
      process.cwd(),
      "apps",
      "desktop",
      "test",
      "fixtures",
      "renderer-layout-electron-main.cjs",
    );
    const otherEntrypoint = join(process.cwd(), "scripts", "run-provider-core-tests.mjs");
    const desktopRoot = join(process.cwd(), "apps", "desktop");
    const cases = [
      { name: "renderer-layout", phase: "renderer-layout", valid: true },
      { name: "e2e", phase: "e2e", valid: true },
      ...[
        "repository-policy",
        "test",
        "coverage",
        "integration",
        "renderer",
        "build",
      ].map((phase) => ({ name: `denied-${phase}`, phase, valid: false })),
      {
        name: "wrong-launcher",
        phase: "renderer-layout",
        valid: false,
        variant: "wrong-launcher",
      },
      {
        name: "wrong-cwd",
        phase: "e2e",
        valid: false,
        variant: "wrong-cwd",
      },
      {
        name: "wrong-args",
        phase: "renderer-layout",
        valid: false,
        variant: "wrong-args",
      },
      {
        name: "non-loopback-origin",
        phase: "e2e",
        valid: false,
        variant: "non-loopback-origin",
      },
    ];
    await writeFile(probePath, `
      import { createRequire } from "node:module";
      import { realpathSync } from "node:fs";

      const require = createRequire(${JSON.stringify(join(process.cwd(), "package.json"))});
      const childProcess = require("node:child_process");
      const electronExecutable = realpathSync(require("electron"));
      const nodeExecutable = realpathSync(process.execPath);
      const policy = await import(${JSON.stringify(
        pathToFileURL(join(process.cwd(), "scripts", "quality", "provider-core", "network-policy.mjs")).href,
      )});
      const execution = await import(${JSON.stringify(
        pathToFileURL(join(process.cwd(), "scripts", "quality", "provider-core", "execution-context.mjs")).href,
      )});
      const context = await execution.createProviderCoreExecutionContext({
        repositoryRoot: realpathSync(process.cwd()),
        snapshot: execution.captureProviderCoreBootstrapSnapshot(),
      });
      const nativeCalls = [];
      const externalRecords = [];
      childProcess.spawn = (command, args, options) => {
        nativeCalls.push({ args, command, options });
        return Object.freeze({ pid: 1234 });
      };
      const audit = {
        bind() {},
        external(boundary, host, port) {
          externalRecords.push({ boundary, host, port });
        },
        loopback() {},
      };
      const fixturePath = realpathSync(${JSON.stringify(fixturePath)});
      const otherEntrypoint = realpathSync(${JSON.stringify(otherEntrypoint)});
      const desktopRoot = realpathSync(${JSON.stringify(desktopRoot)});
      const baseArgs = [
        "--inspect=0",
        "--remote-debugging-port=0",
        fixturePath,
        "http://127.0.0.1:4173",
        ${JSON.stringify(root)},
        "1280",
        "800",
      ];
      const results = [];
      for (const [index, testCase] of ${JSON.stringify(cases)}.entries()) {
        const args = [...baseArgs];
        let cwd = desktopRoot;
        if (testCase.variant === "wrong-launcher") args[2] = otherEntrypoint;
        if (testCase.variant === "wrong-cwd") cwd = realpathSync(process.cwd());
        if (testCase.variant === "wrong-args") args.push("--extra");
        if (testCase.variant === "non-loopback-origin") {
          args[3] = "http://0.0.0.0:4173";
        }
        const externalBefore = externalRecords.length;
        const nativeBefore = nativeCalls.length;
        const stop = policy.installProviderCoreNetworkGuard(audit, {
          allowedExecutablesJson: JSON.stringify([nodeExecutable, electronExecutable]),
          allowedNodeEntrypointsJson: JSON.stringify([fixturePath, otherEntrypoint]),
          auditPath: ${JSON.stringify(join(root, "audit.jsonl"))},
          authKey: "b".repeat(64),
          context,
          electronFixtureLauncher: fixturePath,
          electronFixtureWorkingDirectory: desktopRoot,
          phase: testCase.phase,
          session: "provider-core-live-electron-" + String(index),
        });
        let denied = false;
        try {
          childProcess.spawn(electronExecutable, args, { cwd, shell: false });
        } catch (error) {
          denied = error instanceof TypeError &&
            error.message === policy.PROVIDER_CORE_CHILD_DENIAL_MESSAGE;
        } finally {
          stop();
        }
        results.push({
          denied,
          external: externalRecords.length - externalBefore,
          name: testCase.name,
          nativeCalls: nativeCalls.length - nativeBefore,
        });
      }
      process.stdout.write(JSON.stringify({
        externalRecords,
        nativeCalls: nativeCalls.length,
        results,
      }));
    `, "utf8");

    const result = await execFileAsync(process.execPath, [probePath]);
    expect(JSON.parse(result.stdout)).toEqual({
      externalRecords: cases.filter(({ valid }) => !valid).map(() => ({
        boundary: "child_process.spawn",
        host: "<electron arguments>",
        port: 0,
      })),
      nativeCalls: 2,
      results: cases.map(({ name, valid }) => ({
        denied: !valid,
        external: valid ? 0 : 1,
        name,
        nativeCalls: valid ? 1 : 0,
      })),
    });
  }, 30_000);

  it("selects exact Windows esbuild identities during live installed-policy expansion", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-win-esbuild-"));
    temporaryRoots.push(root);
    const repositoryRoot = join(root, "repository");
    const probePath = join(root, "probe.mjs");
    const rootEsbuild = join(repositoryRoot, "node_modules", "esbuild");
    const electronVite = join(
      repositoryRoot,
      "node_modules",
      "electron-vite",
    );
    const nestedEsbuild = join(electronVite, "node_modules", "esbuild");
    const rootPlatform = join(
      rootEsbuild,
      "node_modules",
      "@esbuild",
      "win32-x64",
    );
    const nestedPlatform = join(
      nestedEsbuild,
      "node_modules",
      "@esbuild",
      "win32-x64",
    );
    const writePackage = async (
      packageRoot: string,
      manifest: Readonly<Record<string, unknown>>,
      files: readonly string[] = [],
    ) => {
      await mkdir(packageRoot, { recursive: true });
      await writeFile(
        join(packageRoot, "package.json"),
        JSON.stringify(manifest),
        "utf8",
      );
      for (const file of files) {
        const path = join(packageRoot, file);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, "owned-esbuild", "utf8");
      }
    };
    const lockfile = `
lockfileVersion: '9.0'
importers:
  .:
    devDependencies:
      electron-vite:
        specifier: 5.0.0
        version: 5.0.0
      esbuild:
        specifier: 0.28.1
        version: 0.28.1
packages:
  '@esbuild/win32-x64@0.25.12':
    resolution: {integrity: sha512-d2luZG93czI1}
  '@esbuild/win32-x64@0.28.1':
    resolution: {integrity: sha512-d2luZG93czI4}
  electron-vite@5.0.0:
    resolution: {integrity: sha512-ZWxlY3Ryb24=}
  esbuild@0.25.12:
    resolution: {integrity: sha512-ZXNiMjU=}
  esbuild@0.28.1:
    resolution: {integrity: sha512-ZXNiMjg=}
snapshots:
  '@esbuild/win32-x64@0.25.12': {}
  '@esbuild/win32-x64@0.28.1': {}
  electron-vite@5.0.0:
    dependencies:
      esbuild: 0.25.12
  esbuild@0.25.12:
    optionalDependencies:
      '@esbuild/win32-x64': 0.25.12
  esbuild@0.28.1:
    optionalDependencies:
      '@esbuild/win32-x64': 0.28.1
`;
    await mkdir(join(repositoryRoot, "node_modules", ".pnpm"), {
      recursive: true,
    });
    await writeFile(
      join(repositoryRoot, "package.json"),
      JSON.stringify({
        devDependencies: {
          "electron-vite": "5.0.0",
          esbuild: "0.28.1",
        },
      }),
      "utf8",
    );
    await writeFile(
      join(repositoryRoot, "pnpm-lock.yaml"),
      lockfile,
      "utf8",
    );
    await writeFile(
      join(repositoryRoot, "node_modules", ".pnpm", "lock.yaml"),
      lockfile,
      "utf8",
    );
    await writePackage(rootEsbuild, {
      name: "esbuild",
      version: "0.28.1",
    });
    await writePackage(electronVite, {
      name: "electron-vite",
      version: "5.0.0",
    });
    await writePackage(nestedEsbuild, {
      name: "esbuild",
      version: "0.25.12",
    });
    await writePackage(rootPlatform, {
      name: "@esbuild/win32-x64",
      version: "0.28.1",
    }, ["esbuild.exe", "bin/esbuild.exe"]);
    await writePackage(nestedPlatform, {
      name: "@esbuild/win32-x64",
      version: "0.25.12",
    }, ["esbuild.exe"]);
    const desktopRoot = join(repositoryRoot, "apps", "desktop");
    const fixturePath = join(
      desktopRoot,
      "test",
      "fixtures",
      "renderer-layout-electron-main.cjs",
    );
    await mkdir(dirname(fixturePath), { recursive: true });
    await writeFile(fixturePath, "", "utf8");
    const expected = await Promise.all([
      {
        executable: join(rootPlatform, "esbuild.exe"),
        version: "0.28.1",
      },
      {
        executable: join(nestedPlatform, "esbuild.exe"),
        version: "0.25.12",
      },
    ].map(async (row) => ({
      ...row,
      executable: await realpath(row.executable),
    })));
    const wrongOwnedPath = await realpath(
      join(rootPlatform, "bin", "esbuild.exe"),
    );
    const nonOwnedSource = join(repositoryRoot, "tools", "esbuild.exe");
    await mkdir(dirname(nonOwnedSource), { recursive: true });
    await writeFile(nonOwnedSource, "not-package-owned", "utf8");
    const nonOwnedPath = await realpath(nonOwnedSource);
    await writeFile(probePath, `
      import { createRequire } from "node:module";
      import { realpathSync } from "node:fs";

      const require = createRequire(${JSON.stringify(join(process.cwd(), "package.json"))});
      const childProcess = require("node:child_process");
      const policy = await import(${JSON.stringify(
        pathToFileURL(join(process.cwd(), "scripts", "quality", "provider-core", "network-policy.mjs")).href,
      )});
      const execution = await import(${JSON.stringify(
        pathToFileURL(join(process.cwd(), "scripts", "quality", "provider-core", "execution-context.mjs")).href,
      )});
      const nodeExecutable = realpathSync(process.execPath);
      const snapshot = execution.captureProviderCoreBootstrapSnapshot({
        arch: "x64",
        argv: [nodeExecutable, realpathSync(${JSON.stringify(probePath)})],
        execArgv: [],
        execPath: nodeExecutable,
        env: { PATH: process.env.PATH ?? "" },
        pid: process.pid,
        platform: "win32",
      });
      const context = await execution.createProviderCoreExecutionContext({
        repositoryRoot: realpathSync(${JSON.stringify(repositoryRoot)}),
        snapshot,
      }, {
        resolveGitExecutable: async () => realpathSync("/usr/bin/git"),
      });
      const nativeCalls = [];
      childProcess.spawnSync = (command, args, options) => {
        nativeCalls.push({ args, command, options });
        return Object.freeze({ pid: 1234, status: 0 });
      };
      const externalRecords = [];
      const stop = policy.installProviderCoreNetworkGuard({
        bind() {},
        external(boundary, host, port) {
          externalRecords.push({ boundary, host, port });
        },
        loopback() {},
      }, {
        allowedExecutablesJson: JSON.stringify([nodeExecutable]),
        allowedNodeEntrypointsJson: JSON.stringify([
          realpathSync(${JSON.stringify(probePath)}),
        ]),
        auditPath: ${JSON.stringify(join(root, "audit.jsonl"))},
        authKey: "c".repeat(64),
        context,
        electronFixtureLauncher: realpathSync(${JSON.stringify(fixturePath)}),
        electronFixtureWorkingDirectory: realpathSync(${JSON.stringify(desktopRoot)}),
        expandInstalledPolicy: true,
        phase: "test",
        session: "provider-core-live-win-esbuild",
      });
      const results = [];
      const invoke = (name, executable, args) => {
        try {
          childProcess.spawnSync(realpathSync(executable), args, { shell: false });
          results.push({ allowed: true, name });
        } catch (error) {
          results.push({
            allowed: false,
            denied: error instanceof TypeError &&
              error.message === policy.PROVIDER_CORE_CHILD_DENIAL_MESSAGE,
            name,
          });
        }
      };
      for (const row of ${JSON.stringify(expected)}) {
        invoke(row.version, row.executable, ["--service=" + row.version]);
      }
      invoke("wrong-owned", ${JSON.stringify(wrongOwnedPath)}, ["--service=0.28.1"]);
      invoke("non-owned", ${JSON.stringify(nonOwnedPath)}, ["--service=0.28.1"]);
      stop();
      process.stdout.write(JSON.stringify({
        externalRecords,
        nativeCalls: nativeCalls.map(({ command }) => command),
        results,
      }));
    `, "utf8");

    const result = await execFileAsync(process.execPath, [probePath]);
    expect(JSON.parse(result.stdout)).toEqual({
      externalRecords: [
        {
          boundary: "child_process.spawnSync",
          host: wrongOwnedPath,
          port: 0,
        },
        {
          boundary: "child_process.spawnSync",
          host: nonOwnedPath,
          port: 0,
        },
      ],
      nativeCalls: expected.map(({ executable }) => executable),
      results: [
        { allowed: true, name: "0.28.1" },
        { allowed: true, name: "0.25.12" },
        { allowed: false, denied: true, name: "wrong-owned" },
        { allowed: false, denied: true, name: "non-owned" },
      ],
    });
  }, 30_000);

  it("denies and accounts for external WebSocket construction in a guarded child", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-websocket-"));
    temporaryRoots.push(root);
    const probePath = join(root, "probe.mjs");
    await writeFile(probePath, `
      import { realpathSync } from "node:fs";
      const policy = await import(${JSON.stringify(
        pathToFileURL(join(process.cwd(), "scripts", "quality", "provider-core", "network-policy.mjs")).href,
      )});
      const execution = await import(${JSON.stringify(
        pathToFileURL(join(process.cwd(), "scripts", "quality", "provider-core", "execution-context.mjs")).href,
      )});
      const constructed = [];
      globalThis.WebSocket = class FakeWebSocket {
        constructor(url) {
          constructed.push(String(url));
        }
      };
      let external = 0;
      let loopback = 0;
      const audit = {
        bind() {},
        external() {
          external += 1;
        },
        loopback() {
          loopback += 1;
        },
      };
      const nodeExecutable = realpathSync(process.execPath);
      const context = await execution.createProviderCoreExecutionContext({
        repositoryRoot: realpathSync(process.cwd()),
        snapshot: execution.captureProviderCoreBootstrapSnapshot(),
      });
      policy.installProviderCoreNetworkGuard(audit, {
        allowedExecutablesJson: JSON.stringify([nodeExecutable]),
        allowedNodeEntrypointsJson: JSON.stringify([
          realpathSync(${JSON.stringify(join(process.cwd(), "scripts", "run-provider-core-tests.mjs"))}),
        ]),
        auditPath: ${JSON.stringify(join(root, "audit.jsonl"))},
        authKey: "c".repeat(64),
        context,
        session: "provider-core-websocket",
      });
      let denied = false;
      try {
        new WebSocket("ws://example.com/socket");
      } catch (error) {
        denied = error instanceof TypeError &&
          error.message === policy.PROVIDER_CORE_NETWORK_DENIAL_MESSAGE;
      }
      new WebSocket("ws://127.0.0.1:4242/socket");
      process.stdout.write(JSON.stringify({ constructed, denied, external, loopback }));
    `, "utf8");

    const result = await execFileAsync(process.execPath, [probePath]);
    expect(JSON.parse(result.stdout)).toEqual({
      constructed: ["ws://127.0.0.1:4242/socket"],
      denied: true,
      external: 1,
      loopback: 1,
    });
  });
});

describe("PROVIDER_CORE frozen Git snapshot", () => {
  it("builds Windows cleanup from the owned parent-child closure", () => {
    const source = createProviderCoreWindowsCleanupScript(4242);
    expect(source).toMatch(/Get-CimInstance Win32_Process/u);
    expect(source).toMatch(/ParentProcessId/u);
    expect(source).toMatch(/Stop-Process/u);
    expect(source).not.toMatch(/taskkill|cmd(?:\.exe)?/iu);
  });

  it("resolves Windows cleanup from a fixed OS path, not ambient SystemRoot", () => {
    const inspected: string[] = [];
    const executable = resolveProviderCoreWindowsCleanupExecutable({
      SystemRoot: "/attacker-controlled-root",
    }, {
      lstatSync: (path: string) => {
        inspected.push(path);
        return { isFile: () => true, isSymbolicLink: () => false };
      },
      realpathSync: (path: string) => path,
    });

    expect(executable).toBe(
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    );
    expect(inspected).toEqual([executable]);
  });

  it("launches Windows process-tree cleanup through one absolute trusted executable", async () => {
    const child = new EventEmitter() as EventEmitter & {
      exitCode: number | null;
      kill: ReturnType<typeof vi.fn>;
      pid: number;
      signalCode: NodeJS.Signals | null;
    };
    child.pid = 4242;
    child.exitCode = null;
    child.signalCode = null;
    child.kill = vi.fn(() => {
      child.exitCode = 0;
      queueMicrotask(() => child.emit("close", 0, null));
      return true;
    });
    const cleanup = new EventEmitter() as EventEmitter & {
      exitCode: number;
      kill: ReturnType<typeof vi.fn>;
      signalCode: NodeJS.Signals | null;
    };
    cleanup.exitCode = 0;
    cleanup.signalCode = null;
    cleanup.kill = vi.fn(() => true);
    const spawnProcess = vi.fn(() => {
      queueMicrotask(() => {
        child.exitCode = 0;
        child.emit("close", 0, null);
      });
      return cleanup;
    });

    await terminateProviderCoreProcessTree(child, {
      forceTerminationMs: 25,
      gracefulTerminationMs: 10,
      platform: "win32",
      spawnProcess,
      windowsCleanupExecutable: "/trusted/powershell.exe",
    });

    expect(spawnProcess).toHaveBeenCalledOnce();
    expect(spawnProcess).toHaveBeenCalledWith(
      "/trusted/powershell.exe",
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        createProviderCoreWindowsCleanupScript(4242),
      ],
      { shell: false, stdio: "ignore", windowsHide: true },
    );
    expect(child.kill).not.toHaveBeenCalled();
  });

  it("does not start Windows PID cleanup after observing root exit state", async () => {
    const child = new EventEmitter() as EventEmitter & {
      exitCode: number | null;
      kill: ReturnType<typeof vi.fn>;
      pid: number;
      signalCode: NodeJS.Signals | null;
    };
    child.pid = 4242;
    child.exitCode = 0;
    child.signalCode = null;
    child.kill = vi.fn(() => true);
    const cleanup = new EventEmitter() as EventEmitter & {
      exitCode: number;
      kill: ReturnType<typeof vi.fn>;
      signalCode: NodeJS.Signals | null;
    };
    cleanup.exitCode = 0;
    cleanup.signalCode = null;
    cleanup.kill = vi.fn(() => true);
    const spawnProcess = vi.fn(() => cleanup);

    await terminateProviderCoreProcessTree(child, {
      forceTerminationMs: 25,
      gracefulTerminationMs: 10,
      platform: "win32",
      spawnProcess,
      windowsCleanupExecutable: "/trusted/powershell.exe",
    });

    expect(spawnProcess).not.toHaveBeenCalled();
  });

  it("terminates a child that shares its caller's POSIX process group by PID", async () => {
    const child = new EventEmitter() as EventEmitter & {
      exitCode: number | null;
      kill: ReturnType<typeof vi.fn>;
      pid: number;
      signalCode: NodeJS.Signals | null;
    };
    child.pid = 4242;
    child.exitCode = null;
    child.signalCode = null;
    child.kill = vi.fn((signal: NodeJS.Signals) => {
      child.signalCode = signal;
      queueMicrotask(() => child.emit("close", null, signal));
      return true;
    });
    const killProcess = vi.fn(() => {
      const error = new Error("no owned group") as NodeJS.ErrnoException;
      error.code = "ESRCH";
      throw error;
    });

    await terminateProviderCoreProcessTree(child, {
      forceTerminationMs: 25,
      gracefulTerminationMs: 10,
      killProcess,
      ownedProcessGroup: false,
      platform: "darwin",
    });

    expect(killProcess).not.toHaveBeenCalled();
    expect(child.kill).toHaveBeenCalledWith("SIGTERM");
  });

  it("cleans a successful bounded child's owned group before resolving", async () => {
    const child = new EventEmitter() as EventEmitter & {
      exitCode: number | null;
      kill: ReturnType<typeof vi.fn>;
      pid: number;
      signalCode: NodeJS.Signals | null;
      stderr: PassThrough;
      stdin: PassThrough;
      stdout: PassThrough;
    };
    child.pid = 4242;
    child.exitCode = null;
    child.signalCode = null;
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = vi.fn(() => true);
    const terminateProcessTree = vi.fn(async () => {});

    const pending = runProviderCoreBoundedProcess("/captured/node", ["fixture.mjs"], {
      spawnProcess: () => child,
      terminateProcessTree,
      timeoutMs: 100,
    });
    child.exitCode = 0;
    child.emit("close", 0, null);

    await expect(pending).resolves.toMatchObject({ code: 0, signal: null });
    expect(terminateProcessTree).toHaveBeenCalledWith(
      child,
      expect.objectContaining({ rootExited: true }),
    );
  });

  it("does not start numeric PID cleanup after a Windows root has exited", async () => {
    const child = new EventEmitter() as EventEmitter & {
      exitCode: number | null;
      kill: ReturnType<typeof vi.fn>;
      pid: number;
      signalCode: NodeJS.Signals | null;
      stderr: PassThrough;
      stdin: PassThrough;
      stdout: PassThrough;
    };
    child.pid = 4242;
    child.exitCode = null;
    child.signalCode = null;
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = vi.fn(() => true);
    const terminateProcessTree = vi.fn(async () => {});

    const pending = runProviderCoreBoundedProcess("C:\\trusted\\node.exe", ["fixture.mjs"], {
      platform: "win32",
      spawnProcess: () => child,
      terminateProcessTree,
      timeoutMs: 100,
    });
    child.exitCode = 0;
    child.emit("close", 0, null);

    await expect(pending).resolves.toMatchObject({ code: 0, signal: null });
    expect(terminateProcessTree).not.toHaveBeenCalled();
  });

  it.runIf(process.platform !== "win32")(
    "reaps a real TERM-resistant descendant when the phase deadline expires",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-bounded-tree-"));
      temporaryRoots.push(root);
      const pidFile = join(root, "descendant.pid");
      const fixture = join(
        process.cwd(),
        "packages",
        "media",
        "test",
        "fixtures",
        "process-tree-child.mjs",
      );

      await expect(runProviderCoreBoundedProcess(process.execPath, [
        fixture,
        "tree",
        pidFile,
      ], {
        forceTerminationMs: 3_000,
        gracefulTerminationMs: 100,
        timeoutMs: 5_000,
      })).rejects.toThrow(/deadline/iu);

      const descendantPid = Number(await readFile(pidFile, "utf8"));
      expect(Number.isSafeInteger(descendantPid)).toBe(true);
      expect(processExists(descendantPid)).toBe(false);
    },
    15_000,
  );

  it("enforces a deadline and terminates the owned process tree", async () => {
    const child = new EventEmitter() as EventEmitter & {
      kill: ReturnType<typeof vi.fn>;
      pid: number;
      stderr: PassThrough;
      stdin: PassThrough;
      stdout: PassThrough;
    };
    child.pid = 4242;
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = vi.fn(() => true);
    let spawnOptions: Record<string, unknown> | undefined;
    const terminateProcessTree = vi.fn(async () => {
      child.emit("close", null, "SIGKILL");
    });
    setTimeout(() => child.emit("close", 0, null), 50);

    await expect(runProviderCoreBoundedProcess("/captured/git", ["status"], {
      forceTerminationMs: 25,
      gracefulTerminationMs: 10,
      spawnProcess: (_executable: string, _args: readonly string[], options: Record<string, unknown>) => {
        spawnOptions = options;
        return child;
      },
      terminateProcessTree,
      timeoutMs: 5,
    })).rejects.toThrow(/deadline/iu);
    expect(terminateProcessTree).toHaveBeenCalledOnce();
    expect(spawnOptions).toMatchObject({
      detached: process.platform !== "win32",
      shell: false,
    });
  });

  it("kills a child at max-plus-one without retaining the overflow chunk", async () => {
    const child = new EventEmitter() as EventEmitter & {
      kill: ReturnType<typeof vi.fn>;
      stderr: PassThrough;
      stdin: PassThrough;
      stdout: PassThrough;
    };
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = vi.fn(() => {
      queueMicrotask(() => child.emit("close", null, "SIGKILL"));
      return true;
    });

    const pending = runProviderCoreBoundedProcess("/captured/git", ["status"], {
      maxStderrBytes: 4,
      maxStdoutBytes: 4,
      maxTotalBytes: 4,
      spawnProcess: () => child,
    });
    child.stdout.write(Buffer.alloc(5, 0x61));

    await expect(pending).rejects.toThrow("PROVIDER_CORE child output exceeds limit");
    expect(child.kill).toHaveBeenCalledWith("SIGKILL");
  });

  it("rejects invalid child input before conversion or process creation", () => {
    let coercions = 0;
    const spawnProcess = vi.fn();
    const input = {
      valueOf() {
        coercions += 1;
        return Buffer.alloc(5);
      },
    };

    expect(() => runProviderCoreBoundedProcess("/captured/git", ["cat-file"], {
      input,
      maxInputBytes: 4,
      spawnProcess,
    })).toThrow("PROVIDER_CORE child input is invalid");
    expect(coercions).toBe(0);
    expect(spawnProcess).not.toHaveBeenCalled();
  });

  it("removes inherited Git overrides before the runner receives the frozen environment", async () => {
    const snapshot = captureProviderCoreBootstrapSnapshot({
      arch: process.arch,
      argv: ["node", "gate"],
      execArgv: [],
      execPath: process.execPath,
      env: {
        GIT_ALTERNATE_OBJECT_DIRECTORIES: "/attacker/objects",
        GIT_DIR: "/attacker/git-dir",
        GIT_INDEX_FILE: "/attacker/index",
        GIT_OBJECT_DIRECTORY: "/attacker/objects",
        GIT_WORK_TREE: "/attacker/worktree",
        PATH: process.env.PATH ?? "",
      },
      pid: 123,
      platform: process.platform,
    }, { realpathSync: (path: string) => path });
    const context = await createProviderCoreExecutionContext({
      repositoryRoot: "/repo",
      snapshot,
    }, {
      realpathSync: (path: string) => path,
      resolveGitExecutable: async (platform: string) => {
        expect(platform).toBe(process.platform);
        return "/trusted/bin/git";
      },
    });
    const calls: Array<Record<string, unknown>> = [];

    await captureProviderCoreGitSnapshot(context, {
      runGit: async (call: Record<string, unknown>) => {
        calls.push(call);
        const args = call.args as readonly string[];
        if (args.includes("rev-parse")) return Buffer.from("a".repeat(40) + "\n");
        return Buffer.from("");
      },
    });

    expect(JSON.stringify(calls)).not.toMatch(
      /GIT_(?:WORK_TREE|INDEX_FILE|DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES)/u,
    );
  });

  it("uses one absolute Git executable and strips inherited Git overrides", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const context = Object.freeze({
      gitExecutable: "/trusted/bin/git",
      gitEnvironment: Object.freeze({
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        LANG: "C",
        LC_ALL: "C",
      }),
      repositoryRoot: "/repo",
    });

    await captureProviderCoreGitSnapshot(context, {
      runGit: async (call: Record<string, unknown>) => {
        calls.push(call);
        const args = call.args as readonly string[];
        if (args.includes("rev-parse")) return Buffer.from("a".repeat(40) + "\n");
        if (args.includes("status")) return Buffer.from("");
        return Buffer.from("100644 blob 0\tpackage.json\0");
      },
    });

    expect(calls.every((call) => call.executable === "/trusted/bin/git")).toBe(true);
    expect(JSON.stringify(calls)).not.toMatch(
      /GIT_(?:WORK_TREE|INDEX_FILE|DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES)/u,
    );
    expect(calls).toContainEqual(expect.objectContaining({
      args: ["-C", "/repo", "status", "--porcelain=v1", "-z", "--untracked-files=all"],
    }));
    expect(calls.every((call) => (call.args as string[]).slice(0, 2).join("\0") === "-C\0/repo")).toBe(true);
  });

  it("fails when the candidate changes during snapshot capture", async () => {
    let candidateReads = 0;
    await expect(captureProviderCoreGitSnapshot({
      gitExecutable: "/trusted/bin/git",
      gitEnvironment: Object.freeze({ LANG: "C", LC_ALL: "C" }),
      repositoryRoot: "/repo",
    }, {
      runGit: async (call: Record<string, unknown>) => {
        const args = call.args as readonly string[];
        if (args.includes("rev-parse")) {
          candidateReads += 1;
          return Buffer.from(`${candidateReads === 1 ? "a".repeat(40) : "b".repeat(40)}\n`);
        }
        return Buffer.from("");
      },
    })).rejects.toThrow("PROVIDER_CORE candidate changed during guarded execution");
  });
});

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}
