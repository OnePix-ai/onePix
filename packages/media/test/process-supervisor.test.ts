import {
  spawn as spawnChild,
  type ChildProcessWithoutNullStreams,
} from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  access,
  chmod,
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename as renamePath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough, Writable } from "node:stream";

import { afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  createWindowsJobProcessScript,
  MediaProcessSupervisor,
  mediaCandidateQuarantinePolicy,
  prepareWindowsJobLauncher,
  redactMediaText,
  type MediaProcessSpawnPreparation,
  type MediaProcessSpawn,
  type MediaProcessSpawnOptions,
  type VerifiedFfmpegRuntime,
} from "@onepix/media/node";
import { mediaDiagnosticSchema, mediaLimits } from "@onepix/media";
import {
  createWindowsJobCompilerInvocation,
  createWindowsJobLauncherEnvironment,
  createWindowsJobProcessInput,
  createWindowsJobProcessTypeDefinition,
  mediaSyncFileOpenMode,
  verifyWindowsJobAssembly,
  waitForWindowsJobCompilerExit,
  WindowsJobAssemblyCache,
} from "../src/node/process-supervisor.js";
import * as processSupervisorModule from "../src/node/process-supervisor.js";

const fixturePath = resolve(
  import.meta.dirname,
  "fixtures",
  "process-tree-child.mjs",
);
const correlationId = "correlation_0123456789abcdefghijklmnop";
const roots: string[] = [];

beforeAll(async () => {
  if (process.platform === "win32") {
    await prepareWindowsJobLauncher();
  }
}, 150_000);

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

