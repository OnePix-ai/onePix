import { join } from "node:path";

import type { ProjectId } from "@onepix/domain";
import { describe, expect, it, vi } from "vitest";

import {
  NativeProjectMutationLease,
} from "../src/main/project-mutation-lease.js";
import {
  deriveProjectLeaseRoot,
  nativeFsGuardTarget,
} from "../src/native-fs-guard/startup.js";

const PROJECT_ID = `project_${"a".repeat(26)}` as ProjectId;

describe("NativeProjectMutationLease", () => {
  it("keeps native authority private and awaits helper exit before resolving", async () => {
    const release = Promise.withResolvers<void>();
    const operation = vi.fn(async () => "mutated");
    const releaseLease = vi.fn(() => release.promise);
    const target = new NativeProjectMutationLease({
      acquireLease: vi.fn(async () => Object.freeze({ release: releaseLease })),
    });

    let status: "pending" | "settled" = "pending";
    const pending = target.withLease(PROJECT_ID, operation);
    void pending.finally(() => { status = "settled"; });
    await vi.waitFor(() => expect(releaseLease).toHaveBeenCalledTimes(1));

    expect(operation).toHaveBeenCalledWith();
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
      acquireLease: vi.fn(async () => Object.freeze({ release: releaseLease })),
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
      acquireLease: vi.fn(async () => Object.freeze({ release: releaseLease })),
    });

    const failure = await captureFailure(
      target.withLease(PROJECT_ID, async () => "already-mutated"),
    );

    expect(failure).toMatchObject({ message: "Project mutation lease failed" });
    expect(String(failure)).not.toContain("native stderr secret");
    expect(releaseLease).toHaveBeenCalledTimes(1);
  });
});

describe("native filesystem guard startup derivation", () => {
  it("derives the fixed repository-owned lease root", () => {
    const userDataRoot = join("/", "trusted", "onepix-user-data");

    expect(deriveProjectLeaseRoot(userDataRoot)).toBe(
      join(userDataRoot, "onepix", "project-leases"),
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

  it("rejects untrusted roots and unsupported targets without a fallback", () => {
    expect(() => deriveProjectLeaseRoot("relative/user-data"))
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
