import { access, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

// @ts-expect-error Executable Node scripts intentionally have no declaration files.
import { acquireM5ARepeatClaim, M5A_REPEAT_CLAIM_STALE_MS, releaseM5ARepeatClaim } from "../../scripts/m5a/repeat-claim.mjs";

const identity = Object.freeze({
  candidate: "a".repeat(40),
  generationId: "m5a-generation-12345678-1234-1234-1234-123456789abc",
});
const cleanup: string[] = [];

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(async (root) => {
    await import("node:fs/promises").then(({ rm }) => rm(root, { force: true, recursive: true }));
  }));
});

async function root(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "onepix-m5a-repeat-claim-"));
  cleanup.push(directory);
  return directory;
}

function dependencies(overrides: Record<string, unknown> = {}) {
  return {
    isProcessActive: () => false,
    now: () => 1_000_000,
    ownerToken: () => "owner-token",
    pid: 1234,
    ...overrides,
  };
}

describe("M5A repeat claims", () => {
  it("documents the fixed twenty-four-hour stale bound", () => {
    expect(M5A_REPEAT_CLAIM_STALE_MS).toBe(86_400_000);
  });

  it("lets only the owner token release a repeat claim", async () => {
    const directory = await root();
    const owner = await acquireM5ARepeatClaim(directory, identity, dependencies());
    await expect(acquireM5ARepeatClaim(directory, identity, dependencies()))
      .rejects.toThrow("M5A repeat generation is already claimed");
    await expect(releaseM5ARepeatClaim(directory, "wrong-token", dependencies()))
      .rejects.toThrow("M5A repeat claim owner mismatch");
    await owner.release();
  });

  it("recovers only a stale claim with an inactive PID", async () => {
    const directory = await root();
    await writeFile(join(directory, "repeat-claim.json"), JSON.stringify({
      candidate: identity.candidate,
      createdAtMs: 1,
      generationId: identity.generationId,
      ownerToken: "dead-owner",
      pid: 44,
    }), "utf8");

    await expect(acquireM5ARepeatClaim(directory, identity, dependencies({
      now: () => 1 + M5A_REPEAT_CLAIM_STALE_MS,
    }))).rejects.toThrow("M5A repeat generation is already claimed");
    await expect(acquireM5ARepeatClaim(directory, identity, dependencies({
      now: () => 2 + M5A_REPEAT_CLAIM_STALE_MS,
      ownerToken: () => "replacement-owner",
    }))).resolves.toMatchObject({ ownerToken: "replacement-owner" });
  });

  it("does not recover a stale claim held by an active PID", async () => {
    const directory = await root();
    await writeFile(join(directory, "repeat-claim.json"), JSON.stringify({
      candidate: identity.candidate,
      createdAtMs: 1,
      generationId: identity.generationId,
      ownerToken: "active-owner",
      pid: 44,
    }), "utf8");
    await expect(acquireM5ARepeatClaim(directory, identity, dependencies({
      isProcessActive: () => true,
      now: () => 2 + M5A_REPEAT_CLAIM_STALE_MS,
    }))).rejects.toThrow("M5A repeat generation is already claimed");
  });

  it("releases its own claim on abort", async () => {
    const directory = await root();
    const controller = new AbortController();
    let complete!: (error?: unknown) => void;
    const cleaned = new Promise<unknown>((resolvePromise) => { complete = resolvePromise; });
    await acquireM5ARepeatClaim(directory, identity, dependencies({
      onAbortCleanup: complete,
      signal: controller.signal,
    }));

    controller.abort();
    await expect(cleaned).resolves.toBeUndefined();

    await expect(access(join(directory, "repeat-claim.json"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("cannot unlink a valid replacement claim after losing contention", async () => {
    const directory = await root();
    const first = await acquireM5ARepeatClaim(directory, identity, dependencies());
    await first.release();
    const replacement = await acquireM5ARepeatClaim(directory, identity, dependencies({
      ownerToken: () => "replacement-owner",
    }));
    await expect(releaseM5ARepeatClaim(directory, "owner-token", dependencies()))
      .rejects.toThrow("M5A repeat claim owner mismatch");
    await expect(readFile(join(directory, "repeat-claim.json"), "utf8"))
      .resolves.toContain("replacement-owner");
    await replacement.release();
  });

  it("does not remove a replacement claim during stale recovery", async () => {
    const directory = await root();
    const path = join(directory, "repeat-claim.json");
    await writeFile(path, JSON.stringify({
      candidate: identity.candidate,
      createdAtMs: 1,
      generationId: identity.generationId,
      ownerToken: "stale-owner",
      pid: 44,
    }), "utf8");

    await expect(acquireM5ARepeatClaim(directory, identity, dependencies({
      beforeStaleRecovery: async () => {
        await writeFile(path, JSON.stringify({
          candidate: identity.candidate,
          createdAtMs: 2 + M5A_REPEAT_CLAIM_STALE_MS,
          generationId: identity.generationId,
          ownerToken: "replacement-owner",
          pid: 55,
        }), "utf8");
      },
      now: () => 2 + M5A_REPEAT_CLAIM_STALE_MS,
    }))).rejects.toThrow("M5A repeat generation is already claimed");
    await expect(readFile(path, "utf8")).resolves.toContain("replacement-owner");
  });
});
