import { join } from "node:path";

import type { ProjectId } from "@onepix/domain";
import { describe, expect, it, vi } from "vitest";

import {
  NativeProjectMutationLease,
  type ProjectMutationLeaseGuard,
} from "../src/main/project-mutation-lease.js";
import type { ProjectMutationLease } from "../src/native-fs-guard/client.js";
import {
  deriveProjectLeaseRoot,
  nativeFsGuardTarget,
  resolveNativeFsGuardResourcesRoot,
} from "../src/native-fs-guard/startup.js";

const PROJECT_ID = `project_${"a".repeat(26)}` as ProjectId;

function nativeLease(options: {
  readonly controller?: AbortController;
  readonly release?: () => Promise<void>;
  readonly verifyActive?: () => Promise<void>;
} = {}): ProjectMutationLease {
  const controller = options.controller ?? new AbortController();
  return Object.freeze({
    release: options.release ?? (async () => undefined),
    signal: controller.signal,
    verifyActive: options.verifyActive ?? (async () => undefined),
  });
}

describe("NativeProjectMutationLease", () => {
  it("keeps native authority private and awaits helper exit before resolving", async () => {
    const release = Promise.withResolvers<void>();
    const operation = vi.fn(async () => "mutated");
    const releaseLease = vi.fn(() => release.promise);
    const target = new NativeProjectMutationLease({
      acquireLease: vi.fn(async () => nativeLease({ release: releaseLease })),
    });

    let status: "pending" | "settled" = "pending";
    const pending = target.withLease(PROJECT_ID, operation);
    void pending.finally(() => { status = "settled"; });
    await vi.waitFor(() => expect(releaseLease).toHaveBeenCalledTimes(1));

    expect(operation).toHaveBeenCalledOnce();
    expect(status).toBe("pending");
    release.resolve();
    await expect(pending).resolves.toBe("mutated");
    expect(releaseLease).toHaveBeenCalledTimes(1);
  });

  it("releases exactly once and preserves a sanitized primary operation failure", async () => {
    const primary = Object.assign(new Error("Project operation failed"), {
      code: "PROJECT_CONFLICT",
    });
    const releaseLease = vi.fn(async () => {
      throw new Error("native stderr secret");
    });
    const target = new NativeProjectMutationLease({
      acquireLease: vi.fn(async () => nativeLease({ release: releaseLease })),
    });

    const failure = await captureFailure(target.withLease(PROJECT_ID, async () => {
      throw primary;
    }));

    expect(failure).toBe(primary);
    expect(String(failure)).not.toContain("native stderr secret");
    expect(releaseLease).toHaveBeenCalledTimes(1);
  });

  it("fails closed without invoking the operation when acquisition fails", async () => {
    const operation = vi.fn(async () => undefined);
    const target = new NativeProjectMutationLease({
      acquireLease: vi.fn(async () => {
        throw new Error("/private/native-helper");
      }),
    });

    const failure = await captureFailure(target.withLease(PROJECT_ID, operation));

    expect(failure).toMatchObject({ message: "Project mutation lease failed" });
    expect(String(failure)).not.toContain("/private/native-helper");
    expect(operation).not.toHaveBeenCalled();
  });

  it("fails closed after a release failure without retrying native authority", async () => {
    const releaseLease = vi.fn(async () => {
      throw new Error("native stderr secret");
    });
    const target = new NativeProjectMutationLease({
      acquireLease: vi.fn(async () => nativeLease({ release: releaseLease })),
    });

    const failure = await captureFailure(
      target.withLease(PROJECT_ID, async () => "already-mutated"),
    );

    expect(failure).toMatchObject({ message: "Project mutation lease failed" });
    expect(String(failure)).not.toContain("native stderr secret");
    expect(releaseLease).toHaveBeenCalledTimes(1);
  });

  it("passes only a Main liveness guard and delegates a fresh native fence", async () => {
    const controller = new AbortController();
    const verifyActive = vi.fn(async () => undefined);
    const release = vi.fn(async () => undefined);
    const target = new NativeProjectMutationLease({
      acquireLease: vi.fn(async () => nativeLease({ controller, release, verifyActive })),
    });
    let observed: ProjectMutationLeaseGuard | undefined;

    await expect(target.withLease(PROJECT_ID, async (guard) => {
      observed = guard;
      await guard.verifyActive();
      return "mutated";
    })).resolves.toBe("mutated");

    expect(Object.keys(observed!).sort()).toEqual(["signal", "verifyActive"]);
    expect(observed!.signal).toBe(controller.signal);
    expect(Reflect.has(observed!, "release")).toBe(false);
    expect(verifyActive).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
  });

  it("awaits an operation after lease-signal abort instead of abandoning it", async () => {
    const controller = new AbortController();
    const finish = Promise.withResolvers<string>();
    const entered = Promise.withResolvers<void>();
    const release = vi.fn(async () => undefined);
    const target = new NativeProjectMutationLease({
      acquireLease: vi.fn(async () => nativeLease({ controller, release })),
    });
    let settled = false;
    let observed: ProjectMutationLeaseGuard | undefined;
    const pending = target.withLease(PROJECT_ID, async (guard) => {
      observed = guard;
      entered.resolve();
      return await finish.promise;
    });
    void pending.finally(() => { settled = true; });
    await entered.promise;

    controller.abort();
    await Promise.resolve();

    expect(settled).toBe(false);
    expect(release).not.toHaveBeenCalled();
    finish.resolve("finished");
    await expect(pending).resolves.toBe("finished");
    expect(observed!.signal).toBe(controller.signal);
    expect(release).toHaveBeenCalledOnce();
  });
});