describe("MediaProcessSupervisor", () => {
  it("opens Windows durability handles with write access", () => {
    expect(mediaSyncFileOpenMode("win32")).toBe("r+");
    expect(mediaSyncFileOpenMode("darwin")).toBe("r");
    expect(mediaSyncFileOpenMode("linux")).toBe("r");
  });

  it("runs an owned argv in the task CWD with a controlled environment and no shell", async () => {
    const workspaceRoot = await makeWorkspace();
    const cwd = join(workspaceRoot, "工作目录");
    await mkdir(cwd);
    const canonicalCwd = await realpath(cwd);
    const canonicalTemporaryRoot = await realpath(join(workspaceRoot, ".tmp"));
    const callerArgv = [fixturePath, "inspect", "一素参数"];
    const supervisor = new MediaProcessSupervisor({
      runtime: runtimeUsingNode(),
      workspaceRoot,
    });

    const resultPromise = supervisor.run({
      argv: callerArgv,
      correlationId,
      cwd,
      executable: "ffmpeg",
      logBudgetBytes: 4_096,
      signal: new AbortController().signal,
      timeoutMs: 2_000,
    });
    callerArgv[2] = "mutated-after-run";
    const result = await resultPromise;

    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error("Expected successful fixture process");
    }
    const observed = JSON.parse(result.stdout) as {
      argv: string[];
      cwd: string;
      env: Record<string, string>;
    };
    expect(observed.argv).toEqual(["一素参数"]);
    expect(observed.cwd).toBe(canonicalCwd);
    const controlledEnvironment = Object.fromEntries(
      Object.entries(observed.env).filter(
        ([key]) => key !== "__CF_USER_TEXT_ENCODING",
      ),
    );
    expect(controlledEnvironment).toEqual(
      process.platform === "win32"
        ? {
            LANG: "C.UTF-8",
            LC_ALL: "C.UTF-8",
            TEMP: canonicalTemporaryRoot,
            TMP: canonicalTemporaryRoot,
          }
        : {
            LANG: "C.UTF-8",
            LC_ALL: "C.UTF-8",
            TMPDIR: canonicalTemporaryRoot,
          },
    );
    expect(result).toEqual({
      exitCode: 0,
      ok: true,
      stderr: "",
      stdout: result.stdout,
    });
    expect(Object.isFrozen(result)).toBe(true);
  });

  it("snapshots and streams bounded opt-in binary input to the child", async () => {
    const workspaceRoot = await makeWorkspace();
    const cwd = join(workspaceRoot, "work");
    await mkdir(cwd);
    const supervisor = new MediaProcessSupervisor({
      runtime: runtimeUsingNode(),
      workspaceRoot,
    });
    const expected = Buffer.from([
      0x00, 0x01, 0x0a, 0x0d, 0x7f, 0x80, 0xfe, 0xff,
    ]);
    const callerBytes = new Uint8Array(expected);

    const operation = supervisor.run({
      argv: [fixturePath, "stdin", "pipe:0"],
      binaryInput: Object.freeze({
        bytes: callerBytes,
        maxBytes: expected.byteLength,
      }),
      correlationId,
      cwd,
      executable: "ffmpeg",
      logBudgetBytes: 4_096,
      signal: new AbortController().signal,
      timeoutMs: 2_000,
    });
    callerBytes.fill(0x55);
    const result = await operation;

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("Expected successful stdin fixture");
    expect(JSON.parse(result.stdout)).toEqual({
      base64: expected.toString("base64"),
      byteLength: expected.byteLength,
    });
    expect([...callerBytes]).toEqual(new Array(expected.byteLength).fill(0x55));
  });

  it("zeroes its private binary input snapshot after the child settles", async () => {
    const workspaceRoot = await makeWorkspace();
    const cwd = join(workspaceRoot, "work");
    await mkdir(cwd);
    let ownedInput: Uint8Array | null | undefined;
    const spawnProbe: MediaProcessSpawn = (
      executable,
      argv,
      options,
      _preparation,
      binaryInput,
    ) => {
      ownedInput = binaryInput;
      return spawnChild(executable, [...argv], {
        ...options,
        stdio: [...options.stdio],
      }) as ReturnType<MediaProcessSpawn>;
    };
    const supervisor = new MediaProcessSupervisor(
      { runtime: runtimeUsingNode(), workspaceRoot },
      { spawn: spawnProbe },
    );
    const callerBytes = new Uint8Array([1, 2, 3, 4, 5]);

    const result = await supervisor.run({
      ...validRequest(cwd),
      argv: [fixturePath, "stdin", "pipe:0"],
      binaryInput: { bytes: callerBytes, maxBytes: callerBytes.byteLength },
    });

    expect(result.ok).toBe(true);
    expect(ownedInput).toBeInstanceOf(Uint8Array);
    expect(ownedInput === undefined || ownedInput === null ? [] : [...ownedInput])
      .toEqual(new Array(callerBytes.byteLength).fill(0));
    expect([...callerBytes]).toEqual([1, 2, 3, 4, 5]);
  });

  it("allows one final candidate output while binary input remains pipe-only", async () => {
    const workspaceRoot = await makeWorkspace();
    const cwd = join(workspaceRoot, "work");
    const candidateRoot = join(workspaceRoot, "candidate-output");
    const candidatePath = join(candidateRoot, "output.wav");
    await Promise.all([mkdir(cwd), mkdir(candidateRoot, { mode: 0o700 })]);
    const supervisor = new MediaProcessSupervisor({
      runtime: runtimeUsingNode(),
      workspaceRoot,
    });

    await expect(supervisor.run({
      ...validRequest(cwd),
      argv: [fixturePath, "stdin", "pipe:0", candidatePath],
      binaryInput: { bytes: new Uint8Array([1, 2, 3]), maxBytes: 3 },
      candidatePaths: [candidatePath],
      candidateRoot,
    })).resolves.toMatchObject({ ok: true });
  });

  it("allows ffprobe pipe input with one path-independent observed candidate", async () => {
    const workspaceRoot = await makeWorkspace();
    const cwd = join(workspaceRoot, "work");
    const candidateRoot = join(workspaceRoot, "candidate-observation");
    const candidatePath = join(candidateRoot, "input.mp4");
    await Promise.all([mkdir(cwd), mkdir(candidateRoot, { mode: 0o700 })]);
    await writeFile(candidatePath, new Uint8Array([9, 8, 7]), { mode: 0o600 });
    const supervisor = new MediaProcessSupervisor({
      runtime: runtimeUsingNode(),
      workspaceRoot,
    });

    await expect(supervisor.run({
      ...validRequest(cwd),
      argv: [fixturePath, "stdin", "pipe:0"],
      binaryInput: { bytes: new Uint8Array([1, 2, 3]), maxBytes: 3 },
      candidatePaths: [candidatePath],
      candidateRoot,
      executable: "ffprobe",
    })).resolves.toMatchObject({ ok: true });
    await expect(readFile(candidatePath)).resolves.toEqual(Buffer.from([9, 8, 7]));
  });

  it("rejects unbounded or path-consuming binary input combinations before spawn", async () => {
    const workspaceRoot = await makeWorkspace();
    const cwd = join(workspaceRoot, "work");
    await mkdir(cwd);
    let spawnCalls = 0;
    const supervisor = new MediaProcessSupervisor(
      { runtime: runtimeUsingNode(), workspaceRoot },
      {
        spawn: () => {
          spawnCalls += 1;
          throw new Error("must not spawn");
        },
      },
    );
    const bytes = new Uint8Array([1, 2, 3]);

    await expect(supervisor.run({
      ...validRequest(cwd),
      argv: [fixturePath, "stdin", "pipe:0"],
      binaryInput: { bytes, maxBytes: 2 },
    })).rejects.toThrow(/binary input/iu);
    await expect(supervisor.run({
      ...validRequest(cwd),
      argv: [fixturePath, "stdin", join(cwd, "mutable.mp4")],
      binaryInput: { bytes, maxBytes: 3 },
    })).rejects.toThrow(/binary input|pipe:0/iu);
    const candidateRoot = join(workspaceRoot, "candidate-input");
    const candidatePath = join(candidateRoot, "input.wav");
    await mkdir(candidateRoot, { mode: 0o700 });
    await expect(supervisor.run({
      ...validRequest(cwd),
      argv: [fixturePath, "stdin", "pipe:0", "-i", candidatePath],
      binaryInput: { bytes, maxBytes: 3 },
      candidatePaths: [candidatePath],
      candidateRoot,
    })).rejects.toThrow(/binary input|candidate/iu);
    expect(spawnCalls).toBe(0);
  });

  it("passes an exact frozen spawn request with fixed descriptors and selector-owned executable", async () => {
    const workspaceRoot = await makeWorkspace();
    const cwd = join(workspaceRoot, "work");
    const touched = join(workspaceRoot, "must-not-exist");
    await mkdir(cwd);
    let observed:
      | {
          argv: readonly string[];
          executable: string;
          options: MediaProcessSpawnOptions;
        }
      | undefined;
    const spawnProbe: MediaProcessSpawn = (executable, argv, options) => {
      observed = { argv, executable, options };
      return spawnChild(executable, [...argv], {
        ...options,
        stdio: ["ignore", "pipe", "pipe"],
      }) as ReturnType<MediaProcessSpawn>;
    };
    const supervisor = new MediaProcessSupervisor(
      {
        runtime: Object.freeze({
          ...runtimeUsingNode(),
          ffmpegPath: join(workspaceRoot, "unused-ffmpeg"),
        }),
        workspaceRoot,
      },
      { spawn: spawnProbe },
    );
    const shellText = `literal;touch ${touched}`;

    const result = await supervisor.run({
      ...validRequest(cwd),
      argv: [fixturePath, "inspect", shellText],
      executable: "ffprobe",
    });

    expect(result.ok).toBe(true);
    expect(observed).toBeDefined();
    expect(observed?.executable).toBe(process.execPath);
    expect(observed?.argv).toEqual([fixturePath, "inspect", shellText]);
    expect(Object.isFrozen(observed?.argv)).toBe(true);
    expect(observed?.options).toMatchObject({
      detached: process.platform !== "win32",
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    expect(Object.keys(observed?.options.env ?? {}).sort()).toEqual(
      process.platform === "win32"
        ? ["LANG", "LC_ALL", "TEMP", "TMP"]
        : ["LANG", "LC_ALL", "TMPDIR"],
    );
    expect(Object.isFrozen(observed?.options.env)).toBe(true);
    await expect(access(touched)).rejects.toThrow();
  });

  it("retains only the byte-bounded tail of each output stream", async () => {
    const workspaceRoot = await makeWorkspace();
    const cwd = join(workspaceRoot, "work");
    await mkdir(cwd);
    const supervisor = new MediaProcessSupervisor({
      runtime: runtimeUsingNode(),
      workspaceRoot,
    });

    const result = await supervisor.run({
      argv: [fixturePath, "spam", "4096", "0"],
      correlationId,
      cwd,
      executable: "ffmpeg",
      logBudgetBytes: 128,
      signal: new AbortController().signal,
      timeoutMs: 2_000,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error("Expected successful spam fixture");
    }
    expect(Buffer.byteLength(result.stdout)).toBeLessThanOrEqual(128);
    expect(Buffer.byteLength(result.stderr)).toBeLessThanOrEqual(128);
    expect(result.stdout).toMatch(/stdout-tail$/u);
    expect(result.stderr).toMatch(/stderr-tail$/u);
  });

  it("returns one frozen, bounded, redacted diagnostic for a failed process", async () => {
    const workspaceRoot = await makeWorkspace();
    const cwd = join(workspaceRoot, "work");
    await mkdir(cwd);
    const canonicalRoot = await realpath(workspaceRoot);
    const userText = "private storyboard words";
    const secret = "credential-secret-value";
    const signedValue = "signed-query-secret";
    const stderr = [
      canonicalRoot,
      process.execPath,
      `Authorization: Bearer ${secret}`,
      `https://storage.invalid/file?X-Amz-Signature=${signedValue}&safe=1`,
      userText,
    ].join(" | ");
    const supervisor = new MediaProcessSupervisor({
      runtime: runtimeUsingNode(),
      workspaceRoot,
    });

    const result = await supervisor.run({
      argv: [fixturePath, "fail", "ignored stdout", stderr, "7"],
      correlationId,
      cwd,
      executable: "ffprobe",
      logBudgetBytes: 4_096,
      signal: new AbortController().signal,
      timeoutMs: 2_000,
      userText: [userText],
    });

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error("Expected failed fixture process");
    }
    expect(() => mediaDiagnosticSchema.parse(result.diagnostic)).not.toThrow();
    expect(result.diagnostic).toMatchObject({
      code: "MEDIA_PROCESS_FAILED",
      correlation_id: correlationId,
      exit_code: 7,
      retryable: false,
      stage: "media",
    });
    const serialized = JSON.stringify(result);
    for (const privateValue of [
      canonicalRoot,
      workspaceRoot,
      process.execPath,
      secret,
      signedValue,
      userText,
      "ignored stdout",
    ]) {
      expect(serialized).not.toContain(privateValue);
    }
    expect(serialized).toContain("[REDACTED]");
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.diagnostic)).toBe(true);
  });

  it("redacts a private value before a smaller public tail budget can expose its suffix", async () => {
    const workspaceRoot = await makeWorkspace();
    const cwd = join(workspaceRoot, "work");
    await mkdir(cwd);
    const privateSuffix = "private-suffix-".repeat(20);
    const supervisor = new MediaProcessSupervisor({
      runtime: runtimeUsingNode(),
      workspaceRoot,
    });

    const result = await supervisor.run({
      ...validRequest(cwd),
      argv: [
        fixturePath,
        "fail",
        "",
        `prefix:${privateSuffix}`,
        "9",
      ],
      logBudgetBytes: 64,
      userText: [privateSuffix],
    });

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error("Expected failed fixture process");
    }
    expect(Buffer.byteLength(result.diagnostic.stderr_tail ?? "")).toBeLessThanOrEqual(
      64,
    );
    expect(JSON.stringify(result)).not.toContain("private-suffix");
    expect(JSON.stringify(result)).toContain("[REDACTED]");
  });

  it("redacts multiline user text that straddles the 256 KiB ring boundary", async () => {
    const workspaceRoot = await makeWorkspace();
    const cwd = join(workspaceRoot, "work");
    await mkdir(cwd);
    const privateText =
      `private-start-${"u".repeat(2_000)}\nPRIVATE-SUFFIX-SECRET`;
    const supervisor = new MediaProcessSupervisor({
      runtime: runtimeUsingNode(),
      workspaceRoot,
    });

    const result = await supervisor.run({
      ...validRequest(cwd),
      argv: [fixturePath, "multiline-boundary"],
      logBudgetBytes: mediaLimits.ffmpegLogBytes,
      userText: [privateText],
    });

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error("Expected failed boundary fixture");
    }
    expect(result.diagnostic.stderr_tail).toContain("safe-line");
    expect(JSON.stringify(result)).not.toContain("PRIVATE-SUFFIX-SECRET");
  });

  it.each([
    ["bearer", "CredentialBoundarySecret"],
    ["signed", "SignedBoundarySecret"],
  ] as const)(
    "drops an incomplete %s credential line at the 256 KiB boundary",
    async (kind, secretFragment) => {
      const workspaceRoot = await makeWorkspace();
      const cwd = join(workspaceRoot, "work");
      await mkdir(cwd);
      const supervisor = new MediaProcessSupervisor({
        runtime: runtimeUsingNode(),
        workspaceRoot,
      });

      const result = await supervisor.run({
        ...validRequest(cwd),
        argv: [fixturePath, "credential-boundary", kind],
        logBudgetBytes: mediaLimits.ffmpegLogBytes,
      });

      expect(result.ok).toBe(false);
      if (result.ok) {
        throw new Error("Expected failed credential boundary fixture");
      }
      expect(result.diagnostic.stderr_tail).toContain("safe-line");
      expect(JSON.stringify(result)).not.toContain(secretFragment);
    },
  );

  it("redacts embedded credential forms and signed queries without hiding safe text", () => {
    const credentials = [
      "alice:password-value",
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJwcml2YXRlIn0.signaturevalue",
      `sk-proj-${"A".repeat(24)}`,
      `AKIA${"B".repeat(16)}`,
      "signed-query-value",
    ];
    const value = [
      "safe-prefix",
      `https://${credentials[0]}@example.invalid/file`,
      credentials[1],
      credentials[2],
      credentials[3],
      `https://storage.invalid/file?safe=1&X-Amz-Signature=${credentials[4]}`,
      "safe-suffix",
    ].join(" | ");

    const sanitized = redactMediaText(value, { roots: [] });

    expect(sanitized).toContain("safe-prefix");
    expect(sanitized).toContain("safe-suffix");
    for (const credential of credentials) {
      expect(sanitized).not.toContain(credential);
    }
    expect(sanitized).toContain("[REDACTED]");
  });

  it("rejects unowned task paths and symlink escapes before spawning", async () => {
    const workspaceRoot = await makeWorkspace();
    const outsideRoot = await makeWorkspace();
    const escapedCwd = join(outsideRoot, "escaped");
    const linkedCwd = join(workspaceRoot, "linked");
    await mkdir(escapedCwd);
    await symlink(escapedCwd, linkedCwd, "dir");
    const supervisor = new MediaProcessSupervisor({
      runtime: runtimeUsingNode(),
      workspaceRoot,
    });

    for (const cwd of [workspaceRoot, escapedCwd, linkedCwd, "../relative"]) {
      await expect(
        supervisor.run(validRequest(cwd)),
      ).rejects.toThrow(/workspace|absolute/iu);
    }
  });

  it.runIf(process.platform !== "win32")(
    "requires a private current-user workspace root",
    async () => {
      const workspaceRoot = await makeWorkspace();
      const cwd = join(workspaceRoot, "work");
      await mkdir(cwd);
      await chmod(workspaceRoot, 0o755);
      const supervisor = new MediaProcessSupervisor({
        runtime: runtimeUsingNode(),
        workspaceRoot,
      });

      try {
        await expect(supervisor.run(validRequest(cwd))).rejects.toThrow(
          /workspace/iu,
        );
      } finally {
        await chmod(workspaceRoot, 0o700);
      }
    },
  );

  it("rejects unowned, malformed, or over-budget argv and selector values", async () => {
    const workspaceRoot = await makeWorkspace();
    const cwd = join(workspaceRoot, "work");
    await mkdir(cwd);
    const supervisor = new MediaProcessSupervisor({
      runtime: runtimeUsingNode(),
      workspaceRoot,
    });
    const cases = [
      { argv: ["bad\0argument"] },
      { argv: ["x".repeat(4_097)] },
      { argv: Array.from({ length: 257 }, () => "x") },
      { executable: "arbitrary-path" },
      { logBudgetBytes: mediaLimits.ffmpegLogBytes + 1 },
      { logBudgetBytes: 0 },
      { timeoutMs: 0 },
    ] as const;

    for (const override of cases) {
      await expect(
        supervisor.run({
          ...validRequest(cwd),
          ...override,
        } as Parameters<MediaProcessSupervisor["run"]>[0]),
      ).rejects.toThrow(/argv|executable|budget|timeout/iu);
    }
  });

  it("returns a single cancellation without spawning when already aborted", async () => {
    const workspaceRoot = await makeWorkspace();
    const cwd = join(workspaceRoot, "work");
    const candidateRoot = join(workspaceRoot, "candidate-run");
    const candidate = join(candidateRoot, "candidate.mp4");
    await mkdir(cwd);
    await mkdir(candidateRoot, { mode: 0o700 });
    await writeFile(candidate, "partial", "utf8");
    const controller = new AbortController();
    controller.abort();
    const supervisor = new MediaProcessSupervisor({
      runtime: Object.freeze({
        ...runtimeUsingNode(),
        ffmpegPath: join(workspaceRoot, "must-not-spawn"),
      }),
      workspaceRoot,
    });

    const result = await supervisor.run({
      ...validRequest(cwd),
      candidatePaths: [candidate],
      candidateRoot,
      signal: controller.signal,
    });

    expect(result).toEqual({
      diagnostic: {
        code: "MEDIA_CANCELLED",
        correlation_id: correlationId,
        detail: "Media process was cancelled",
        retryable: false,
        stage: "media",
      },
      ok: false,
    });
    await expect(access(candidate)).rejects.toThrow();
    const quarantineName = (await readdir(workspaceRoot)).find((name) =>
      name.startsWith(mediaCandidateQuarantinePolicy.prefix),
    );
    expect(quarantineName).toBeDefined();
    if (quarantineName === undefined) {
      throw new Error("Expected candidate quarantine handoff");
    }
    expect(
      JSON.parse(
        await readFile(
          join(
            workspaceRoot,
            quarantineName,
            mediaCandidateQuarantinePolicy.markerName,
          ),
          "utf8",
        ),
      ),
    ).toEqual({
      kind: "onepix-media-candidate-quarantine",
      version: mediaCandidateQuarantinePolicy.version,
    });
  });

  it("reports cleanup failure when candidate quarantine cannot be handed off", async () => {
    const workspaceRoot = await makeWorkspace();
    const cwd = join(workspaceRoot, "work");
    const candidateRoot = join(workspaceRoot, "candidate-run");
    const candidate = join(candidateRoot, "candidate.mp4");
    await mkdir(cwd);
    await mkdir(candidateRoot, { mode: 0o700 });
    await writeFile(candidate, "partial", "utf8");
    const controller = new AbortController();
    controller.abort();
    const supervisor = new MediaProcessSupervisor(
      {
        runtime: runtimeUsingNode(),
        workspaceRoot,
      },
      {
        renameCandidateRoot: async () => {
          throw new Error("injected rename failure");
        },
      },
    );

    const result = await supervisor.run({
      ...validRequest(cwd),
      candidatePaths: [candidate],
      candidateRoot,
      signal: controller.signal,
    });

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error("Expected candidate cleanup failure");
    }
    expect(result.diagnostic).toMatchObject({
      code: "MEDIA_PROCESS_FAILED",
      detail: "Media candidate cleanup failed",
      retryable: false,
    });
    expect(await readFile(candidate, "utf8")).toBe("partial");
  });

  it("maps candidate marker persistence failures without spawning or exposing filesystem errors", async () => {
    const workspaceRoot = await makeWorkspace();
    const cwd = join(workspaceRoot, "work");
    const candidateRoot = join(workspaceRoot, "candidate-run");
    const candidate = join(candidateRoot, "candidate.mp4");
    await mkdir(cwd);
    await mkdir(candidateRoot, { mode: 0o700 });
    await writeFile(candidate, "partial", "utf8");
    let spawnCalls = 0;
    const supervisor = new MediaProcessSupervisor(
      {
        runtime: runtimeUsingNode(),
        workspaceRoot,
      },
      {
        persistCandidateRoot: async () => {
          throw new Error(`injected persistence failure at ${candidateRoot}`);
        },
        spawn: () => {
          spawnCalls += 1;
          throw new Error("must not spawn");
        },
      },
    );

    const result = await supervisor.run({
      ...validRequest(cwd),
      candidatePaths: [candidate],
      candidateRoot,
    });

    expect(spawnCalls).toBe(0);
    expect(result).toEqual({
      diagnostic: {
        code: "MEDIA_PROCESS_FAILED",
        correlation_id: correlationId,
        detail: "Media candidate cleanup failed",
        retryable: false,
        stage: "media",
      },
      ok: false,
    });
    expect(JSON.stringify(result)).not.toContain(candidateRoot);
    expect(
      JSON.parse(
        await readFile(
          join(
            candidateRoot,
            mediaCandidateQuarantinePolicy.markerName,
          ),
          "utf8",
        ),
      ),
    ).toEqual({
      kind: "onepix-media-candidate-quarantine",
      version: mediaCandidateQuarantinePolicy.version,
    });
  });

  it("persists the candidate marker before rename and the workspace after handoff", async () => {
    const workspaceRoot = await makeWorkspace();
    const cwd = join(workspaceRoot, "work");
    const candidateRoot = join(workspaceRoot, "candidate-run");
    const candidate = join(candidateRoot, "candidate.mp4");
    await mkdir(cwd);
    await mkdir(candidateRoot, { mode: 0o700 });
    await writeFile(candidate, "partial", "utf8");
    const controller = new AbortController();
    controller.abort();
    const events: string[] = [];
    const supervisor = new MediaProcessSupervisor(
      {
        runtime: runtimeUsingNode(),
        workspaceRoot,
      },
      {
        persistCandidateRoot: async (path) => {
          events.push(`persist-root:${path}`);
        },
        renameCandidateRoot: async (source, destination) => {
          events.push(`rename:${source}:${destination}`);
          await renamePath(source, destination);
        },
        persistQuarantineRename: async (workspace, quarantine) => {
          events.push(`persist-workspace:${workspace}:${quarantine}`);
        },
      },
    );

    const result = await supervisor.run({
      ...validRequest(cwd),
      candidatePaths: [candidate],
      candidateRoot,
      signal: controller.signal,
    });

    expect(result.ok).toBe(false);
    expect(events).toHaveLength(3);
    expect(events[0]).toBe(
      `persist-root:${join(await realpath(workspaceRoot), "candidate-run")}`,
    );
    expect(events[1]).toMatch(/^rename:.*candidate-run:.*\.onepix-candidate-cleanup-/u);
    expect(events[2]).toMatch(/^persist-workspace:.*:.*\.onepix-candidate-cleanup-/u);
  });

  it("times out once, terminates gracefully, and cleans owned candidates without retry", async () => {
    const workspaceRoot = await makeWorkspace();
    const cwd = join(workspaceRoot, "work");
    const marker = join(workspaceRoot, "terminated.txt");
    const candidateRoot = join(workspaceRoot, "candidate-run");
    const candidate = join(candidateRoot, "candidate.mp4");
    const launches = join(workspaceRoot, "launches.txt");
    await mkdir(cwd);
    await mkdir(candidateRoot, { mode: 0o700 });
    const supervisor = new MediaProcessSupervisor({
      runtime: runtimeUsingNode(),
      workspaceRoot,
    });
    let settlements = 0;

    const result = await supervisor.run({
      ...validRequest(cwd),
      argv: [fixturePath, "graceful", marker, candidate, launches],
      candidatePaths: [candidate],
      candidateRoot,
      timeoutMs: 1_500,
    }).then((value) => {
      settlements += 1;
      return value;
    });
    await delay(100);

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error("Expected timeout");
    }
    expect(result.diagnostic).toMatchObject({
      code: "MEDIA_TIMEOUT",
      retryable: false,
    });
    expect(await readFile(marker, "utf8")).toBe("terminated");
    expect(await readFile(launches, "utf8")).toBe("1\n");
    await expect(access(candidate)).rejects.toThrow();
    expect(settlements).toBe(1);
  });

  it("retains a bounded redacted stderr tail when a process times out", async () => {
    const workspaceRoot = await makeWorkspace();
    const cwd = join(workspaceRoot, "work");
    const privatePath = join(workspaceRoot, "private-input.wav");
    const privateText = "private timeout narration";
    await mkdir(cwd);
    const supervisor = new MediaProcessSupervisor({
      runtime: runtimeUsingNode(),
      workspaceRoot,
    });

    const result = await supervisor.run({
      ...validRequest(cwd),
      argv: [
        "-e",
        `process.stderr.write(${JSON.stringify(
          `launcher-stage-ready | ${privatePath} | ${privateText}\n`,
        )});setInterval(()=>{},1_000)`,
      ],
      logBudgetBytes: 128,
      timeoutMs: 2_000,
      userText: [privateText],
    });

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error("Expected timeout");
    }
    expect(result.diagnostic).toMatchObject({
      code: "MEDIA_TIMEOUT",
      stderr_tail: expect.stringContaining("launcher-stage-ready"),
    });
    expect(Buffer.byteLength(result.diagnostic.stderr_tail ?? "")).toBeLessThanOrEqual(
      128,
    );
    expect(JSON.stringify(result)).not.toContain(privatePath);
    expect(JSON.stringify(result)).not.toContain(privateText);
    expect(result.diagnostic.stderr_tail).toContain("[REDACTED]");
  });

  it.runIf(process.platform !== "win32")(
    "forces the owned POSIX process group after grace and removes descendants",
    async () => {
      const workspaceRoot = await makeWorkspace();
      const cwd = join(workspaceRoot, "work");
      const pidFile = join(workspaceRoot, "descendant.pid");
      const candidateRoot = join(workspaceRoot, "candidate-run");
      const candidate = join(candidateRoot, "candidate.mp4");
      await mkdir(cwd);
      await mkdir(candidateRoot, { mode: 0o700 });
      let processGroupPid: number | undefined;
      const supervisor = new MediaProcessSupervisor(
        { runtime: runtimeUsingNode(), workspaceRoot },
        {
          spawn: (executable, argv, options) => {
            const child = spawnChild(executable, [...argv], {
              ...options,
              stdio: ["ignore", "pipe", "pipe"],
            }) as ReturnType<MediaProcessSpawn>;
            processGroupPid = child.pid;
            return child;
          },
        },
      );
      const controller = new AbortController();
      const startedAt = Date.now();
      const run = supervisor.run({
        ...validRequest(cwd),
        argv: [fixturePath, "tree", pidFile, candidate],
        candidatePaths: [candidate],
        candidateRoot,
        signal: controller.signal,
        timeoutMs: 10_000,
      });
      const descendantPid = await waitForPositivePidFile(pidFile);

      controller.abort();
      const result = await run;

      expect(result.ok).toBe(false);
      if (result.ok) {
        throw new Error("Expected cancellation");
      }
      expect(result.diagnostic.code).toBe("MEDIA_CANCELLED");
      expect(Date.now() - startedAt).toBeGreaterThanOrEqual(1_400);
      await expect(access(candidate)).rejects.toThrow();
      expect(descendantPid).toBeGreaterThan(0);
      expect(processGroupPid).toBeDefined();
      expect(posixProcessGroupExists(processGroupPid ?? 0)).toBe(false);
    },
    15_000,
  );

  it.runIf(process.platform !== "win32")(
    "waits for close and reports process failure when tree termination fails",
    async () => {
      const workspaceRoot = await makeWorkspace();
      const cwd = join(workspaceRoot, "work");
      const candidateRoot = join(workspaceRoot, "candidate-run");
      const candidate = join(candidateRoot, "candidate.mp4");
      await mkdir(cwd);
      await mkdir(candidateRoot, { mode: 0o700 });
      let terminationCalls = 0;
      let childPid: number | undefined;
      const supervisor = new MediaProcessSupervisor(
        {
          runtime: runtimeUsingNode(),
          workspaceRoot,
        },
        {
          terminateProcessTree: async (child) => {
            terminationCalls += 1;
            childPid = child.pid;
            child.emit("error", new Error("injected kill error"));
            if (childPid !== undefined) {
              setTimeout(() => {
                child.kill("SIGKILL");
              }, 200);
            }
            throw new Error("injected termination failure");
          },
        },
      );
      const controller = new AbortController();
      const run = supervisor.run({
        ...validRequest(cwd),
        argv: [fixturePath, "hang", candidate],
        candidatePaths: [candidate],
        candidateRoot,
        signal: controller.signal,
        timeoutMs: 10_000,
      });
      await waitForFile(candidate);
      const abortedAt = Date.now();

      controller.abort();
      const result = await run;

      expect(Date.now() - abortedAt).toBeGreaterThanOrEqual(150);
      expect(terminationCalls).toBe(1);
      expect(result.ok).toBe(false);
      if (result.ok) {
        throw new Error("Expected termination failure");
      }
      expect(result.diagnostic).toMatchObject({
        code: "MEDIA_PROCESS_FAILED",
        detail: "Media process termination failed",
        retryable: false,
      });
      expect(childPid).toBeDefined();
      if (childPid !== undefined) {
        expect(processExists(childPid)).toBe(false);
      }
      await expect(access(candidate)).rejects.toThrow();
    },
    8_000,
  );

  it.runIf(process.platform !== "win32")(
    "settles a termination failure without cleaning candidates owned by a live process",
    async () => {
      const workspaceRoot = await makeWorkspace();
      const cwd = join(workspaceRoot, "work");
      const candidateRoot = join(workspaceRoot, "candidate-run");
      const candidate = join(candidateRoot, "candidate.mp4");
      await mkdir(cwd);
      await mkdir(candidateRoot, { mode: 0o700 });
      let child: ReturnType<typeof spawnChild> | undefined;
      const supervisor = new MediaProcessSupervisor(
        {
          runtime: runtimeUsingNode(),
          workspaceRoot,
        },
        {
          terminateProcessTree: async (ownedChild) => {
            child = ownedChild;
            throw new Error("injected permanent termination failure");
          },
        },
      );
      const controller = new AbortController();
      const run = supervisor.run({
        ...validRequest(cwd),
        argv: [fixturePath, "hang", candidate],
        candidatePaths: [candidate],
        candidateRoot,
        signal: controller.signal,
        timeoutMs: 10_000,
      });
      await waitForFile(candidate);

      controller.abort();
      const settlement = await Promise.race([
        run.then((result) => ({ kind: "result" as const, result })),
        delay(2_000).then(() => ({ kind: "timeout" as const })),
      ]);
      if (settlement.kind === "timeout") {
        child?.kill("SIGKILL");
        await run;
      }

      expect(settlement.kind).toBe("result");
      if (settlement.kind !== "result") {
        throw new Error("Termination failure did not settle");
      }
      expect(settlement.result).toMatchObject({
        diagnostic: {
          code: "MEDIA_PROCESS_FAILED",
          detail: "Media process termination failed",
        },
        ok: false,
      });
      expect(await readFile(candidate, "utf8")).toBe("candidate");
      expect(child).toBeDefined();
      child?.kill("SIGKILL");
      if (child?.pid !== undefined) {
        await waitForProcessExit(child.pid);
      }
      await waitForPathMissing(candidate);
    },
    8_000,
  );

  it("validates candidate ownership before process execution", async () => {
    const workspaceRoot = await makeWorkspace();
    const outsideRoot = await makeWorkspace();
    const cwd = join(workspaceRoot, "work");
    const linkedParent = join(workspaceRoot, "linked-output");
    const validRoot = join(workspaceRoot, "candidate-run");
    await mkdir(cwd);
    await mkdir(validRoot, { mode: 0o700 });
    await symlink(outsideRoot, linkedParent, "dir");
    const supervisor = new MediaProcessSupervisor({
      runtime: runtimeUsingNode(),
      workspaceRoot,
    });

    for (const [candidateRoot, candidate] of [
      [validRoot, join(outsideRoot, "candidate.mp4")],
      [outsideRoot, join(outsideRoot, "candidate.mp4")],
      [linkedParent, join(linkedParent, "candidate.mp4")],
      [workspaceRoot, join(workspaceRoot, "candidate.mp4")],
      ["relative-root", "relative.mp4"],
    ] as const) {
      await expect(
        supervisor.run({
          ...validRequest(cwd),
          candidatePaths: [candidate],
          candidateRoot,
        }),
      ).rejects.toThrow(/candidate|workspace|absolute/iu);
    }
  });

  it.runIf(process.platform !== "win32")(
    "requires the candidate root to be owned by Utility with mode 0700",
    async () => {
      const workspaceRoot = await makeWorkspace();
      const cwd = join(workspaceRoot, "work");
      const candidateRoot = join(workspaceRoot, "candidate-run");
      const candidate = join(candidateRoot, "candidate.mp4");
      await mkdir(cwd);
      await mkdir(candidateRoot, { mode: 0o000 });
      const supervisor = new MediaProcessSupervisor({
        runtime: runtimeUsingNode(),
        workspaceRoot,
      });

      try {
        await expect(
          supervisor.run({
            ...validRequest(cwd),
            candidatePaths: [candidate],
            candidateRoot,
          }),
        ).rejects.toThrow(/candidate root/iu);
      } finally {
        await chmod(candidateRoot, 0o700);
      }
    },
  );

  it("never follows a swapped candidate parent outside the workspace while cancelling", async () => {
    const workspaceRoot = await makeWorkspace();
    const outsideRoot = await makeWorkspace();
    const cwd = join(workspaceRoot, "work");
    const outputRoot = join(workspaceRoot, "output");
    const candidate = join(outputRoot, "candidate.mp4");
    const outsideCandidate = join(outsideRoot, "candidate.mp4");
    await mkdir(cwd);
    await mkdir(outputRoot, { mode: 0o700 });
    await writeFile(outsideCandidate, "outside-sentinel", "utf8");
    const supervisor = new MediaProcessSupervisor({
      runtime: runtimeUsingNode(),
      workspaceRoot,
    });
    const controller = new AbortController();
    const run = supervisor.run({
      ...validRequest(cwd),
      argv: [fixturePath, "hang", candidate],
      candidatePaths: [candidate],
      candidateRoot: outputRoot,
      signal: controller.signal,
      timeoutMs: 10_000,
    });
    await waitForFile(candidate);
    await rm(candidate);
    await rm(outputRoot, { recursive: true });
    await symlink(outsideRoot, outputRoot, "dir");

    controller.abort();
    const result = await run;

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error("Expected cancellation");
    }
    expect(result.diagnostic.code).toBe("MEDIA_CANCELLED");
    expect(await readFile(outsideCandidate, "utf8")).toBe("outside-sentinel");
  });

  it("atomically quarantines an opaque candidate root for workspace cleanup", async () => {
    const workspaceRoot = await makeWorkspace();
    const outsideRoot = await makeWorkspace();
    const cwd = join(workspaceRoot, "work");
    const candidateRoot = join(workspaceRoot, "candidate-run");
    const candidate = join(candidateRoot, "candidate.mp4");
    const outsideCandidate = join(outsideRoot, "candidate.mp4");
    await mkdir(cwd);
    await mkdir(candidateRoot, { mode: 0o700 });
    await writeFile(outsideCandidate, "outside-sentinel", "utf8");
    let renameCalls = 0;
    const supervisor = new MediaProcessSupervisor(
      {
        runtime: runtimeUsingNode(),
        workspaceRoot,
      },
      {
        renameCandidateRoot: async (source, destination) => {
          renameCalls += 1;
          await rm(source, { force: true, recursive: true });
          await symlink(outsideRoot, source, "dir");
          await renamePath(source, destination);
        },
      },
    );
    const controller = new AbortController();
    const run = supervisor.run({
      ...validRequest(cwd),
      argv: [fixturePath, "hang", candidate],
      candidatePaths: [candidate],
      candidateRoot,
      signal: controller.signal,
      timeoutMs: 10_000,
    });
    await waitForFile(candidate);

    controller.abort();
    const result = await run;

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error("Expected cancellation");
    }
    expect(result.diagnostic.code).toBe("MEDIA_CANCELLED");
    expect(renameCalls).toBe(1);
    expect(await readFile(outsideCandidate, "utf8")).toBe("outside-sentinel");
  });

  it("uses the canonical candidate root when an alias parent changes before cleanup", async () => {
    const workspaceRoot = await makeWorkspace();
    const aliasOwner = await makeWorkspace();
    const outsideRoot = await makeWorkspace();
    const cwd = join(workspaceRoot, "work");
    const canonicalCandidateRoot = join(workspaceRoot, "candidate-run");
    const canonicalCandidate = join(
      canonicalCandidateRoot,
      "candidate.mp4",
    );
    const alias = join(aliasOwner, "workspace-alias");
    const requestedCandidateRoot = join(alias, "candidate-run");
    const outsideCandidateRoot = join(outsideRoot, "candidate-run");
    const outsideCandidate = join(outsideCandidateRoot, "outside.txt");
    await mkdir(cwd);
    await mkdir(canonicalCandidateRoot, { mode: 0o700 });
    await mkdir(outsideCandidateRoot, { mode: 0o700 });
    await writeFile(outsideCandidate, "outside-sentinel", "utf8");
    await symlink(workspaceRoot, alias, "dir");
    const supervisor = new MediaProcessSupervisor({
      runtime: runtimeUsingNode(),
      workspaceRoot,
    });
    const controller = new AbortController();
    const run = supervisor.run({
      ...validRequest(cwd),
      argv: [fixturePath, "hang", canonicalCandidate],
      candidatePaths: [canonicalCandidate],
      candidateRoot: requestedCandidateRoot,
      signal: controller.signal,
      timeoutMs: 10_000,
    });
    await waitForFile(canonicalCandidate);
    await rm(alias);
    await symlink(outsideRoot, alias, "dir");

    controller.abort();
    const result = await run;

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error("Expected cancellation");
    }
    expect(result.diagnostic.code).toBe("MEDIA_CANCELLED");
    expect(await readFile(outsideCandidate, "utf8")).toBe("outside-sentinel");
    await expect(access(canonicalCandidate)).rejects.toThrow();
  });

  it("builds a PID-independent Windows Job Object launcher", () => {
    const processScript = createWindowsJobProcessScript();
    const typeDefinition = createWindowsJobProcessTypeDefinition();
    const compiler = createWindowsJobCompilerInvocation(
      "C:\\Windows",
      "C:\\Temp\\onepix-job.cs",
      "C:\\Temp\\onepix-job.dll",
    );

    expect(compiler).toEqual({
      argv: [
        "/nologo",
        "/target:library",
        "/out:C:\\Temp\\onepix-job.dll",
        "C:\\Temp\\onepix-job.cs",
      ],
      executable:
        "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe",
    });
    expect(typeDefinition).toContain("CreateJobObject");
    expect(typeDefinition).toContain("JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE");
    expect(typeDefinition).toContain("CREATE_SUSPENDED");
    expect(typeDefinition).toContain("CreateProcessW");
    expect(typeDefinition).toMatch(
      /DllImport\("kernel32\.dll", CharSet = CharSet\.Unicode, ExactSpelling = true, SetLastError = true\)\]\s+private static extern bool CreateProcessW/u,
    );
    expect(typeDefinition).toContain("AssignProcessToJobObject");
    expect(typeDefinition).toContain("ResumeThread");

    expect(processScript).toContain("[System.Reflection.Assembly]::Load");
    expect(processScript).not.toContain("[Console]::In");
    expect(processScript).toContain("[Console]::OpenStandardInput()");
    expect(processScript).toContain("Read-OnePixExact");
    expect(processScript.indexOf("onepix-job-ready")).toBeGreaterThanOrEqual(0);
    expect(processScript.indexOf("onepix-job-stage:script-started")).toBeLessThan(
      processScript.indexOf("onepix-job-ready"),
    );
    expect(processScript.indexOf("onepix-job-ready")).toBeLessThan(
      processScript.indexOf("[Console]::OpenStandardInput()"),
    );
    expect(processScript).not.toContain("ReadToEnd");
    expect(processScript).not.toContain("Add-Type");
    expect(processScript).not.toContain("ONEPIX_WINDOWS_JOB_ASSEMBLY");
    expect(processScript).not.toContain("CreateJobObject");
    expect(processScript).toContain("Substring(0, 8)");
    expect(processScript).toContain("[Convert]::FromBase64String");
    expect(processScript).toContain("UTF8Encoding");
    expect(processScript).toContain("$envelope.assembly");
    expect(processScript).toContain("$envelope.payload");
    expect(processScript).toContain("$env:ONEPIX_WINDOWS_JOB_TRACE -eq '1'");
    for (const stage of [
      "script-started",
      "assembly-loaded",
      "payload-decoded",
    ]) {
      expect(processScript).toContain(`onepix-job-stage:${stage}`);
    }
    for (const stage of [
      "job-created",
      "job-configured",
      "job-assigned",
      "process-created",
      "process-resumed",
      "process-exited",
    ]) {
      expect(typeDefinition).toContain(`onepix-job-stage:${stage}`);
    }
    expect(`${processScript}\n${typeDefinition}`).not.toMatch(
      /Get-CimInstance|Stop-Process|taskkill|cmd(?:\\.exe)?|ProcessId/iu,
    );
  });

  it("encodes one Windows launcher envelope with exact assembly and payload bytes", () => {
    const prepared = preparedWindowsJobAssembly("reviewed-assembly");
    const options: MediaProcessSpawnOptions = Object.freeze({
      cwd: "C:\\工作目录",
      detached: false,
      env: Object.freeze({ ONEPIX_VALUE: "一素" }),
      shell: false,
      stdio: Object.freeze(["ignore", "pipe", "pipe"] as const),
      windowsHide: true,
    });

    const input = createWindowsJobProcessInput(
      prepared.assembly,
      "C:\\工具\\ffmpeg.exe",
      Object.freeze(["-i", "输入.mp4"]),
      options,
      5,
    );

    expect(input).toEqual(expect.any(String));
    expect(input.endsWith("\n")).toBe(false);
    const frame = input;
    expect(frame).not.toContain("\n");
    const encodedLength = Number.parseInt(frame.slice(0, 8), 16);
    const encodedEnvelope = frame.slice(8);
    expect(encodedLength).toBe(encodedEnvelope.length);
    expect(JSON.parse(
      Buffer.from(encodedEnvelope, "base64").toString("utf8"),
    )).toEqual({
      assembly: prepared.assembly.base64,
      payload: {
        argv: ["-i", "输入.mp4"],
        cwd: "C:\\工作目录",
        environment: { ONEPIX_VALUE: "一素" },
        executable: "C:\\工具\\ffmpeg.exe",
        stdinLength: 5,
      },
    });
  });

  it("builds a trusted Windows launcher environment separately from the target", () => {
    expect(
      createWindowsJobLauncherEnvironment(
        "C:\\Temp",
        "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
        "C:\\Windows",
        true,
      ),
    ).toEqual({
      ONEPIX_WINDOWS_JOB_TRACE: "1",
      Path:
        "C:\\Windows\\System32\\WindowsPowerShell\\v1.0;" +
        "C:\\Windows\\System32",
      SystemRoot: "C:\\Windows",
      TEMP: "C:\\Temp",
      TMP: "C:\\Temp",
      WINDIR: "C:\\Windows",
    });
  });

  it("waits for Windows readiness then streams one framed binary payload and EOF", async () => {
    const sendInput = (
      processSupervisorModule as unknown as {
        sendWindowsJobProcessInputAfterReady?: (
          child: unknown,
          input: string,
          binaryInput: Uint8Array,
          trace?: (stage: string) => void,
        ) => Promise<boolean>;
      }
    ).sendWindowsJobProcessInputAfterReady;
    const stages: string[] = [];
    const stderr = new EventEmitter();
    const stdin = new PassThrough({ highWaterMark: 4 });
    const observed: Buffer[] = [];
    stdin.on("data", (chunk: Buffer) => observed.push(Buffer.from(chunk)));
    const child = Object.assign(new EventEmitter(), { stderr, stdin });

    expect(sendInput).toBeTypeOf("function");
    const input = "00000008dGVzdA==";
    const binary = new Uint8Array([0x00, 0xff, 0x0a, 0x41, 0x42]);
    const sent = sendInput?.(child, input, binary, (stage) => stages.push(stage));
    expect(observed).toEqual([]);

    stderr.emit("data", Buffer.from("onepix-job-"));
    expect(observed).toEqual([]);
    stderr.emit("data", Buffer.from("ready\r\n"));
    await expect(sent).resolves.toBe(true);
    expect(Buffer.concat(observed)).toEqual(
      Buffer.concat([Buffer.from(input, "ascii"), Buffer.from(binary)]),
    );
    expect(stdin.writableEnded).toBe(true);
    expect(stages).toContain("onepix-job-input:ready");
    expect(stages).toContain("onepix-job-input:completed");
  }, 1_000);

  it("consumes a framed Windows stdin write error", async () => {
    const sendInput = (
      processSupervisorModule as unknown as {
        sendWindowsJobProcessInputAfterReady?: (
          child: unknown,
          input: string,
          binaryInput: Uint8Array,
        ) => Promise<boolean>;
      }
    ).sendWindowsJobProcessInputAfterReady;
    const stderr = new EventEmitter();
    const stdin = new Writable({
      write(_chunk, _encoding, callback) {
        callback(new Error("private injected write failure"));
      },
    });
    const child = Object.assign(new EventEmitter(), { stderr, stdin });

    const sent = sendInput?.(
      child,
      "00000008dGVzdA==",
      new Uint8Array([1, 2, 3]),
    );
    stderr.emit("data", Buffer.from("onepix-job-ready\n"));

    await expect(sent).resolves.toBe(false);
  });

  it("removes only the internal Windows launcher readiness line", () => {
    const stripReady = (
      processSupervisorModule as unknown as {
        stripWindowsJobReadyMarker?: (stderr: string) => string;
      }
    ).stripWindowsJobReadyMarker;

    expect(stripReady).toBeTypeOf("function");
    expect(stripReady?.("onepix-job-ready\r\nfixture stderr")).toBe(
      "fixture stderr",
    );
    expect(
      stripReady?.(
        "onepix-job-stage:script-started\r\nonepix-job-ready\r\nfixture stderr",
      ),
    ).toBe("onepix-job-stage:script-started\r\nfixture stderr");
    expect(stripReady?.("fixture stderr")).toBe("fixture stderr");
    expect(stripReady?.("prefix onepix-job-ready\r\nfixture stderr")).toBe(
      "prefix onepix-job-ready\r\nfixture stderr",
    );
  });

  it("shares one Windows assembly preparation and retries only after invalidation", async () => {
    const prepared = preparedWindowsJobAssembly("a");
    let compileCalls = 0;
    let valid = true;
    const cache = new WindowsJobAssemblyCache({
      compile: async () => {
        compileCalls += 1;
        return prepared;
      },
      verify: async () => valid,
    });

    const [first, second] = await Promise.all([
      cache.prepare(),
      cache.prepare(),
    ]);

    expect(first).toEqual(prepared);
    expect(second).toBe(first);
    expect(compileCalls).toBe(1);
    expect(await cache.prepare()).toBe(first);
    expect(compileCalls).toBe(1);

    valid = false;
    await expect(cache.prepare()).resolves.toEqual(prepared);
    expect(compileCalls).toBe(2);
  });

  it("retries Windows assembly preparation after a failed compilation", async () => {
    const prepared = preparedWindowsJobAssembly("a");
    let compileCalls = 0;
    const cache = new WindowsJobAssemblyCache({
      compile: async () => {
        compileCalls += 1;
        if (compileCalls === 1) {
          throw new Error("compile failed");
        }
        return prepared;
      },
      verify: async () => true,
    });

    await expect(cache.prepare()).rejects.toThrow("compile failed");
    await expect(cache.prepare()).resolves.toEqual(prepared);
    expect(compileCalls).toBe(2);
  });

  it("verifies immutable cached Windows assembly bytes", async () => {
    const prepared = preparedWindowsJobAssembly("reviewed-assembly");

    await expect(verifyWindowsJobAssembly(prepared)).resolves.toBe(true);
    await expect(verifyWindowsJobAssembly(Object.freeze({
      ...prepared,
      assembly: Object.freeze({
        ...prepared.assembly,
        sha256: "a".repeat(64),
      }),
    }))).resolves.toBe(false);
  });

  it("fails a compiler timeout until the direct compiler confirms exit", async () => {
    let killCalls = 0;
    const child = {
      kill: () => {
        killCalls += 1;
        return true;
      },
    };
    const exit = new Promise<never>(() => {});

    await expect(waitForWindowsJobCompilerExit(
      child,
      exit,
      1,
      5,
    )).rejects.toThrow("compiler did not exit");
    expect(killCalls).toBe(1);
  });

  it("starts the media timeout after launcher preparation", async () => {
    const workspaceRoot = await makeWorkspace();
    const cwd = join(workspaceRoot, "work");
    await mkdir(cwd);
    let preparationFinishedAt = 0;
    let spawnStartedAt = 0;
    const supervisor = new MediaProcessSupervisor(
      { runtime: runtimeUsingNode(), workspaceRoot },
      {
        prepareSpawn: async () => {
          await delay(1_100);
          preparationFinishedAt = Date.now();
          return Object.freeze({ redactionRoots: Object.freeze([]) });
        },
        spawn: (executable, argv, options) => {
          spawnStartedAt = Date.now();
          return spawnChild(executable, [...argv], {
            ...options,
            stdio: ["ignore", "pipe", "pipe"],
          }) as ReturnType<MediaProcessSpawn>;
        },
      },
    );

    const result = await supervisor.run({
      ...validRequest(cwd),
      timeoutMs: 1_000,
    });

    expect(result.ok).toBe(true);
    expect(spawnStartedAt).toBeGreaterThanOrEqual(preparationFinishedAt);
  }, 5_000);

  it("does not spawn when cancellation arrives during launcher preparation", async () => {
    const workspaceRoot = await makeWorkspace();
    const cwd = join(workspaceRoot, "work");
    await mkdir(cwd);
    let resolvePreparation!: (value: MediaProcessSpawnPreparation) => void;
    const preparation = new Promise<MediaProcessSpawnPreparation>((resolve) => {
      resolvePreparation = resolve;
    });
    let markPreparationStarted!: () => void;
    const preparationStarted = new Promise<void>((resolve) => {
      markPreparationStarted = resolve;
    });
    let spawnCalls = 0;
    const supervisor = new MediaProcessSupervisor(
      { runtime: runtimeUsingNode(), workspaceRoot },
      {
        prepareSpawn: async () => {
          markPreparationStarted();
          return preparation;
        },
        spawn: () => {
          spawnCalls += 1;
          throw new Error("must not spawn");
        },
      },
    );
    const controller = new AbortController();
    const run = supervisor.run({
      ...validRequest(cwd),
      signal: controller.signal,
    });

    await preparationStarted;
    controller.abort();
    const settlement = await Promise.race([
      run.then((result) => ({ kind: "result" as const, result })),
      delay(500).then(() => ({ kind: "timeout" as const })),
    ]);
    resolvePreparation(Object.freeze({
      redactionRoots: Object.freeze([]),
    }));
    if (settlement.kind === "timeout") {
      await run;
    }

    expect(settlement).toMatchObject({
      kind: "result",
      result: {
      diagnostic: { code: "MEDIA_CANCELLED" },
      ok: false,
      },
    });
    expect(spawnCalls).toBe(0);
  });

  it.runIf(process.platform === "win32")(
    "emits bounded Windows launcher stages when tracing is enabled",
    async () => {
      const previousTrace = process.env.ONEPIX_WINDOWS_JOB_TRACE;
      process.env.ONEPIX_WINDOWS_JOB_TRACE = "1";
      try {
        const workspaceRoot = await makeWorkspace();
        const cwd = join(workspaceRoot, "work");
        await mkdir(cwd);
        const supervisor = new MediaProcessSupervisor({
          runtime: runtimeUsingNode(),
          workspaceRoot,
        });

        const result = await supervisor.run({
          ...validRequest(cwd),
          timeoutMs: 20_000,
        });

        expect(result, JSON.stringify(result)).toMatchObject({
          exitCode: 0,
          ok: true,
          stderr: expect.stringContaining("onepix-job-stage:process-exited"),
        });
        expect(JSON.stringify(result)).not.toContain(workspaceRoot);
      } finally {
        if (previousTrace === undefined) {
          delete process.env.ONEPIX_WINDOWS_JOB_TRACE;
        } else {
          process.env.ONEPIX_WINDOWS_JOB_TRACE = previousTrace;
        }
      }
    },
    30_000,
  );

  it.runIf(process.platform === "win32")(
    "cleans a real Windows descendant tree",
    async () => {
      const workspaceRoot = await makeWorkspace();
      const cwd = join(workspaceRoot, "work");
      const pidFile = join(workspaceRoot, "descendant.pid");
      await mkdir(cwd);
      const supervisor = new MediaProcessSupervisor({
        runtime: runtimeUsingNode(),
        workspaceRoot,
      });
      const controller = new AbortController();
      const run = supervisor.run({
        ...validRequest(cwd),
        argv: [fixturePath, "tree", pidFile],
        signal: controller.signal,
        timeoutMs: 10_000,
      });
      const descendantPid = await waitForPositivePidFile(pidFile);

      controller.abort();
      await run;
      await waitForProcessExit(descendantPid);
      expect(processExists(descendantPid)).toBe(false);
    },
    10_000,
  );

  it.runIf(process.platform === "win32")(
    "consumes a chunked Windows launcher frame without waiting for stdin EOF",
    async () => {
      const workspaceRoot = await makeWorkspace();
      const preparation = await prepareWindowsJobLauncher();
      if (preparation.assembly === undefined) {
        throw new Error("Windows launcher assembly is unavailable");
      }
      const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
      const input = createWindowsJobProcessInput(
        preparation.assembly,
        process.execPath,
        Object.freeze(["-e", "process.exit(0)"]),
        windowsLauncherTestOptions(workspaceRoot, systemRoot),
      );

      const result = await runWindowsLauncherScript(
        workspaceRoot,
        [input.slice(0, 3), input.slice(3, 11), input.slice(11)],
        false,
      );

      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stderr).toContain("onepix-job-stage:assembly-loaded");
      expect(result.stderr).toContain("onepix-job-stage:process-exited");
    },
    30_000,
  );

  it.runIf(process.platform === "win32")(
    "rejects a Windows launcher frame that ends before its declared length",
    async () => {
      const workspaceRoot = await makeWorkspace();
      const preparation = await prepareWindowsJobLauncher();
      if (preparation.assembly === undefined) {
        throw new Error("Windows launcher assembly is unavailable");
      }
      const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
      const input = createWindowsJobProcessInput(
        preparation.assembly,
        process.execPath,
        Object.freeze(["-e", "process.exit(0)"]),
        windowsLauncherTestOptions(workspaceRoot, systemRoot),
      );

      const result = await runWindowsLauncherScript(
        workspaceRoot,
        [`${input.slice(0, -2)}\n`],
        true,
      );

      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain(
        "Incomplete onePix Windows Job Object input",
      );
    },
    30_000,
  );
});

