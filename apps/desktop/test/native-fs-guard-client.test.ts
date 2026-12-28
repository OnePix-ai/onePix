import { createHash } from "node:crypto";
import type { ChildProcessWithoutNullStreams, SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  NativeFsGuardClient,
  NativeFsGuardClientError,
  type NativeFsGuardArtifact,
  type NativeFsGuardOutcome,
} from "../src/native-fs-guard/client.js";
import { runWindowsNativeFsGuardSelfVerification } from "../src/native-fs-guard/resolver.js";
import {
  NATIVE_FS_GUARD_MANIFEST_RELATIVE_PATH,
  type NativeFsGuardRuntimeTarget,
} from "../src/native-fs-guard/manifest.js";
import {
  NATIVE_FS_GUARD_MAX_PUBLICATION_BYTES,
  canonicalNativeManifestSha256,
  parseNativeFsGuardOutputFrame,
} from "../src/native-fs-guard/protocol.js";

interface TestSpawnCall {
  readonly args: readonly string[];
  readonly command: string;
  readonly options: SpawnOptions;
}

const testSpawn = vi.hoisted(() => {
  // The shared record-lease setup imports the resolver before this mock.
  vi.resetModules();
  return ({
  calls: [] as TestSpawnCall[],
  children: [] as ChildProcessWithoutNullStreams[],
  inheritedStreamListeners: new WeakMap<ChildProcessWithoutNullStreams, readonly (readonly unknown[])[]>(),
  factory: undefined as ((call: TestSpawnCall) => ChildProcessWithoutNullStreams) | undefined,
  fixture: "",
  modeArgv: [] as string[],
  onSpawn: undefined as ((call: TestSpawnCall) => void) | undefined,
  });
});

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn(command: string, args: readonly string[] = [], options: SpawnOptions = {}) {
      const call = Object.freeze({ args: Object.freeze([...args]), command, options });
      testSpawn.calls.push(call);
      testSpawn.onSpawn?.(call);
      const child = testSpawn.factory !== undefined
        ? testSpawn.factory(call)
        : actual.spawn(
            process.execPath,
            [testSpawn.fixture, ...args, ...testSpawn.modeArgv],
            options,
          ) as ChildProcessWithoutNullStreams;
      testSpawn.children.push(child);
      testSpawn.inheritedStreamListeners.set(child, [
        child.stdout.listeners("data"), child.stdout.listeners("error"),
        child.stderr.listeners("data"), child.stderr.listeners("error"),
      ]);
      return child;
    },
  };
});

const fixture = join(dirname(fileURLToPath(import.meta.url)), "fixtures/fake-native-fs-guard.mjs");
const roots: string[] = [];
const bytes = new TextEncoder().encode("hello native guard");
const digest = createHash("sha256").update(bytes).digest("hex");

function artifacts(read = vi.fn(async () => bytes)): readonly NativeFsGuardArtifact[] {
  return [{ byteCount: bytes.byteLength, index: 0, read, relativePath: "视频/final.mp4", sha256: digest }];
}

function publishRequest(projectId = "project-a") {
  const specifications = [{
    byte_count: bytes.byteLength,
    index: 0,
    relative_path: "视频/final.mp4",
    sha256: digest,
  }];
  return {
    attemptId: "attempt-a",
    expectedRevision: 7,
    manifestSha256: canonicalNativeManifestSha256(specifications),
    operation: "publish" as const,
    projectId,
    projectRoot: "/trusted/project",
    slot: 3,
    taskId: "task-a",
  };
}

async function client(options: {
  readonly modeArgv?: readonly string[];
  readonly rootIdentity?: string;
  readonly invocation?: (value: TestSpawnCall) => void;
} = {}) {
  const resourcesRoot = await mkdtemp(join(tmpdir(), "onepix-native-client-"));
  roots.push(resourcesRoot);
  const leaseRoot = join(resourcesRoot, "leases");
  const manifestPath = join(resourcesRoot, NATIVE_FS_GUARD_MANIFEST_RELATIVE_PATH);
  const target = hostTarget();
  const helperRelativePath = target === "win32-x64"
    ? "native/onepix-fs-guard/onepix-fs-guard.exe"
    : "native/onepix-fs-guard/onepix-fs-guard";
  const helperPath = join(resourcesRoot, helperRelativePath);
  const packagedHelper = Buffer.from("verified fake native helper");
  await mkdir(leaseRoot, { recursive: true });
  await mkdir(dirname(manifestPath), { recursive: true });
  await writeFile(helperPath, packagedHelper, { mode: 0o500 });
  await writeFile(manifestPath, JSON.stringify({
    schema_version: 1,
    targets: [{
      binary_version: "0.1.0",
      byte_size: packagedHelper.byteLength,
      path: helperRelativePath,
      protocol_version: "2.0",
      sha256: createHash("sha256").update(packagedHelper).digest("hex"),
      target,
    }],
  }));
  await chmod(fixture, 0o500);
  testSpawn.fixture = fixture;
  if (options.rootIdentity !== undefined) {
    testSpawn.fixture = join(resourcesRoot, "native-root-identity-fixture.mjs");
    await writeFile(testSpawn.fixture, (await readFile(fixture, "utf8")).replace("nfi1:windows:0000000000000001:00000000000000000000000000000002", options.rootIdentity));
  }
  testSpawn.modeArgv = [...(options.modeArgv ?? [])];
  testSpawn.onSpawn = options.invocation;
  return new NativeFsGuardClient({
    executionMode: "packaged",
    leaseRoot,
    resourcesRoot,
    target,
  });
}

function hostTarget(): NativeFsGuardRuntimeTarget {
  const target = `${process.platform}-${process.arch}`;
  if (
    target !== "darwin-x64" && target !== "darwin-arm64" &&
    target !== "win32-x64" && target !== "linux-x64"
  ) throw new Error("unsupported native guard test host");
  return target;
}

class ErrorBeforeExitChild extends EventEmitter {
  readonly stderr = new PassThrough();
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly killSignals: NodeJS.Signals[] = [];

  kill(signal: NodeJS.Signals): boolean {
    this.killSignals.push(signal);
    this.emit("error", new Error("post-spawn kill error"));
    return false;
  }

  startMalformed(): void {
    this.emit("spawn");
    this.stdout.write("{malformed}\n");
  }

  exit(): void {
    this.stdout.end();
    this.stderr.end();
    this.emit("exit", 1, "SIGKILL");
    this.emit("close", 1, "SIGKILL");
  }
}

class ObservableLeaseChild extends EventEmitter {
  readonly stderr = new PassThrough();
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  #exited = false;
  #input = "";
  #outputSequence = 0;
  readonly #acknowledgmentClosesOutput: boolean;
  readonly #wrongAcknowledgment: boolean;
  readonly #deferClose: boolean;
  readonly #missingAcknowledgment: boolean;
  readonly #ackPaddingBytes: number;
  readonly #nativeFailure: string | undefined;

