import { readFile } from "node:fs/promises";

import { describe, expect, it, vi } from "vitest";

// @ts-ignore Executable Node scripts intentionally have no declarations.
import { bootstrapM5AGuard, captureM5ABootstrapSnapshot } from "../../scripts/m5a/bootstrap.mjs";
// @ts-ignore Executable Node scripts intentionally have no declarations.
import { createM5AExecutionContext } from "../../scripts/m5a/execution-context.mjs";
// @ts-ignore Executable Node scripts intentionally have no declarations.
import { captureM5AGitSnapshot } from "../../scripts/m5a/git-snapshot.mjs";
// @ts-ignore Executable Node scripts intentionally have no declarations.
import { createM5AGuardedChildProcessApi } from "../../scripts/m5a/process-policy.mjs";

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

  it("keeps bootstrap modules free of bare package imports", async () => {
    for (const path of [
      "scripts/m5a/bootstrap.mjs",
      "scripts/m5a/execution-context.mjs",
      "scripts/m5a/network-policy.mjs",
      "scripts/m5a/process-policy.mjs",
      "scripts/m5a/git-snapshot.mjs",
    ]) {
      const source = await readFile(path, "utf8");
      expect(source).not.toMatch(
        /(?:from\s+|import\s*\()\s*["'](?!node:|\.{1,2}\/)/u,
      );
    }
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
