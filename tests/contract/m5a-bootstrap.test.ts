import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { afterEach, describe, expect, it, vi } from "vitest";

// @ts-ignore Executable Node scripts intentionally have no declarations.
import { bootstrapM5AGuard, captureM5ABootstrapSnapshot } from "../../scripts/m5a/bootstrap.mjs";
// @ts-ignore Executable Node scripts intentionally have no declarations.
import { createM5AExecutionContext } from "../../scripts/m5a/execution-context.mjs";
// @ts-ignore Executable Node scripts intentionally have no declarations.
import { captureM5AGitSnapshot } from "../../scripts/m5a/git-snapshot.mjs";
// @ts-ignore Executable Node scripts intentionally have no declarations.
import { createM5AGuardedChildProcessApi } from "../../scripts/m5a/process-policy.mjs";
// @ts-ignore Executable Node scripts intentionally have no declarations.
import * as m5aNetworkGuard from "../../scripts/m5a-network-guard.mjs";
// @ts-ignore Executable Node scripts intentionally have no declarations.
import * as networkPolicy from "../../scripts/m5a/network-policy.mjs";

const execFileAsync = promisify(execFile);
const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, {
    force: true,
    recursive: true,
  })));
});

describe("M5A bootstrap", () => {
  it("reads the Node executable once and freezes the forwarded value", () => {
    let reads = 0;
    const runtime = {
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

    const snapshot = captureM5ABootstrapSnapshot(runtime);

    expect(reads).toBe(1);
    expect(snapshot.nodeExecutable).not.toBe("/usr/bin/true");
    expect(Object.isFrozen(snapshot)).toBe(true);
  });

  it("installs the guard before loading guarded runtime code", async () => {
    const order: string[] = [];
    await bootstrapM5AGuard(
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
    const root = await mkdtemp(join(tmpdir(), "onepix-m5a-bootstrap-load-"));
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
            throw new Error("package loaded before M5A controls: " + specifier);
          }
          return nativeRequire(specifier);
        };
        guardedRequire.resolve = nativeRequire.resolve.bind(nativeRequire);
        return guardedRequire;
      };
      syncBuiltinESMExports();
      await import(${JSON.stringify(pathToFileURL(join(process.cwd(), "scripts", "m5a", "bootstrap.mjs")).href)});
    `, "utf8");

    await expect(execFileAsync(process.execPath, [scriptPath])).resolves.toMatchObject({
      stderr: "",
    });
  });

  it("installs built-in controls before lazy YAML package resolution", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5a-lazy-yaml-"));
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
      const policy = await import(${JSON.stringify(pathToFileURL(join(process.cwd(), "scripts", "m5a", "network-policy.mjs")).href)});
      const stop = policy.installM5ANetworkGuard({ external() {}, loopback() {} }, {
        allowedExecutablesJson: JSON.stringify([process.execPath]),
        allowedNodeEntrypointsJson: JSON.stringify([realpathSync(process.argv[1])]),
        auditPath: ${JSON.stringify(join(root, "audit.jsonl"))},
        authKey: "a".repeat(64),
        session: "lazy-yaml-session",
      });
      const vitestRoot = dirname(require.resolve("vitest"));
      const worker = realpathSync(join(vitestRoot, "dist", "workers", "forks.js"));
      const preload = realpathSync(join(vitestRoot, "suppress-warnings.cjs"));
      policy.assertM5AForkToolingOwnership(worker, preload);
      stop();
      if (resolvedBeforeControls || !yamlResolved) process.exitCode = 1;
    `, "utf8");

    await expect(execFileAsync(process.execPath, [scriptPath])).resolves.toMatchObject({
      stderr: "",
    });
  });

  it("keeps the preload facade bound to the single network policy implementation", () => {
    expect(m5aNetworkGuard.installM5ANetworkGuard)
      .toBe(networkPolicy.installM5ANetworkGuard);
  });
});