async function makeWorkspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "onepix-supervisor-"));
  roots.push(root);
  await mkdir(join(root, ".tmp"));
  return root;
}

function runtimeUsingNode(): VerifiedFfmpegRuntime {
  return Object.freeze({
    ffmpegPath: process.execPath,
    ffprobePath: process.execPath,
    metadata: Object.freeze({
      capabilities: Object.freeze({
        decoders: Object.freeze(["aac", "h264"] as const),
        encoders: Object.freeze(["aac", "libx264"] as const),
        ffprobeJson: true as const,
        filters: Object.freeze([
          "aloop",
          "amix",
          "apad",
          "atrim",
          "overlay",
          "pad",
          "scale",
        ] as const),
        formats: Object.freeze(["image2", "mp4"] as const),
      }),
      ffmpegVersion: "8.0.1" as const,
      ffprobeVersion: "8.0.1" as const,
      provider: "development-cache" as const,
      target: "darwin-arm64" as const,
    }),
  });
}

function validRequest(
  cwd: string,
): Parameters<MediaProcessSupervisor["run"]>[0] {
  return {
    argv: [fixturePath, "inspect"],
    correlationId,
    cwd,
    executable: "ffmpeg",
    logBudgetBytes: 4_096,
    signal: new AbortController().signal,
    timeoutMs: 2_000,
  };
}