  constructor(options: {
    readonly acknowledgmentClosesOutput?: boolean;
    readonly wrongAcknowledgment?: boolean;
    readonly deferClose?: boolean;
    readonly missingAcknowledgment?: boolean;
    readonly ackPaddingBytes?: number;
    readonly nativeFailure?: string;
  } = {}) {
    super();
    this.#acknowledgmentClosesOutput = options.acknowledgmentClosesOutput ?? false;
    this.#wrongAcknowledgment = options.wrongAcknowledgment ?? false;
    this.#deferClose = options.deferClose ?? false;
    this.#missingAcknowledgment = options.missingAcknowledgment ?? false;
    this.#ackPaddingBytes = options.ackPaddingBytes ?? 0;
    this.#nativeFailure = options.nativeFailure;
    this.stdin.setEncoding("utf8");
    this.stdin.on("data", (raw: string) => this.#receive(raw));
    queueMicrotask(() => this.emit("spawn"));
  }

  failOutput(): void {
    this.stdout.destroy(new Error("observable stdout failure"));
  }

  forceExit(code = 1, signal: NodeJS.Signals | null = "SIGKILL"): void {
    if (this.#exited) return;
    this.#exited = true;
    if (!this.stdout.destroyed) this.stdout.end();
    if (!this.stderr.destroyed) this.stderr.end();
    this.emit("exit", code, signal);
    if (!this.#deferClose) this.emit("close", code, signal);
  }

  kill(signal: NodeJS.Signals): boolean {
    this.forceExit(1, signal);
    return true;
  }

  #receive(raw: string): void {
    this.#input += raw;
    for (;;) {
      const newline = this.#input.indexOf("\n");
      if (newline < 0) return;
      const line = this.#input.slice(0, newline);
      this.#input = this.#input.slice(newline + 1);
      this.#frame(JSON.parse(line) as { readonly type: string });
    }
  }

  #frame(frame: { readonly type: string }): void {
    if (frame.type === "hello") {
      this.#write({ protocol_version: "2.0", type: "ready" });
      return;
    }
    if (frame.type === "lease") {
      this.#write({ root_identity: "nfi1:windows:0000000000000001:00000000000000000000000000000002", type: "lease-acquired" });
      return;
    }
    if (frame.type === "keepalive") {
      if (this.#nativeFailure) {
        // A native deadline may consume the ack sequence before its terminal.
        this.#outputSequence++;
        this.#write({type:"failed",code:this.#nativeFailure});
        return;
      }
      if (this.#missingAcknowledgment) return;
      const wire = this.#wire({ type: this.#wrongAcknowledgment ? "released" : "lease-alive" }).replace("\n", " ".repeat(this.#ackPaddingBytes)+"\n");
      if (this.#acknowledgmentClosesOutput) this.stdout.end(wire);
      else this.stdout.write(wire);
      return;
    }
    if (frame.type === "release") {
      this.#write({ type: "released" });
      queueMicrotask(() => this.forceExit(0, null));
      return;
    }
    if (frame.type === "abort") this.forceExit();
  }

  #write(frame: Readonly<Record<string, unknown>>): void {
    this.stdout.write(this.#wire(frame));
  }

  #wire(frame: Readonly<Record<string, unknown>>): string {
    return `${JSON.stringify({ ...frame, frame_sequence: this.#outputSequence++ })}\n`;
  }
}

class StubbornSelfVerifierChild extends EventEmitter {
  readonly stderr = new PassThrough();
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly killSignals: NodeJS.Signals[] = [];
  readonly #killThrows: boolean;

  constructor(killThrows: boolean) {
    super();
    this.#killThrows = killThrows;
    queueMicrotask(() => this.emit("spawn"));
  }

  kill(signal: NodeJS.Signals): boolean {
    this.killSignals.push(signal);
    if (this.#killThrows) throw new Error("kill failed");
    return false;
  }

  exit(): void {
    this.stdout.end();
    this.stderr.end();
    this.emit("close", 1, "SIGKILL");
  }
}

afterEach(async () => {
  testSpawn.calls.splice(0);
  testSpawn.children.splice(0);
  testSpawn.factory = undefined;
  testSpawn.modeArgv = [];
  testSpawn.onSpawn = undefined;
  vi.useRealTimers();
  roots.splice(0); // Preserve original fixtures.
});

describe("native filesystem guard protocol", () => {
  it.each([
    ["timeout with false kill", false, "timeout"],
    ["post-spawn error with throwing kill", true, "error"],
    ["output overflow with false kill", false, "overflow"],
  ] as const)("retains Windows self-verifier ownership through %s until actual exit", async (
    _case,
    killThrows,
    event,
  ) => {
    let child: StubbornSelfVerifierChild | undefined;
    testSpawn.factory = () => {
      child = new StubbornSelfVerifierChild(killThrows);
      return child as unknown as ChildProcessWithoutNullStreams;
    };
    let settled = false;
    const operation = runWindowsNativeFsGuardSelfVerification("/trusted/helper.exe", 25)
      .finally(() => { settled = true; });
    await Promise.resolve();
    await Promise.resolve();
    if (event === "error") child!.emit("error", new Error("post-spawn error"));
    if (event === "overflow") child!.stdout.write(Buffer.alloc(4 * 1024 + 1));
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(child!.killSignals).toContain("SIGKILL");
    expect(settled).toBe(false);
    child!.exit();
    await expect(operation).rejects.toThrowError("Native filesystem guard unavailable");
    expect(settled).toBe(true);
  });

  it("accepts only the exact lease-alive acknowledgment shape", () => {
    expect(parseNativeFsGuardOutputFrame(
      '{"frame_sequence":2,"type":"lease-alive"}',
    )).toEqual({ frame_sequence: 2, type: "lease-alive" });
    expect(() => parseNativeFsGuardOutputFrame(
      '{"frame_sequence":2,"type":"lease-alive","unexpected":true}',
    )).toThrow("Native filesystem guard protocol failed");
  });

  it("uses Rust-compatible canonical manifest hashing", () => {
    expect(canonicalNativeManifestSha256([{
      byte_count: 18,
      index: 0,
      relative_path: "视频/final.mp4",
      sha256: "a".repeat(64),
    }])).toBe("dc5a52a2d64f4bad2ccec88a8cb2e58a08edf49c8581e28b1d2e46f3c96ecf33");
  });

  it("binds publication to the owner's decimal root identity before any artifact read", async () => {
    const target = await client({ rootIdentity: "nfi1:windows:0000000000000001:00000000000000000000000000000002" });
    const read = vi.fn(async () => bytes);
    const acknowledge = vi.fn(async () => undefined);
    await expect(target.publish({ ...publishRequest(), expectedRootIdentity: "nfi1:windows:0000000000000001:00000000000000000000000000000003", outputOwnerTaskId: "stable-owner" }, artifacts(read), acknowledge))
      .rejects.toMatchObject({ code: "NATIVE_FS_GUARD_FAILED" });
    expect(read).not.toHaveBeenCalled();
    expect(acknowledge).not.toHaveBeenCalled();
    await expect(target.publish({ ...publishRequest(), expectedRootIdentity: "nfi1:windows:0000000000000001:00000000000000000000000000000002", outputOwnerTaskId: "stable-owner" }, artifacts(read), acknowledge))
      .resolves.toMatchObject({ status: "committed" });
    expect(read).toHaveBeenCalledOnce();
  });

  it("waits for a competing publisher before streaming or acknowledging any bytes", async () => {
    let starts = 0;
    const target = await client({ invocation: () => {
      testSpawn.modeArgv = ++starts === 1 ? ["busy-publication"] : [];
    } });
    const read = vi.fn(async () => bytes);
    const acknowledge = vi.fn(async () => undefined);
    const afterLeaseAcquired = vi.fn(async () => undefined);
    await expect(target.publish({ ...publishRequest(), afterLeaseAcquired }, artifacts(read), acknowledge))
      .resolves.toMatchObject({ status: "committed", attemptId: "attempt-a" });
    expect(starts).toBe(2);
    expect(afterLeaseAcquired).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledOnce();
    expect(acknowledge).toHaveBeenCalledOnce();
  });

  it("streams the exact publish frame sequence and acknowledges only after exit", async () => {
    const invocations: TestSpawnCall[] = [];
    const target = await client({ invocation: (value) => invocations.push(value) });
    const acknowledge = vi.fn(async (_outcome: NativeFsGuardOutcome) => undefined);
    const afterLeaseAcquired = vi.fn(async () => undefined);

    const outcome = await target.publish(
      { ...publishRequest(), afterLeaseAcquired },
      artifacts(),
      acknowledge,
    );

    expect(outcome).toEqual({
      attemptId: "attempt-a",
      manifestSha256: publishRequest().manifestSha256,
      status: "committed",
    });
    expect(afterLeaseAcquired).toHaveBeenCalledTimes(1);
    expect(acknowledge).toHaveBeenCalledOnce();
    expect(invocations).toHaveLength(1);
    expect(invocations[0]).toMatchObject({
      args: ["publish", "--lease-root", expect.any(String), "--project-root", "/trusted/project"],
      command: expect.stringContaining("native/onepix-fs-guard/onepix-fs-guard"),
      options: {
        detached: false,
        shell: false,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      },
    });
    expect(invocations[0]!.options.env).toEqual({ LANG: "C.UTF-8", LC_ALL: "C.UTF-8" });
    expect(invocations[0]!.command).not.toBe(fixture);
  });

  it("uses the production Windows self-verifier before public overlapped stdio launch", async () => {
    const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { ...originalPlatform, value: "win32" });
    try {
      const target = await client();
      await expect(target.publish(
        publishRequest(),
        artifacts(),
        async () => undefined,
      )).resolves.toMatchObject({ status: "committed" });

      expect(testSpawn.calls).toHaveLength(3);
      expect(testSpawn.calls[0]).toMatchObject({
        args: ["verify-self"],
        options: {
          detached: false,
          env: { LANG: "C.UTF-8", LC_ALL: "C.UTF-8" },
          shell: false,
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        },
      });
      expect(testSpawn.calls[1]).toMatchObject({ args: ["verify-self"] });
      expect(testSpawn.calls[2]).toMatchObject({
        args: [
          "publish",
          "--lease-root",
          expect.any(String),
          "--project-root",
          "/trusted/project",
          "--control-input-handle",
          "stdio-input",
          "--control-output-handle",
          "stdio-output",
        ],
        options: {
          shell: false,
          stdio: ["overlapped", "overlapped", "pipe"],
        },
      });
    } finally {
      Object.defineProperty(process, "platform", originalPlatform);
    }
  });

  it("does not acknowledge a validated terminal until the helper has exited", async () => {
    const target = await client();
    const elapsed: number[] = [];
    const startedAt = Date.now();

    await target.publish(publishRequest("delayed-exit"), artifacts(), async () => {
      elapsed.push(Date.now() - startedAt);
    });

    expect(elapsed).toHaveLength(1);
    expect(elapsed[0]).toBeGreaterThanOrEqual(75);
  });

  it("returns and acknowledges the native retained terminal distinctly", async () => {
    const target = await client();
    const acknowledge = vi.fn(async (_outcome: NativeFsGuardOutcome) => undefined);

    await expect(target.publish(
      publishRequest("native-retained"),
      artifacts(),
      acknowledge,
    )).resolves.toEqual({ code: "TIMEOUT", status: "retained" });
    expect(acknowledge).toHaveBeenCalledWith({ code: "TIMEOUT", status: "retained" });
  });

  it("uses the distinct read-only probe receipt without streaming artifact bytes", async () => {
    const target = await client();
    const read = vi.fn(async () => bytes);

    await expect(target.publish(
      { ...publishRequest(), operation: "probe" },
      artifacts(read),
      async () => undefined,
    )).resolves.toEqual({
      attemptId: "attempt-a",
      manifestSha256: publishRequest().manifestSha256,
      status: "exact-publication-proof",
    });
    expect(read).not.toHaveBeenCalled();
  });

  it.each([
    ["publish", "committed", 1],
    ["probe", "exact-publication-proof", 0],
    ["reconcile", "committed", 0],
  ] as const)("waits for slow full-tree verification during %s", async (operation, status, artifactReads) => {
    const target = await client();
    const request = { ...publishRequest("slow-publication-terminal"), operation };
    const read = vi.fn(async () => bytes);
    const acknowledge = vi.fn(async () => undefined);

    const outcome = { attemptId: request.attemptId, manifestSha256: request.manifestSha256, status };
    await expect(target.publish(request, artifacts(read), acknowledge)).resolves.toEqual(outcome);
    expect(read).toHaveBeenCalledTimes(artifactReads);
    expect(acknowledge).toHaveBeenCalledExactlyOnceWith(outcome);
  });

  it("keeps the short idle deadline on artifact transport", async () => {
    const target = await client();
    const read = vi.fn(async () => bytes);
    const acknowledge = vi.fn(async () => undefined);

    await expect(target.publish(publishRequest("slow-artifact-ready"), artifacts(read), acknowledge))
      .rejects.toMatchObject({ code: "NATIVE_FS_GUARD_RETAINED" });
    expect(read).not.toHaveBeenCalled();
    expect(acknowledge).not.toHaveBeenCalled();
  });

  it.each([
    ["publish", "publish-swapped-terminal"],
    ["probe", "probe-swapped-terminal"],
  ] as const)("rejects a success terminal for the wrong %s operation without acknowledgment", async (
    operation,
    projectId,
  ) => {
    const target = await client();
    const acknowledge = vi.fn(async () => undefined);

    await expect(target.publish(
      { ...publishRequest(projectId), operation },
      artifacts(),
      acknowledge,
    )).rejects.toMatchObject({
      code: operation === "publish" ? "NATIVE_FS_GUARD_RETAINED" : "NATIVE_FS_GUARD_FAILED",
    });
    expect(acknowledge).not.toHaveBeenCalled();
  });

  it("scrubs task, provider, Node, PATH, and shell environment", async () => {
    const previous = {
      HOME: process.env.HOME,
      NODE_OPTIONS: process.env.NODE_OPTIONS,
      OPENAI_API_KEY: process.env.OPENAI_API_KEY,
      PATH: process.env.PATH,
      SHELL: process.env.SHELL,
    };
    process.env.NODE_OPTIONS = "--require=/tmp/evil.cjs";
    process.env.OPENAI_API_KEY = "secret";
    try {
      const target = await client();
      await expect(target.publish(
        publishRequest("assert-clean-env"),
        artifacts(),
        async () => undefined,
      )).resolves.toMatchObject({ status: "committed" });
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      delete process.env.OPENAI_API_KEY;
    }
  });

  it.each([
    ["bad-sequence", "NATIVE_FS_GUARD_FAILED"],
    ["wrong-artifact-index", "NATIVE_FS_GUARD_RETAINED"],
    ["wrong-attempt-binding", "NATIVE_FS_GUARD_RETAINED"],
    ["malformed", "NATIVE_FS_GUARD_RETAINED"],
    ["trailing-frame", "NATIVE_FS_GUARD_RETAINED"],
    ["duplicate-terminal", "NATIVE_FS_GUARD_RETAINED"],
    ["missing-terminal", "NATIVE_FS_GUARD_RETAINED"],
  ] as const)("rejects %s without acknowledging an outcome", async (projectId, code) => {
    const target = await client();
    const acknowledge = vi.fn(async () => undefined);

    await expect(target.publish(publishRequest(projectId), artifacts(), acknowledge))
      .rejects.toMatchObject({ code });
    expect(acknowledge).not.toHaveBeenCalled();
  });

  it("rejects a ready protocol-version mismatch without acknowledging", async () => {
    const target = await client({ modeArgv: ["wrong-ready-version"] });
    const acknowledge = vi.fn(async () => undefined);

    await expect(target.publish(
      publishRequest(),
      artifacts(),
      acknowledge,
    )).rejects.toBeInstanceOf(NativeFsGuardClientError);
    expect(acknowledge).not.toHaveBeenCalled();
  });

  it("classifies a failed post-lease application hook as retained without acknowledging", async () => {
    const target = await client();
    const acknowledge = vi.fn(async () => undefined);

    await expect(target.publish(
      {
        ...publishRequest(),
        afterLeaseAcquired: async () => { throw new Error("project revision changed"); },
      },
      artifacts(),
      acknowledge,
    )).rejects.toMatchObject({ code: "NATIVE_FS_GUARD_RETAINED" });
    expect(acknowledge).not.toHaveBeenCalled();
  });

  it.each(["oversized-stdout", "oversized-stderr"] as const)(
    "bounds %s and returns only a sanitized error",
    async (projectId) => {
    const target = await client();

    const operation = target.publish(publishRequest(projectId), artifacts(), async () => undefined);
    await expect(operation).rejects.toMatchObject({
      code: "NATIVE_FS_GUARD_RETAINED",
      message: "Native filesystem guard retained",
    });
    await expect(operation).rejects.not.toThrow("secret-native-detail");
    },
  );

  it("cooperatively aborts, force-kills, and waits for exit on idle timeout", async () => {
    const events: string[] = [];
    const target = await client({ invocation: () => events.push("spawned") });

    await expect(target.publish(
      publishRequest("idle-timeout"),
      artifacts(),
      async () => { events.push("acknowledged"); },
    )).rejects.toMatchObject({ code: "NATIVE_FS_GUARD_FAILED" });
    expect(events).toEqual(["spawned"]);

    const recovered = await client();
    await expect(recovered.publish(
      publishRequest(),
      artifacts(),
      async () => undefined,
    )).resolves.toMatchObject({ status: "committed" });
  });

  it("applies the total deadline after lease acquisition as retained", async () => {
    const realNow = Date.now.bind(Date);
    let offsetMs = 0;
    const now = vi.spyOn(Date, "now").mockImplementation(() => realNow() + offsetMs);
    const target = await client();
    const read = vi.fn(async () => {
      offsetMs = 10 * 60 * 1_000 - 100;
      return bytes;
    });
    try {
      await expect(target.publish(
        publishRequest("total-timeout"),
        artifacts(read),
        async () => undefined,
      )).rejects.toMatchObject({ code: "NATIVE_FS_GUARD_RETAINED" });
      expect(read).toHaveBeenCalledOnce();
    } finally {
      now.mockRestore();
    }
  });

  it("enforces decoded publication input bounds before spawn or artifact reads", async () => {
    const target = await client();
    const read = vi.fn(async () => bytes);
    const acknowledge = vi.fn(async () => undefined);
    const overBudget = [{
      byteCount: NATIVE_FS_GUARD_MAX_PUBLICATION_BYTES + 1,
      index: 0,
      read,
      relativePath: "视频/final.mp4",
      sha256: digest,
    }];

    await expect(target.publish(publishRequest(), overBudget, acknowledge)).rejects.toMatchObject({
      code: "NATIVE_FS_GUARD_FAILED",
    });
    expect(testSpawn.calls).toHaveLength(0);
    expect(read).not.toHaveBeenCalled();
    expect(acknowledge).not.toHaveBeenCalled();
  });
});

describe("global permit and acknowledgment", () => {
  it("bounds execution owners independently and leaves mutation permits available", async () => {
    testSpawn.factory = () => new ObservableLeaseChild() as unknown as ChildProcessWithoutNullStreams;
    const target = await client();
    const owners: Awaited<ReturnType<NativeFsGuardClient["acquireExecutionLease"]>>[] = [];
    const mutations: Awaited<ReturnType<NativeFsGuardClient["acquireLease"]>>[] = [];
    try {
      for (let index = 0; index < 64; index += 1) {
        owners.push(await target.acquireExecutionLease(`task_${index.toString(36).padStart(26, "0")}`));
      }
      const spawns = testSpawn.calls.length;
      await expect(target.acquireExecutionLease(`task_${"z".repeat(26)}`)).rejects.toMatchObject({ code: "NATIVE_FS_GUARD_BUSY" });
      expect(testSpawn.calls).toHaveLength(spawns);
      for (let index = 0; index < 4; index += 1) mutations.push(await target.acquireLease({ projectId: `mutation-${index}` }));
      await expect(target.acquireLease({ projectId: "mutation-overflow" })).rejects.toMatchObject({ code: "NATIVE_FS_GUARD_BUSY" });
      await owners.pop()!.release();
      owners.push(await target.acquireExecutionLease(`task_${"z".repeat(26)}`));
      await mutations.pop()!.release();
      mutations.push(await target.acquireLease({ projectId: "mutation-recovered" }));
    } finally {
      await Promise.all([...owners, ...mutations].map(lease => lease.release()));
    }
  });

  it("keeps N+1 busy after kill failure and post-spawn error until actual exit", async () => {
    const children: ErrorBeforeExitChild[] = [];
    testSpawn.factory = () => {
      const child = new ErrorBeforeExitChild();
      children.push(child);
      queueMicrotask(() => child.startMalformed());
      return child as unknown as ChildProcessWithoutNullStreams;
    };
    const targets = await Promise.all([client(), client(), client(), client()]);
    let settled = 0;
    const operations = targets.map((target) => target.publish(
      publishRequest(),
      artifacts(),
      async () => undefined,
    ).catch((error: unknown) => {
      settled += 1;
      return error;
    }));
    for (
      let attempts = 0;
      (children.length < 4 || children.some((child) => child.killSignals.length === 0)) && attempts < 200;
      attempts += 1
    ) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    const fifthTarget = await client();
    const fifth = fifthTarget.publish(publishRequest(), artifacts(), async () => undefined);
    const fifthCode = await Promise.race([
      fifth.then(
        () => "resolved",
        (error: unknown) => error instanceof NativeFsGuardClientError ? error.code : "unknown",
      ),
      new Promise<"pending">((resolve) => setTimeout(() => resolve("pending"), 100)),
    ]);
    const settledBeforeExit = settled;
    for (const child of children) child.exit();
    await Promise.allSettled([...operations, fifth]);

    expect(children.slice(0, 4).every((child) => child.killSignals.includes("SIGKILL"))).toBe(true);
    expect(settledBeforeExit).toBe(0);
    expect(fifthCode).toBe("NATIVE_FS_GUARD_BUSY");
  });

  it("denies N+1 across clients before resolution or artifact reads and never queues", async () => {
    const active = await Promise.all([client(), client(), client(), client()]);
    const finishAcknowledgments: Array<() => void> = [];
    let allAcknowledgmentsStarted: (() => void) | undefined;
    const acknowledgmentsStarted = new Promise<void>((resolve) => {
      allAcknowledgmentsStarted = resolve;
    });
    const publishing = active.map((target) => target.publish(
      publishRequest(),
      artifacts(),
      () => new Promise<void>((resolve) => {
        finishAcknowledgments.push(resolve);
        if (finishAcknowledgments.length === active.length) allAcknowledgmentsStarted!();
      }),
    ));
    await acknowledgmentsStarted;

    const fifth = await client();
    const readFifth = vi.fn(async () => bytes);
    await expect(fifth.publish(
      publishRequest(),
      artifacts(readFifth),
      async () => undefined,
    )).rejects.toMatchObject({ code: "NATIVE_FS_GUARD_BUSY" });
    expect(readFifth).not.toHaveBeenCalled();
    for (const finish of finishAcknowledgments) finish();
    await expect(Promise.all(publishing)).resolves.toHaveLength(4);
  });

  it("holds capacity while acknowledgment is pending and invokes it exactly once", async () => {
    const leaseClients = await Promise.all([client(), client(), client()]);
    const leases = await Promise.all(leaseClients.map((target, index) =>
      target.acquireLease({ projectId: `project-${index}` })
    ));
    const target = await client();
    let finish: (() => void) | undefined;
    let acknowledgmentStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => { acknowledgmentStarted = resolve; });
    const acknowledge = vi.fn(() => new Promise<void>((resolve) => {
      finish = resolve;
      acknowledgmentStarted!();
    }));
    const publishing = target.publish(publishRequest(), artifacts(), acknowledge);
    await started;

    const fifth = await client();
    await expect(fifth.publish(publishRequest(), artifacts(), async () => undefined))
      .rejects.toMatchObject({ code: "NATIVE_FS_GUARD_BUSY" });
    expect(acknowledge).toHaveBeenCalledOnce();
    finish!();
    await publishing;
    await Promise.all(leases.map((lease) => lease.release()));
  });

  it("sanitizes callback rejection and releases capacity after helper exit", async () => {
    const target = await client();

    await expect(target.publish(publishRequest(), artifacts(), async () => {
      throw new Error("durable store /private/customer leaked");
    })).rejects.toMatchObject({
      code: "NATIVE_FS_GUARD_ACKNOWLEDGMENT_FAILED",
      message: "Native filesystem guard outcome acknowledgment failed",
    });
    await expect(target.publish(publishRequest(), artifacts(), async () => undefined))
      .resolves.toMatchObject({ status: "committed" });
  });
});

describe("project mutation lease authority", () => {
  it("rejects a verification whose acknowledgment is immediately followed by stdout EOF", async () => {
    const children: ObservableLeaseChild[] = [];
    testSpawn.factory = () => {
      const child = new ObservableLeaseChild({ acknowledgmentClosesOutput: true });
      children.push(child);
      return child as unknown as ChildProcessWithoutNullStreams;
    };
    const target = await client();
    const lease = await target.acquireLease({ projectId: "project-a" });

    try {
      await expect(lease.verifyActive()).rejects.toMatchObject({
        code: "NATIVE_FS_GUARD_FAILED",
        message: "Native filesystem guard failed",
      });
      expect(lease.signal.aborted).toBe(true);
    } finally {
      for (const child of children) child.forceExit();
    }
  });

  it("publishes a stdout error as lease loss while no frame waiter is active", async () => {
    const children: ObservableLeaseChild[] = [];
    testSpawn.factory = () => {
      const child = new ObservableLeaseChild();
      children.push(child);
      return child as unknown as ChildProcessWithoutNullStreams;
    };
    const target = await client();
    const lease = await target.acquireLease({ projectId: "project-a" });
    await expect(lease.verifyActive()).resolves.toBeUndefined();

    try {
      const outputFailed = Promise.withResolvers<void>();
      children[0]!.stdout.once("error", () => outputFailed.resolve());
      children[0]!.failOutput();
      await outputFailed.promise;
      await Promise.resolve();
      expect(lease.signal.aborted).toBe(true);
      await expect(lease.verifyActive()).rejects.toMatchObject({
        code: "NATIVE_FS_GUARD_FAILED",
      });
    } finally {
      for (const child of children) child.forceExit();
    }
  });

  it.each([
    ["successful release", false],
    ["observed loss", true],
  ] as const)("disposes lease stream ownership and authority after %s", async (
    _outcome,
    loseLease,
  ) => {
    const children: ObservableLeaseChild[] = [];
    testSpawn.factory = () => {
      const child = new ObservableLeaseChild({ wrongAcknowledgment: loseLease });
      children.push(child);
      return child as unknown as ChildProcessWithoutNullStreams;
    };
    const target = await client();
    const lease = await target.acquireLease({ projectId: "project-a" });
    const child = children[0]!;

    expect(child.stdout.listenerCount("data")).toBeGreaterThan(0);
    expect(child.stderr.listenerCount("data")).toBeGreaterThan(0);
    if (loseLease) {
      await expect(lease.verifyActive()).rejects.toMatchObject({
        code: "NATIVE_FS_GUARD_FAILED",
      });
      expect(lease.signal.aborted).toBe(true);
    } else {
      await expect(lease.release()).resolves.toBeUndefined();
    }

    expect(child.stdout.listenerCount("data")).toBe(0);
    expect(child.stdout.listenerCount("end")).toBe(0);
    expect(child.stdout.listenerCount("error")).toBe(0);
    expect(child.stderr.listenerCount("data")).toBe(0);
    expect(child.stderr.listenerCount("error")).toBe(0);
    await expect(lease.verifyActive()).rejects.toMatchObject({
      code: "NATIVE_FS_GUARD_AUTHORITY_INVALID",
    });
    await expect(lease.release()).rejects.toMatchObject({
      code: "NATIVE_FS_GUARD_AUTHORITY_INVALID",
    });
  });

  it("automatically keeps one lease alive past the helper idle deadline", async () => {
    const target = await client({ modeArgv: ["lease-idle-timeout"] });
    const lease = await target.acquireLease({ projectId: "project-a" });

    await new Promise((resolve) => setTimeout(resolve, 900));

    expect(lease.signal.aborted).toBe(false);
    await expect(lease.release()).resolves.toBeUndefined();
  });

  it("serializes a fresh liveness fence before release", async () => {
    const target = await client({ modeArgv: ["delayed-keepalive"] });
    const lease = await target.acquireLease({ projectId: "project-a" });

    const verification = lease.verifyActive();
    const release = lease.release();
    const afterRelease = lease.verifyActive();
    const afterReleaseExpectation = expect(afterRelease).rejects.toMatchObject({
      code: "NATIVE_FS_GUARD_FAILED",
    });

    await expect(verification).resolves.toBeUndefined();
    await afterReleaseExpectation;
    await expect(release).resolves.toBeUndefined();
    expect(lease.signal.aborted).toBe(false);
  });

  it("joins actual helper close after exit and stdout end before lease release settles", async () => {
    let child!: ObservableLeaseChild;
    testSpawn.factory = () => {
      child = new ObservableLeaseChild({ deferClose: true });
      return child as unknown as ChildProcessWithoutNullStreams;
    };
    const target = await client();
    const lease = await target.acquireLease({ projectId: "project-a" });
    const exited = Promise.withResolvers<void>();
    child.once("exit", () => exited.resolve());
    let settled = false;
    const release = lease.release().then(() => { settled = true; });
    try {
      await exited.promise;
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(settled).toBe(false);
    } finally {
      child.emit("close", 0, null);
      await release;
    }
    expect(settled).toBe(true);
  });

  it("does not let the exit observer settle a successful release before actual exit", async () => {
    const target = await client();
    const lease = await target.acquireLease({ projectId: "lease-delayed-exit" });
    const startedAt = Date.now();

    await lease.release();

    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(100);
    expect(lease.signal.aborted).toBe(false);
  });

  it("reports early lease loss but joins original close before loss cleanup settles", async () => {
    let child!: ObservableLeaseChild;
    testSpawn.factory = () => {
      child = new ObservableLeaseChild({ deferClose: true });
      return child as unknown as ChildProcessWithoutNullStreams;
    };
    const target = await client();
    const lease = await target.acquireLease({ projectId: "project-a" });
    const lost = Promise.withResolvers<void>();
    lease.signal.addEventListener("abort", () => lost.resolve(), { once: true });
    child.forceExit();
    await lost.promise;
    let settled = false;
    const release = lease.release().then(
      () => { throw Error("lost original lease cannot release successfully"); },
      error => { settled = true; return error as NativeFsGuardClientError; },
    );
    try {
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(lease.signal.aborted).toBe(true);
      expect(settled).toBe(false);
    } finally {
      child.emit("close", 1, "SIGKILL");
    }
    expect(await release).toMatchObject({ code: "NATIVE_FS_GUARD_FAILED" });
  });

  it("publishes loss cleanup before abort listeners can release authority", async () => {
    const target = await client();
    const lease = await target.acquireLease({ projectId: "lease-wrong-ack" });
    const aborted = Promise.withResolvers<void>();
    let releaseSettled = false;
    let release: Promise<void> | undefined;
    lease.signal.addEventListener("abort", () => {
      release = lease.release();
      void release.then(
        () => { releaseSettled = true; },
        () => { releaseSettled = true; },
      );
      aborted.resolve();
    }, { once: true });

    const verification = lease.verifyActive();
    await aborted.promise;
    await Promise.resolve();
    await Promise.resolve();

    expect(releaseSettled).toBe(false);
    await expect(verification).rejects.toMatchObject({ code: "NATIVE_FS_GUARD_FAILED" });
    await expect(release!).rejects.toMatchObject({
      code: "NATIVE_FS_GUARD_FAILED",
      message: "Native filesystem guard failed",
    });
  });

  it("releases the global permit exactly once after observed lease loss", async () => {
    const lostClient = await client();
    const lost = await lostClient.acquireLease({ projectId: "lease-wrong-ack" });
    await expect(lost.verifyActive()).rejects.toMatchObject({
      code: "NATIVE_FS_GUARD_FAILED",
    });
    await expect(lost.release()).rejects.toMatchObject({
      code: "NATIVE_FS_GUARD_AUTHORITY_INVALID",
    });

    const active = await Promise.all([client(), client(), client(), client()]);
    const leases = await Promise.all(active.map((target, index) =>
      target.acquireLease({ projectId: `replacement-${index}` })
    ));
    const fifth = await client();
    await expect(fifth.acquireLease({ projectId: "replacement-fifth" }))
      .rejects.toMatchObject({ code: "NATIVE_FS_GUARD_BUSY" });
    await Promise.all(leases.map((lease) => lease.release()));
  });

  it("asynchronously loses an active lease on a later unsolicited acknowledgment", async () => {
    const target = await client();
    const lease = await target.acquireLease({ projectId: "lease-late-trailing-ack" });
    const child = testSpawn.children[0]!;
    const cleanupObserved = Promise.withResolvers<unknown>();
    let abortObserved = false;
    lease.signal.addEventListener("abort", () => {
      abortObserved = true;
      void lease.verifyActive().then(
        () => cleanupObserved.reject(new Error("lost authority unexpectedly verified")),
        (error: unknown) => cleanupObserved.resolve(error),
      );
    }, { once: true });

    try {
      await expect(lease.verifyActive()).resolves.toBeUndefined();
      expect(lease.signal.aborted).toBe(false);

      await vi.waitFor(() => expect(abortObserved).toBe(true), { interval: 10, timeout: 1_000 });
      await expect(cleanupObserved.promise).resolves.toMatchObject({
        code: "NATIVE_FS_GUARD_FAILED",
      });
      await expect(lease.verifyActive()).rejects.toMatchObject({
        code: "NATIVE_FS_GUARD_AUTHORITY_INVALID",
      });
      // The client must detach its handlers while preserving preexisting observers.
      expect([
        child.stdout.listeners("data"), child.stdout.listeners("error"),
        child.stderr.listeners("data"), child.stderr.listeners("error"),
      ]).toEqual(testSpawn.inheritedStreamListeners.get(child));

      const replacementClients = await Promise.all([client(), client(), client(), client()]);
      const replacements = await Promise.all(replacementClients.map((replacement, index) =>
        replacement.acquireLease({ projectId: `late-replacement-${index}` })
      ));
      const fifth = await client();
      await expect(fifth.acquireLease({ projectId: "late-replacement-fifth" }))
        .rejects.toMatchObject({ code: "NATIVE_FS_GUARD_BUSY" });
      await Promise.all(replacements.map((replacement) => replacement.release()));
    } finally {
      if (!lease.signal.aborted) await lease.release().catch(() => undefined);
    }
  });

  it.each([
    "lease-forced-exit",
    "lease-missing-ack",
    "lease-trailing-ack",
    "lease-wrong-ack",
  ])("marks %s as permanently lost and aborts its signal", async (projectId) => {
    const target = await client();
    const lease = await target.acquireLease({ projectId });

    const verification = lease.verifyActive();

    await expect(verification).rejects.toMatchObject({
      code: "NATIVE_FS_GUARD_FAILED",
      message: "Native filesystem guard failed",
    });
    expect(lease.signal.aborted).toBe(true);
    await expect(lease.verifyActive()).rejects.toMatchObject({
      code: "NATIVE_FS_GUARD_AUTHORITY_INVALID",
    });
  });

  it("does not extend the whole-process deadline with successful keepalives", async () => {
    const realNow = Date.now.bind(Date);
    let offsetMs = 0;
    const now = vi.spyOn(Date, "now").mockImplementation(() => realNow() + offsetMs);
    try {
      const target = await client();
      const lease = await target.acquireLease({ projectId: "project-a" });
      await expect(lease.verifyActive()).resolves.toBeUndefined();

      offsetMs = 10 * 60 * 1_000 + 1;

      await expect(lease.verifyActive()).rejects.toMatchObject({
        code: "NATIVE_FS_GUARD_FAILED",
      });
      expect(lease.signal.aborted).toBe(true);
    } finally {
      now.mockRestore();
    }
  });

  it("keeps a healthy execution owner across more than the finite publication output budget", async () => {
    // Padding represents many ordinary acknowledged keepalives without a wall-clock wait.
    testSpawn.factory=()=>new ObservableLeaseChild({ackPaddingBytes:64*1024}) as unknown as ChildProcessWithoutNullStreams;
    const target=await client(),lease=await target.acquireExecutionLease(`task_session_${"a".repeat(26)}`);
    try {for(let i=0;i<70;i++)await lease.verifyActive();expect(lease.signal.aborted).toBe(false);}
    finally {await lease.release().catch(()=>undefined);}
  });

  it("retains the finite aggregate output limit for ordinary mutation leases", async () => {
    testSpawn.factory=()=>new ObservableLeaseChild({ackPaddingBytes:64*1024}) as unknown as ChildProcessWithoutNullStreams;
    const target=await client(),lease=await target.acquireLease({projectId:"finite-owner"});
    try {await expect((async()=>{for(let i=0;i<70;i++)await lease.verifyActive();})()).rejects.toBeInstanceOf(NativeFsGuardClientError);expect(lease.signal.aborted).toBe(true);}
    finally {await lease.release().catch(()=>undefined);}
  });
  it("still rejects an oversized single execution acknowledgment", async () => {
    testSpawn.factory=()=>new ObservableLeaseChild({ackPaddingBytes:4*1024*1024}) as unknown as ChildProcessWithoutNullStreams;
    const target=await client(),lease=await target.acquireExecutionLease(`task_session_${"a".repeat(26)}`);
    try {await expect(lease.verifyActive()).rejects.toBeInstanceOf(NativeFsGuardClientError);expect(lease.signal.aborted).toBe(true);}
    finally {await lease.release().catch(()=>undefined);}
  });

  it("retains the original live execution lease past the ordinary operation total deadline", async () => {
    const realNow = Date.now.bind(Date);
    let offsetMs = 0;
    const now = vi.spyOn(Date, "now").mockImplementation(() => realNow() + offsetMs);
    let lease: Awaited<ReturnType<NativeFsGuardClient["acquireExecutionLease"]>> | undefined;
    try {
      const target = await client();
      lease = await target.acquireExecutionLease(`task_session_${"a".repeat(26)}`);
      await expect(lease.verifyActive()).resolves.toBeUndefined();
      offsetMs = 10 * 60 * 1_000 + 1;
      await expect(lease.verifyActive()).resolves.toBeUndefined();
      expect(lease.signal.aborted).toBe(false);
      await expect(lease.release()).resolves.toBeUndefined();
      lease = undefined;
    } finally {
      now.mockRestore();
      await lease?.release().catch(() => undefined);
    }
  });

  it.each(["execution", "mutation"] as const)("bounds %s heartbeat delays independently during long session refreshes", async kind => {
    const child = new ObservableLeaseChild({ missingAcknowledgment: true });
    testSpawn.factory = () => child as unknown as ChildProcessWithoutNullStreams;
    const target = await client();
    const lease = kind === "execution"
      ? await target.acquireExecutionLease(`task_session_${"j".repeat(26)}`)
      : await target.acquireLease({ projectId: "project-a" });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const result = lease.verifyActive().then(() => "verified", () => "lost");
      await vi.advanceTimersByTimeAsync(6_000);
      if (kind === "mutation") {
        expect(lease.signal.aborted).toBe(true);
        expect(await result).toBe("lost");
        return;
      }
      expect(lease.signal.aborted).toBe(false);
      child.stdout.write(JSON.stringify({ type: "lease-alive", frame_sequence: 2 }) + "\n");
      expect(await result).toBe("verified");
      const missing = lease.verifyActive().then(() => "verified", () => "lost");
      await vi.advanceTimersByTimeAsync(10_001);
      expect(lease.signal.reason).toMatchObject({
        code: "NATIVE_FS_GUARD_EXECUTION_LOST",
        loss: { reason: "keepalive", keepalive_phase: "ack", heartbeat_gap_ms: expect.any(Number) },
      });
      expect(await missing).toBe("lost");
    } finally {
      vi.useRealTimers();
      child.forceExit();
      await lease.release().catch(() => undefined);
    }
  });

  it("does not revive an execution lease with an overdue buffered heartbeat", async () => {
    const child = new ObservableLeaseChild();
    testSpawn.factory = () => child as unknown as ChildProcessWithoutNullStreams;
    const lease = await (await client()).acquireExecutionLease(`task_session_${"m".repeat(26)}`);
    const now = performance.now.bind(performance);
    let gap = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now() + gap);
    // The reply is already buffered, but the event loop resumes after native expiry.
    child.stdin.once("data", () => { gap = 10_001; });
    try {
      await expect(lease.verifyActive()).rejects.toMatchObject({ code: "NATIVE_FS_GUARD_FAILED" });
      expect(lease.signal.reason).toMatchObject({
        code: "NATIVE_FS_GUARD_EXECUTION_LOST",
        loss: { reason: "keepalive", keepalive_phase: "ack" },
      });
      expect((lease.signal.reason as NativeFsGuardClientError).loss?.heartbeat_gap_ms).toBeGreaterThanOrEqual(10_000);
    } finally {
      clock.mockRestore();
      await lease.release().catch(() => undefined);
    }
  });