describe("native filesystem guard startup derivation", () => {
  it("derives the lease root only from the protected .onepix root", () => {
    const onePixRoot = join("/", "Users", "alice", ".onepix");

    expect(deriveProjectLeaseRoot(onePixRoot)).toBe(
      join(onePixRoot, "runtime-v1", "data", "project-leases"),
    );
  });

  it.each([
    ["darwin", "x64", "darwin-x64"],
    ["darwin", "arm64", "darwin-arm64"],
    ["win32", "x64", "win32-x64"],
    ["linux", "x64", "linux-x64"],
  ] as const)("maps %s/%s to the exact packaged target", (platform, arch, expected) => {
    expect(nativeFsGuardTarget(platform, arch)).toBe(expected);
  });

  it("derives the native resources root independently from fixture resources", () => {
    expect(resolveNativeFsGuardResourcesRoot(
      join("/", "repo", "apps", "desktop"),
      false,
      join("/", "fixture", "resources"),
      "darwin-x64",
    )).toBe(join("/", "repo", ".cache", "native-fs-guard", "darwin-x64"));
    expect(resolveNativeFsGuardResourcesRoot(
      join("/", "Applications", "onePix.app", "Contents", "Resources", "app.asar"),
      true,
      join("/", "Applications", "onePix.app", "Contents", "Resources"),
      "darwin-x64",
    )).toBe(join("/", "Applications", "onePix.app", "Contents", "Resources"));
  });

  it("rejects untrusted roots and unsupported targets without a fallback", () => {
    expect(() => deriveProjectLeaseRoot("relative/user-data"))
      .toThrow("Native filesystem guard unavailable");
    expect(() => deriveProjectLeaseRoot(join("/", "trusted", "user-data")))
      .toThrow("Native filesystem guard unavailable");
    expect(() => nativeFsGuardTarget("win32", "arm64"))
      .toThrow("Native filesystem guard unavailable");
  });
});

async function captureFailure(operation: Promise<unknown>): Promise<unknown> {
  try {
    await operation;
  } catch (error) {
    return error;
  }
  throw new Error("Expected operation to fail");
}
