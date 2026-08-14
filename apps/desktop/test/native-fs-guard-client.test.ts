import { createHash } from "node:crypto";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  NativeFsGuardClient,
  NativeFsGuardClientError,
  type NativeFsGuardArtifact,
  type NativeFsGuardOutcome,
  type NativeFsGuardSpawnInvocation,
} from "../src/native-fs-guard/client.js";
import { canonicalNativeManifestSha256 } from "../src/native-fs-guard/protocol.js";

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
  readonly idleTimeoutMs?: number;
  readonly maxInputBytes?: number;
  readonly maxInputLineBytes?: number;
  readonly maxLineBytes?: number;
  readonly maxOutputBytes?: number;
  readonly maxStderrBytes?: number;
  readonly modeArgv?: readonly string[];
  readonly permitLimit?: number;
  readonly shutdownGraceMs?: number;
  readonly totalTimeoutMs?: number;
  readonly invocation?: (value: NativeFsGuardSpawnInvocation) => void;
  readonly platform?: NodeJS.Platform;
  readonly windowsSpawn?: Parameters<typeof NativeFsGuardClient.createForTests>[0]["windowsSpawn"];
} = {}) {
  const leaseRoot = await mkdtemp(join(tmpdir(), "onepix-native-client-"));
  roots.push(leaseRoot);
  await chmod(fixture, 0o500);
  return NativeFsGuardClient.createForTests({
    executablePath: fixture,
    idleTimeoutMs: options.idleTimeoutMs ?? 250,
    leaseRoot,
    maxInputBytes: options.maxInputBytes ?? 1024 * 1024 * 1024,
    maxInputLineBytes: options.maxInputLineBytes ?? 128 * 1024 * 1024,
    maxLineBytes: options.maxLineBytes ?? 16 * 1024,
    maxOutputBytes: options.maxOutputBytes ?? 128 * 1024,
    maxStderrBytes: options.maxStderrBytes ?? 8 * 1024,
    modeArgv: options.modeArgv ?? [],
    permitLimit: options.permitLimit ?? 4,
    platform: options.platform ?? "darwin",
    shutdownGraceMs: options.shutdownGraceMs ?? 40,
    target: options.platform === "win32" ? "win32-x64" : "darwin-x64",
    totalTimeoutMs: options.totalTimeoutMs ?? 2_000,
    ...(options.invocation === undefined ? {} : { invocation: options.invocation }),
    ...(options.windowsSpawn === undefined ? {} : { windowsSpawn: options.windowsSpawn }),
  });
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(async (root) => rm(root, { force: true, recursive: true })));
});

describe("native filesystem guard protocol", () => {
  it("uses Rust-compatible canonical manifest hashing", () => {
    expect(canonicalNativeManifestSha256([{
      byte_count: 18,
      index: 0,
      relative_path: "视频/final.mp4",
      sha256: "a".repeat(64),
    }])).toBe("dc5a52a2d64f4bad2ccec88a8cb2e58a08edf49c8581e28b1d2e46f3c96ecf33");
  });

  it("streams the exact publish frame sequence and acknowledges only after exit", async () => {
    const invocations: NativeFsGuardSpawnInvocation[] = [];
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
      argv: ["publish", "--lease-root", expect.any(String), "--project-root", "/trusted/project"],
      options: {
        detached: false,
        shell: false,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      },
    });
    expect(invocations[0]!.options.env).toEqual({ LANG: "C.UTF-8", LC_ALL: "C.UTF-8" });
    expect(JSON.stringify(invocations[0])).not.toContain(fixture);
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
      status: "already-committed-exact",
    });
    expect(read).not.toHaveBeenCalled();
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

  it.each([
    ["oversized-line", { maxLineBytes: 128 }],
    ["oversized-stdout", { maxOutputBytes: 256 }],
    ["oversized-stderr", { maxStderrBytes: 64 }],
  ] as const)("bounds %s and returns only a sanitized error", async (projectId, limits) => {
    const target = await client(limits);

    const operation = target.publish(publishRequest(projectId), artifacts(), async () => undefined);
    await expect(operation).rejects.toMatchObject({
      code: "NATIVE_FS_GUARD_RETAINED",
      message: "Native filesystem guard retained",
    });
    await expect(operation).rejects.not.toThrow("secret-native-detail");
  });

  it.each([
    ["idle-timeout", { idleTimeoutMs: 20, totalTimeoutMs: 1_000 }, "NATIVE_FS_GUARD_FAILED"],
    ["total-timeout", { idleTimeoutMs: 1_000, totalTimeoutMs: 250 }, "NATIVE_FS_GUARD_RETAINED"],
  ] as const)("cooperatively aborts, force-kills, and waits for exit on %s", async (
    projectId,
    limits,
    code,
  ) => {
    const events: string[] = [];
    const target = await client({ ...limits, invocation: () => events.push("spawned") });

    await expect(target.publish(
      publishRequest(projectId),
      artifacts(),
      async () => { events.push("acknowledged"); },
    )).rejects.toMatchObject({ code });
    expect(events).toEqual(["spawned"]);

    const recovered = await client({ permitLimit: 4 });
    await expect(recovered.publish(
      publishRequest(),
      artifacts(),
      async () => undefined,
    )).resolves.toMatchObject({ status: "committed" });
  });

  it.each([
    ["raw line", { maxInputLineBytes: 16 }],
    ["aggregate wire", { maxInputBytes: 16 }],
  ] as const)("enforces the %s stdin budget before bytes exceed it", async (_case, limits) => {
    const target = await client(limits);
    const acknowledge = vi.fn(async () => undefined);

    await expect(target.publish(publishRequest(), artifacts(), acknowledge)).rejects.toMatchObject({
      code: "NATIVE_FS_GUARD_FAILED",
    });
    expect(acknowledge).not.toHaveBeenCalled();
  });
});