  it.each(["TIMEOUT", "IDENTITY_CHANGED"])("retains bounded native execution loss evidence for %s without accepting its terminal", async nativeFailure => {
    testSpawn.factory=()=>new ObservableLeaseChild({nativeFailure}) as unknown as ChildProcessWithoutNullStreams;
    const target=await client(),lease=await target.acquireExecutionLease(`task_session_${"a".repeat(26)}`);
    try {
      await expect(lease.verifyActive()).rejects.toMatchObject({code:"NATIVE_FS_GUARD_FAILED"});
      expect(lease.signal.aborted).toBe(true);
      expect(lease.signal.reason).toMatchObject({code:"NATIVE_FS_GUARD_EXECUTION_LOST",loss:{reason:"keepalive",keepalive_phase:"ack",next_input_sequence:3,next_output_sequence:3,received_type:"failed",received_sequence:3,native_code:nativeFailure}});
      const gap=(lease.signal.reason as NativeFsGuardClientError).loss?.heartbeat_gap_ms;
      expect(gap).toBeGreaterThanOrEqual(0);expect(gap).toBeLessThan(10_000);
      const evidence=(lease.signal.reason as NativeFsGuardClientError).loss!;
      expect(evidence.keepalive_started_gap_ms).toBeGreaterThanOrEqual(0);
      expect(evidence.occurred_at_ms).toBeGreaterThan(Date.now()-10_000);
      expect(Object.isFrozen((lease.signal.reason as NativeFsGuardClientError).loss)).toBe(true);
    } finally {await lease.release().catch(()=>undefined);}
  });