function preparedWindowsJobAssembly(value: string) {
  const bytes = Buffer.from(value, "utf8");
  return Object.freeze({
    assembly: Object.freeze({
      base64: bytes.toString("base64"),
      sha256: createHash("sha256").update(bytes).digest("hex"),
      size: bytes.byteLength,
    }),
    redactionRoots: Object.freeze([]),
  });
}

function windowsLauncherTestOptions(
  cwd: string,
  systemRoot: string,
): MediaProcessSpawnOptions {
  return Object.freeze({
    cwd,
    detached: false,
    env: Object.freeze({
      SystemRoot: systemRoot,
      TEMP: cwd,
      TMP: cwd,
      WINDIR: systemRoot,
    }),
    shell: false,
    stdio: Object.freeze(["ignore", "pipe", "pipe"] as const),
    windowsHide: true,
  });
}

async function runWindowsLauncherScript(
  cwd: string,
  chunks: readonly string[],
  closeStdin: boolean,
): Promise<{
  readonly exitCode: number | null;
  readonly stderr: string;
  readonly stdout: string;
}> {
  const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
  const powershell = join(
    systemRoot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const child = spawnChild(
    powershell,
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      createWindowsJobProcessScript(),
    ],
    {
      cwd,
      env: createWindowsJobLauncherEnvironment(
        cwd,
        powershell,
        systemRoot,
        true,
      ),
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    },
  );
  let stderr = "";
  let stdout = "";
  let markScriptStarted!: () => void;
  const scriptStarted = new Promise<void>((resolveStarted) => {
    markScriptStarted = resolveStarted;
  });
  let spawnError: Error | undefined;
  child.stderr.setEncoding("utf8");
  child.stdout.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
    if (stderr.includes("onepix-job-stage:script-started")) {
      markScriptStarted();
    }
  });
  child.stdout.on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stdin.on("error", () => {});
  child.once("error", (error) => {
    spawnError = error;
  });
  const closed = new Promise<number | null>((resolveClosed) => {
    child.once("close", (exitCode) => resolveClosed(exitCode));
  });
  const deadline = Date.now() + 20_000;

  const readiness = await settleBeforeWindowsLauncherDeadline(
    () => Promise.race([
      scriptStarted.then(() => ({ kind: "started" as const })),
      closed.then((exitCode) => ({ kind: "closed" as const, exitCode })),
    ]),
    deadline,
  );
  if (
    readiness.kind === "timeout" ||
    readiness.value.kind !== "started"
  ) {
    if (readiness.kind === "timeout") {
      await stopWindowsLauncherChild(child, closed);
    } else {
      child.stdin.destroy();
    }
    throw spawnError ?? new Error(
      `Windows launcher did not start: ${stderr}`,
    );
  }
  try {
    for (const chunk of chunks) {
      const write = await settleBeforeWindowsLauncherDeadline(
        () => writeWindowsLauncherChunk(child.stdin, chunk),
        deadline,
      );
      if (write.kind === "timeout") {
        throw new Error("Timed out writing Windows launcher input");
      }
      await delay(25);
    }
  } catch (error) {
    await stopWindowsLauncherChild(child, closed);
    throw error;
  }
  if (closeStdin) {
    child.stdin.end();
  }
  const outcome = await settleBeforeWindowsLauncherDeadline(
    () => closed,
    deadline,
  );
  if (outcome.kind === "timeout") {
    await stopWindowsLauncherChild(child, closed);
    throw new Error("Timed out waiting for Windows launcher script");
  }
  child.stdin.destroy();
  if (spawnError !== undefined) {
    throw spawnError;
  }
  return Object.freeze({
    exitCode: outcome.value,
    stderr,
    stdout,
  });
}