describe("global permit and acknowledgment", () => {
  it("denies N+1 across clients before resolution or artifact reads and never queues", async () => {
    const first = await client({ permitLimit: 1 });
    const second = await client({ permitLimit: 1 });
    let finishAcknowledgment: (() => void) | undefined;
    const readSecond = vi.fn(async () => bytes);
    const publishing = first.publish(
      publishRequest(),
      artifacts(),
      () => new Promise<void>((resolve) => { finishAcknowledgment = resolve; }),
    );
    for (let attempts = 0; finishAcknowledgment === undefined && attempts < 100; attempts += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    await expect(second.publish(
      publishRequest(),
      artifacts(readSecond),
      async () => undefined,
    )).rejects.toMatchObject({ code: "NATIVE_FS_GUARD_BUSY" });
    expect(readSecond).not.toHaveBeenCalled();
    finishAcknowledgment!();
    await expect(publishing).resolves.toMatchObject({ status: "committed" });
  });

  it("holds capacity while acknowledgment is pending and invokes it exactly once", async () => {
    const target = await client({ permitLimit: 1 });
    let finish: (() => void) | undefined;
    const acknowledge = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const publishing = target.publish(publishRequest(), artifacts(), acknowledge);
    for (let attempts = 0; finish === undefined && attempts < 100; attempts += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    await expect(target.publish(publishRequest(), artifacts(), async () => undefined))
      .rejects.toMatchObject({ code: "NATIVE_FS_GUARD_BUSY" });
    expect(acknowledge).toHaveBeenCalledOnce();
    finish!();
    await publishing;
  });

  it("sanitizes callback rejection and releases capacity after helper exit", async () => {
    const target = await client({ permitLimit: 1 });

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
  it("is opaque, client-bound, single-use, and releases only after helper exit", async () => {
    const owner = await client({ permitLimit: 1 });
    const foreign = await client({ permitLimit: 1 });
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
    const target = await client({ permitLimit: 1 });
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

describe("Windows control pipe contract", () => {
  it("fails closed without an inherited overlapped-pipe spawn adapter", async () => {
    const target = await client({ platform: "win32" });

    await expect(target.publish(publishRequest(), artifacts(), async () => undefined))
      .rejects.toMatchObject({ code: "NATIVE_FS_GUARD_FAILED" });
  });

  it("rejects invalid handles and requires exact numeric control arguments", async () => {
    const windowsSpawn = vi.fn(async () => ({
      argv: ["publish"],
      child: undefined as never,
      controlInputHandle: 0,
      controlOutputHandle: Number.NaN,
    }));
    const target = await client({ platform: "win32", windowsSpawn });

    await expect(target.publish(publishRequest(), artifacts(), async () => undefined))
      .rejects.toMatchObject({ code: "NATIVE_FS_GUARD_FAILED" });
    expect(windowsSpawn).toHaveBeenCalledOnce();
  });
});