  it.each([
    ["wrong acknowledgment", { wrongAcknowledgment: true }],
    ["acknowledgment followed by EOF", { acknowledgmentClosesOutput: true }],
    ["missing acknowledgment", { missingAcknowledgment: true }],
  ] as const)("loses the original execution lease on %s beyond the operation total", async (_name, options) => {
    const children: ObservableLeaseChild[] = [];
    testSpawn.factory = () => {
      const child = new ObservableLeaseChild(options);
      children.push(child);
      return child as unknown as ChildProcessWithoutNullStreams;
    };
    const realNow = Date.now.bind(Date);
    let offsetMs = 0;
    const now = vi.spyOn(Date, "now").mockImplementation(() => realNow() + offsetMs);
    try {
      const target = await client();
      const lease = await target.acquireExecutionLease(`task_${"b".repeat(26)}`);
      offsetMs = 600_001;
      await expect(lease.verifyActive()).rejects.toMatchObject({ code: "NATIVE_FS_GUARD_FAILED" });
      expect(lease.signal.aborted).toBe(true);
      expect(lease.signal.reason).toBeInstanceOf(NativeFsGuardClientError);
      expect(lease.signal.reason).toMatchObject({code:"NATIVE_FS_GUARD_EXECUTION_LOST"});
    } finally {
      now.mockRestore();
      for (const child of children) child.forceExit();
    }
  });