async function stopWindowsLauncherChild(
  child: ChildProcessWithoutNullStreams,
  closed: Promise<number | null>,
): Promise<void> {
  child.stdin.destroy();
  const killRequested = child.kill("SIGKILL");
  const settled = await settleBeforeWindowsLauncherDeadline(
    () => closed,
    Date.now() + 2_000,
  );
  if (settled.kind === "timeout") {
    throw new Error(
      `Windows launcher cleanup did not close (kill requested: ${killRequested})`,
    );
  }
}

async function settleBeforeWindowsLauncherDeadline<T>(
  operation: () => Promise<T>,
  deadline: number,
): Promise<
  | { readonly kind: "completed"; readonly value: T }
  | { readonly kind: "timeout" }
> {
  const remainingMs = deadline - Date.now();
  if (remainingMs <= 0) {
    return Object.freeze({ kind: "timeout" });
  }
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<{ readonly kind: "timeout" }>((resolveTimeout) => {
    timer = setTimeout(() => {
      resolveTimeout(Object.freeze({ kind: "timeout" }));
    }, remainingMs);
  });
  try {
    return await Promise.race([
      operation().then((value) => Object.freeze({
        kind: "completed" as const,
        value,
      })),
      timeout,
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

function writeWindowsLauncherChunk(
  stdin: Writable,
  chunk: string,
): Promise<void> {
  return new Promise((resolveWrite, rejectWrite) => {
    stdin.write(chunk, "ascii", (error) => {
      if (error === null || error === undefined) {
        resolveWrite();
      } else {
        rejectWrite(error);
      }
    });
  });
}

async function waitForFile(path: string): Promise<string> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    try {
      return await readFile(path, "utf8");
    } catch {
      await delay(20);
    }
  }
  throw new Error(`Timed out waiting for fixture file ${path}`);
}

async function waitForPositivePidFile(path: string): Promise<number> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    try {
      const value = (await readFile(path, "utf8")).trim();
      if (/^[1-9]\d*$/u.test(value)) {
        return Number(value);
      }
    } catch {
      // The fixture has not created the PID file yet.
    }
    await delay(20);
  }
  throw new Error(`Timed out waiting for positive fixture PID ${path}`);
}

async function waitForPathMissing(path: string): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    try {
      await access(path);
      await delay(20);
    } catch {
      return;
    }
  }
  throw new Error(`Timed out waiting for fixture path cleanup ${path}`);
}

async function waitForProcessExit(
  pid: number,
  timeoutMs = 5_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && processExists(pid)) {
    await delay(20);
  }
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function posixProcessGroupExists(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolveDelay) => {
    setTimeout(resolveDelay, milliseconds);
  });
}