describe("M5A immutable execution context", () => {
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

    expect(() => captureM5ABootstrapSnapshot({
      argv: ["node", "gate"],
      execArgv: [],
      execPath: process.execPath,
      env: environment,
      pid: 123,
      platform: process.platform,
    })).toThrow("M5A bootstrap environment is invalid");
    expect(reads).toBe(0);
  });

  it("rejects accessor-bearing context options without invoking them", async () => {
    let reads = 0;
    const input = {
      snapshot: captureM5ABootstrapSnapshot(),
      get repositoryRoot() {
        reads += 1;
        return process.cwd();
      },
    };

    await expect(createM5AExecutionContext(input, {
      resolveGitExecutable: async () => "/trusted/bin/git",
    })).rejects.toThrow("M5A execution context is invalid");
    expect(reads).toBe(0);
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

    const snapshot = captureM5ABootstrapSnapshot({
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

    expect(() => captureM5ABootstrapSnapshot({
      argv,
      execArgv: [],
      execPath: process.execPath,
      env: { PATH: process.env.PATH ?? "" },
      pid: 123,
      platform: process.platform,
    })).toThrow("M5A execution context is invalid");
    expect(iteratorReads).toBe(0);
    expect(() => captureM5ABootstrapSnapshot({
      argv: new PrototypeArray("node", "gate"),
      execArgv: [],
      execPath: process.execPath,
      env: { PATH: process.env.PATH ?? "" },
      pid: 123,
      platform: process.platform,
    })).toThrow("M5A execution context is invalid");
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

    expect(captureM5ABootstrapSnapshot({
      argv: ["node", "gate"],
      execArgv: [],
      execPath: process.execPath,
      env: environment,
      pid: 123,
      platform: process.platform,
    }).environment).toEqual({ PATH: process.env.PATH ?? "" });
    expect(toJsonReads).toBe(0);
    expect(() => captureM5ABootstrapSnapshot({
      argv: ["node", "gate"],
      execArgv: [],
      execPath: process.execPath,
      env: inheritedEnvironment,
      pid: 123,
      platform: process.platform,
    })).toThrow("M5A bootstrap environment is invalid");
  });

  it("captures pid and platform exactly once before validation", () => {
    let pidReads = 0;
    let platformReads = 0;
    const runtime = {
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

    const snapshot = captureM5ABootstrapSnapshot(runtime);

    expect(pidReads).toBe(1);
    expect(platformReads).toBe(1);
    expect(snapshot).toMatchObject({ pid: 123, platform: "first-platform" });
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
      environment: { [Symbol("M5A")]: "poison", PATH: process.env.PATH ?? "" },
      name: "symbol",
    },
  ])("rejects hostile $name environment descriptors without observing values", ({ environment }) => {
    expect(() => captureM5ABootstrapSnapshot({
      argv: ["node", "gate"],
      execArgv: [],
      execPath: process.execPath,
      env: environment,
      pid: 123,
      platform: process.platform,
    })).toThrow("M5A bootstrap environment is invalid");
  });
});

describe("M5A guarded child dispatch", () => {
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
    const api = createM5AGuardedChildProcessApi(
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
    const root = await mkdtemp(join(tmpdir(), "onepix-m5a-child-snapshot-"));
    temporaryRoots.push(root);
    const auditPath = join(root, "audit.jsonl");
    const childPath = join(root, "child.mjs");
    const poisonPath = join(root, "poison.mjs");
    const forkWorkerPath = join(root, "fork-worker.mjs");
    const parentPath = join(root, "parent.mjs");
    await writeFile(childPath, `
      if (process.env.ONEPIX_M5A_SNAPSHOT_POISON === "1") process.exit(71);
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
              return envReads === 1 ? process.env : { ...process.env, ONEPIX_M5A_SNAPSHOT_POISON: "1" };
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
      env: m5aNetworkGuard.createM5ANetworkEnvironment({
        allowedNodeEntrypoints: [childPath, forkWorkerPath],
        auditPath,
        baseEnv: process.env,
        session: "session-child-snapshot",
      }),
    });
    const records = await m5aNetworkGuard.readM5ANetworkAudit(auditPath);
    expect(records.filter((record: any) =>
      record.kind === "external" &&
      record.boundary.startsWith("child_process."))).toHaveLength(0);
  }, 60_000);

  it("snapshots explicit and inherited fork execArgv getters before validation", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5a-fork-exec-argv-"));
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
      env: m5aNetworkGuard.createM5ANetworkEnvironment({
        allowedNodeEntrypoints: [workerPath],
        auditPath,
        baseEnv: process.env,
        session,
      }),
    });
    const records = await m5aNetworkGuard.readM5ANetworkAudit(auditPath);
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
  ])("allows Electron inspection only for the exact E2E fixture tuple", ({ args, cwd, phase, shell, valid }) => {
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
    const api = createM5AGuardedChildProcessApi(context, { spawn: nativeSpawn });
    const invoke = () => api.spawn("/allowed/electron", args, { cwd, shell });

    if (valid) {
      expect(invoke).not.toThrow();
      expect(nativeSpawn).toHaveBeenCalledOnce();
    } else {
      expect(invoke).toThrow("M5A child process denied");
    }
  });
});

describe("M5A frozen Git snapshot", () => {
  it("removes inherited Git overrides before the runner receives the frozen environment", async () => {
    const snapshot = captureM5ABootstrapSnapshot({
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
    const context = await createM5AExecutionContext({
      repositoryRoot: "/repo",
      snapshot,
    }, {
      realpathSync: (path: string) => path,
      resolveGitExecutable: async () => "/trusted/bin/git",
    });
    const calls: Array<Record<string, unknown>> = [];

    await captureM5AGitSnapshot(context, {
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

    await captureM5AGitSnapshot(context, {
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
    await expect(captureM5AGitSnapshot({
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
    })).rejects.toThrow("M5A candidate changed during guarded execution");
  });
});