  it("keeps a blocked execution write bounded after the ordinary process cutoff", async () => {
    const children: ObservableLeaseChild[] = [];
    testSpawn.factory = () => {
      const child = new ObservableLeaseChild();
      children.push(child);
      return child as unknown as ChildProcessWithoutNullStreams;
    };
    const target = await client();
    const lease = await target.acquireExecutionLease(`task_${"c".repeat(26)}`);
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 600_001);
    const write = vi.spyOn(children[0]!.stdin, "write").mockImplementation(() => true);
    try {
      await expect(lease.verifyActive()).rejects.toMatchObject({ code: "NATIVE_FS_GUARD_FAILED" });
      expect(lease.signal.aborted).toBe(true);
    } finally {
      now.mockRestore();
      write.mockRestore();
      for (const child of children) child.forceExit();
    }
  });

  it("keeps a blocked execution release write bounded after the ordinary process cutoff", async () => {
    const children: ObservableLeaseChild[] = [];
    testSpawn.factory = () => {
      const child = new ObservableLeaseChild();
      children.push(child);
      return child as unknown as ChildProcessWithoutNullStreams;
    };
    const target = await client();
    const lease = await target.acquireExecutionLease(`task_${"d".repeat(26)}`);
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 600_001);
    const write = vi.spyOn(children[0]!.stdin, "write").mockImplementation(() => true);
    try {
      await expect(lease.release()).rejects.toMatchObject({ code: "NATIVE_FS_GUARD_FAILED" });
      expect(lease.signal.aborted).toBe(true);
    } finally {
      now.mockRestore();
      write.mockRestore();
      for (const child of children) child.forceExit();
    }
  });

  it("is opaque, client-bound, single-use, and releases only after helper exit", async () => {
    const owner = await client();
    const foreign = await client();
    const lease = await owner.acquireLease({ projectId: "project-a" });

    expect(Object.keys(lease)).toEqual([]);
    expect(JSON.stringify(lease)).toBe("{}");
    await expect(foreign.releaseLease(lease)).rejects.toMatchObject({
      code: "NATIVE_FS_GUARD_AUTHORITY_INVALID",
    });
    await lease.release();
    await expect(lease.release()).rejects.toMatchObject({
      code: "NATIVE_FS_GUARD_AUTHORITY_INVALID",
    });
  });

  it("rejects cloned and forged leases without consuming the real authority", async () => {
    const target = await client();
    const lease = await target.acquireLease({ projectId: "project-a" });

    await expect(target.releaseLease({ ...lease } as never)).rejects.toMatchObject({
      code: "NATIVE_FS_GUARD_AUTHORITY_INVALID",
    });
    await expect(target.releaseLease(Object.freeze({}) as never)).rejects.toMatchObject({
      code: "NATIVE_FS_GUARD_AUTHORITY_INVALID",
    });
    await expect(lease.release()).resolves.toBeUndefined();
  });
});
