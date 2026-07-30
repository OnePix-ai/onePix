import {
  access,
  link as linkFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  unlink as unlinkFile,
  writeFile,
} from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

// @ts-expect-error Executable Node scripts intentionally have no declaration files.
import { acquireM5ARepeatClaim, M5A_REPEAT_CLAIM_STALE_MS, releaseM5ARepeatClaim } from "../../scripts/m5a/repeat-claim.mjs";
// @ts-expect-error Executable Node scripts intentionally have no declaration files.
import * as evidenceSchemaModule from "../../scripts/m5a/evidence-schema.mjs";
// @ts-expect-error Executable Node scripts intentionally have no declaration files.
import * as evidenceStoreModule from "../../scripts/m5a/evidence-store.mjs";

const {
  M5A_EVIDENCE_SCHEMA_VERSION,
  M5A_GENERATION_TRANSITIONS,
  M5A_LOCAL_TRUST_SCOPE,
  assertM5AGenerationTransition,
  parseM5AGenerationRecord,
  parseM5ATrustedRecord,
} = evidenceSchemaModule;
const {
  createM5AEvidenceStore,
  readM5AEvidenceRecord,
  transitionM5AGeneration,
  writeM5AEvidenceAtomic,
} = evidenceStoreModule;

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

  it("recovers a stale inactive recovery lock after its owner crashes", async () => {
    const directory = await root();
    await writeFile(join(directory, "repeat-claim.json"), JSON.stringify({
      candidate: identity.candidate,
      createdAtMs: 1,
      generationId: identity.generationId,
      ownerToken: "stale-owner",
      pid: 44,
    }), "utf8");
    await writeFile(join(directory, "repeat-claim-recovery.lock"), JSON.stringify({
      candidate: identity.candidate,
      createdAtMs: 1,
      generationId: identity.generationId,
      ownerToken: "crashed-recovery-owner",
      pid: 55,
    }), "utf8");

    const owner = await acquireM5ARepeatClaim(directory, identity, dependencies({
      now: () => 2 + M5A_REPEAT_CLAIM_STALE_MS,
      ownerToken: () => "replacement-owner",
    }));

    await expect(access(join(directory, "repeat-claim-recovery.lock"))).rejects.toMatchObject({ code: "ENOENT" });
    await owner.release();
  });

  it("fails closed for malformed recovery-lock state", async () => {
    const directory = await root();
    const recoveryPath = join(directory, "repeat-claim-recovery.lock");
    await writeFile(join(directory, "repeat-claim.json"), JSON.stringify({
      candidate: identity.candidate,
      createdAtMs: 1,
      generationId: identity.generationId,
      ownerToken: "stale-owner",
      pid: 44,
    }), "utf8");
    await writeFile(recoveryPath, "not-json", "utf8");

    await expect(acquireM5ARepeatClaim(directory, identity, dependencies({
      now: () => 2 + M5A_REPEAT_CLAIM_STALE_MS,
    }))).rejects.toThrow("M5A repeat claim is invalid");
    await expect(readFile(recoveryPath, "utf8")).resolves.toBe("not-json");
  });

  it("does not publish a partial recovery lock when state writing is interrupted", async () => {
    const directory = await root();
    const claimPath = join(directory, "repeat-claim.json");
    const recoveryPath = join(directory, "repeat-claim-recovery.lock");
    await writeFile(claimPath, JSON.stringify({
      candidate: identity.candidate,
      createdAtMs: 1,
      generationId: identity.generationId,
      ownerToken: "stale-owner",
      pid: 44,
    }), "utf8");

    await expect(acquireM5ARepeatClaim(directory, identity, dependencies({
      now: () => 2 + M5A_REPEAT_CLAIM_STALE_MS,
      writeFile: async (...args: Parameters<typeof writeFile>) => {
        const target = args[0];
        if (target === claimPath) {
          throw Object.assign(new Error("claim exists"), { code: "EEXIST" });
        }
        if (typeof target === "string" && target.includes("repeat-claim-recovery.lock")) {
          await writeFile(target, "{", "utf8");
          throw new Error("recovery publication interrupted");
        }
        await writeFile(...args);
      },
    }))).rejects.toThrow("recovery publication interrupted");
    await expect(access(recoveryPath)).rejects.toMatchObject({ code: "ENOENT" });

    const owner = await acquireM5ARepeatClaim(directory, identity, dependencies({
      now: () => 2 + M5A_REPEAT_CLAIM_STALE_MS,
      ownerToken: () => "recovered-owner",
    }));
    await owner.release();
  });

  it("ignores an interrupted temporary recovery state after the writer crashes", async () => {
    const directory = await root();
    const claimPath = join(directory, "repeat-claim.json");
    await writeFile(claimPath, JSON.stringify({
      candidate: identity.candidate,
      createdAtMs: 1,
      generationId: identity.generationId,
      ownerToken: "stale-owner",
      pid: 44,
    }), "utf8");
    await writeFile(join(directory, ".repeat-claim-recovery.lock.pending-interrupted"), "{", "utf8");

    const owner = await acquireM5ARepeatClaim(directory, identity, dependencies({
      now: () => 2 + M5A_REPEAT_CLAIM_STALE_MS,
      ownerToken: () => "recovered-owner",
    }));
    await owner.release();
  });

  it("does not publish after an empty marker observation when an active handoff removes the recovery lock", async () => {
    const directory = await root();
    const claimPath = join(directory, "repeat-claim.json");
    const recoveryPath = join(directory, "repeat-claim-recovery.lock");
    const staleState = JSON.stringify({
      candidate: identity.candidate,
      createdAtMs: 1,
      generationId: identity.generationId,
      ownerToken: "stale-owner",
      pid: 44,
    });
    await writeFile(claimPath, staleState, "utf8");
    await writeFile(recoveryPath, staleState, "utf8");

    let allowFirstInventory!: () => void;
    let firstObservedEmpty!: () => void;
    const firstMayContinue = new Promise<void>((resolvePromise) => { allowFirstInventory = resolvePromise; });
    const firstObserved = new Promise<void>((resolvePromise) => { firstObservedEmpty = resolvePromise; });
    let firstInventoryPaused = false;
    const firstRecoveryPublications: string[] = [];
    const first = acquireM5ARepeatClaim(directory, identity, dependencies({
      link: async (source: string, target: string) => {
        await linkFile(source, target);
        if (target === recoveryPath) firstRecoveryPublications.push(target);
      },
      now: () => 2 + M5A_REPEAT_CLAIM_STALE_MS,
      ownerToken: () => "first-owner",
      readdir: async (path: string) => {
        const names = await readdir(path);
        if (
          !firstInventoryPaused &&
          names.every((name) => !name.startsWith("repeat-claim-recovery.lock.handoff-"))
        ) {
          firstInventoryPaused = true;
          firstObservedEmpty();
          await firstMayContinue;
        }
        return names;
      },
    }));

    await firstObserved;
    let allowSecondPublication!: () => void;
    let secondRemovedRecovery!: () => void;
    const secondMayPublish = new Promise<void>((resolvePromise) => { allowSecondPublication = resolvePromise; });
    const secondRemoved = new Promise<void>((resolvePromise) => { secondRemovedRecovery = resolvePromise; });
    let secondRemovalPaused = false;
    const second = acquireM5ARepeatClaim(directory, identity, dependencies({
      now: () => 2 + M5A_REPEAT_CLAIM_STALE_MS,
      ownerToken: () => "second-owner",
      unlinkRecoveryState: async (path: string) => {
        await unlinkFile(path);
        if (!secondRemovalPaused && path === recoveryPath) {
          secondRemovalPaused = true;
          secondRemovedRecovery();
          await secondMayPublish;
        }
      },
    }));

    await secondRemoved;
    try {
      const handoffNames = (await readdir(directory))
        .filter((name) => name.startsWith("repeat-claim-recovery.lock.handoff-"));
      expect(handoffNames).toHaveLength(1);
      await expect(readFile(join(directory, handoffNames[0]!), "utf8")).resolves.toContain("second-owner");

      allowFirstInventory();
      const [firstResult] = await Promise.allSettled([first]);
      expect(firstResult?.status).toBe("rejected");
      if (firstResult?.status === "rejected") {
        expect(firstResult.reason).toMatchObject({
          message: "M5A repeat generation is already claimed",
        });
      }
      expect(firstRecoveryPublications).toEqual([]);
      await expect(access(recoveryPath)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      allowFirstInventory();
      allowSecondPublication();
      const [firstResult, secondResult] = await Promise.allSettled([first, second]);
      if (secondResult?.status === "fulfilled") await secondResult.value.release();
      if (firstResult?.status === "fulfilled") await firstResult.value.release();
    }
  });

  it("serializes two absent-state contenders before either publishes the recovery lock", async () => {
    const directory = await root();
    const claimPath = join(directory, "repeat-claim.json");
    const recoveryPath = join(directory, "repeat-claim-recovery.lock");
    await writeFile(claimPath, JSON.stringify({
      candidate: identity.candidate,
      createdAtMs: 1,
      generationId: identity.generationId,
      ownerToken: "stale-owner",
      pid: 44,
    }), "utf8");

    let allowFirstLink!: () => void;
    let firstLinked!: (target: string) => void;
    const firstMayContinue = new Promise<void>((resolvePromise) => { allowFirstLink = resolvePromise; });
    const firstLinkedState = new Promise<string>((resolvePromise) => { firstLinked = resolvePromise; });
    let firstLinkPaused = false;
    const first = acquireM5ARepeatClaim(directory, identity, dependencies({
      link: async (source: string, target: string) => {
        await linkFile(source, target);
        if (!firstLinkPaused) {
          firstLinkPaused = true;
          firstLinked(target);
          await firstMayContinue;
        }
      },
      now: () => 2 + M5A_REPEAT_CLAIM_STALE_MS,
      ownerToken: () => "first-owner",
    }));

    const firstTarget = await firstLinkedState;
    const second = acquireM5ARepeatClaim(directory, identity, dependencies({
      now: () => 2 + M5A_REPEAT_CLAIM_STALE_MS,
      ownerToken: () => "second-owner",
    }));
    const [secondResult] = await Promise.allSettled([second]);
    try {
      expect(secondResult?.status).toBe("rejected");
      if (secondResult?.status === "rejected") {
        expect(secondResult.reason).toMatchObject({
          message: "M5A repeat generation is already claimed",
        });
      }
      expect(firstTarget).toMatch(/repeat-claim-recovery\.lock\.handoff-[a-f0-9]{64}$/u);
      await expect(access(recoveryPath)).rejects.toMatchObject({ code: "ENOENT" });
      const handoffNames = (await readdir(directory))
        .filter((name) => name.startsWith("repeat-claim-recovery.lock.handoff-"));
      expect(handoffNames).toHaveLength(1);
      await expect(readFile(join(directory, handoffNames[0]!), "utf8")).resolves.toBe(JSON.stringify({
        candidate: identity.candidate,
        createdAtMs: 2 + M5A_REPEAT_CLAIM_STALE_MS,
        generationId: identity.generationId,
        ownerToken: "first-owner",
        pid: 1234,
      }));
    } finally {
      allowFirstLink();
      const [firstResult] = await Promise.allSettled([first]);
      if (firstResult?.status === "fulfilled") await firstResult.value.release();
    }
  });

  it("recovers an absent-state marker after its exclusive owner crashes", async () => {
    const directory = await root();
    const claimPath = join(directory, "repeat-claim.json");
    const recoveryPath = join(directory, "repeat-claim-recovery.lock");
    await writeFile(claimPath, JSON.stringify({
      candidate: identity.candidate,
      createdAtMs: 1,
      generationId: identity.generationId,
      ownerToken: "stale-owner",
      pid: 44,
    }), "utf8");
    let crashTarget = "";

    await expect(acquireM5ARepeatClaim(directory, identity, dependencies({
      link: async (source: string, target: string) => {
        await linkFile(source, target);
        crashTarget = target;
        throw new Error("absent-state owner crashed");
      },
      now: () => 2,
      ownerToken: () => "crashed-owner",
      pid: 55,
    }))).rejects.toThrow("absent-state owner crashed");

    expect(crashTarget).toMatch(/repeat-claim-recovery\.lock\.handoff-[a-f0-9]{64}$/u);
    await expect(access(recoveryPath)).rejects.toMatchObject({ code: "ENOENT" });
    const crashedHandoffs = (await readdir(directory))
      .filter((name) => name.startsWith("repeat-claim-recovery.lock.handoff-"));
    expect(crashedHandoffs).toHaveLength(1);
    await expect(readFile(join(directory, crashedHandoffs[0]!), "utf8")).resolves.toBe(JSON.stringify({
      candidate: identity.candidate,
      createdAtMs: 2,
      generationId: identity.generationId,
      ownerToken: "crashed-owner",
      pid: 55,
    }));

    const checkedPids: number[] = [];
    const owner = await acquireM5ARepeatClaim(directory, identity, dependencies({
      isProcessActive: (pid: number) => {
        checkedPids.push(pid);
        return false;
      },
      now: () => 3 + M5A_REPEAT_CLAIM_STALE_MS,
      ownerToken: () => "replacement-owner",
      pid: 66,
    }));
    expect(checkedPids).toEqual([55, 44]);
    await expect(readFile(claimPath, "utf8")).resolves.toContain("replacement-owner");
    await expect(access(recoveryPath)).rejects.toMatchObject({ code: "ENOENT" });
    const remainingHandoffs = (await readdir(directory))
      .filter((name) => name.startsWith("repeat-claim-recovery.lock.handoff-"));
    expect(remainingHandoffs).toEqual(crashedHandoffs);
    await owner.release();
  });

  it("blocks an absent recovery lock when an active handoff marker exists", async () => {
    const directory = await root();
    const claimPath = join(directory, "repeat-claim.json");
    const recoveryPath = join(directory, "repeat-claim-recovery.lock");
    const staleState = JSON.stringify({
      candidate: identity.candidate,
      createdAtMs: 1,
      generationId: identity.generationId,
      ownerToken: "stale-owner",
      pid: 44,
    });
    await writeFile(claimPath, staleState, "utf8");
    const handoffDigest = createHash("sha256").update(staleState).digest("hex");
    const markerPath = join(directory, `repeat-claim-recovery.lock.handoff-${handoffDigest}`);
    const activeMarker = JSON.stringify({
      candidate: identity.candidate,
      createdAtMs: 1,
      generationId: identity.generationId,
      ownerToken: "active-handoff-owner",
      pid: 55,
    });
    await writeFile(markerPath, activeMarker, "utf8");

    await expect(acquireM5ARepeatClaim(directory, identity, dependencies({
      isProcessActive: (pid: number) => pid === 55,
      now: () => 2 + M5A_REPEAT_CLAIM_STALE_MS,
      ownerToken: () => "losing-owner",
    }))).rejects.toThrow("M5A repeat generation is already claimed");
    await expect(access(recoveryPath)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(claimPath, "utf8")).resolves.toBe(staleState);
    await expect(readFile(markerPath, "utf8")).resolves.toBe(activeMarker);
  });

  it("fails closed for an absent recovery lock with a malformed handoff marker", async () => {
    const directory = await root();
    const claimPath = join(directory, "repeat-claim.json");
    const recoveryPath = join(directory, "repeat-claim-recovery.lock");
    const staleState = JSON.stringify({
      candidate: identity.candidate,
      createdAtMs: 1,
      generationId: identity.generationId,
      ownerToken: "stale-owner",
      pid: 44,
    });
    await writeFile(claimPath, staleState, "utf8");
    const handoffDigest = createHash("sha256").update(staleState).digest("hex");
    const markerPath = join(directory, `repeat-claim-recovery.lock.handoff-${handoffDigest}`);
    await writeFile(markerPath, "not-json", "utf8");

    await expect(acquireM5ARepeatClaim(directory, identity, dependencies({
      now: () => 2 + M5A_REPEAT_CLAIM_STALE_MS,
      ownerToken: () => "losing-owner",
    }))).rejects.toThrow("M5A repeat claim is invalid");
    await expect(access(recoveryPath)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(claimPath, "utf8")).resolves.toBe(staleState);
    await expect(readFile(markerPath, "utf8")).resolves.toBe("not-json");
  });

  it("recovers an absent recovery lock from a valid stale handoff marker", async () => {
    const directory = await root();
    const claimPath = join(directory, "repeat-claim.json");
    const recoveryPath = join(directory, "repeat-claim-recovery.lock");
    const staleState = JSON.stringify({
      candidate: identity.candidate,
      createdAtMs: 1,
      generationId: identity.generationId,
      ownerToken: "stale-owner",
      pid: 44,
    });
    await writeFile(claimPath, staleState, "utf8");
    const handoffDigest = createHash("sha256").update(staleState).digest("hex");
    await writeFile(join(directory, `repeat-claim-recovery.lock.handoff-${handoffDigest}`), JSON.stringify({
      candidate: identity.candidate,
      createdAtMs: 1,
      generationId: identity.generationId,
      ownerToken: "stale-handoff-owner",
      pid: 55,
    }), "utf8");

    const owner = await acquireM5ARepeatClaim(directory, identity, dependencies({
      now: () => 2 + M5A_REPEAT_CLAIM_STALE_MS,
      ownerToken: () => "recovered-owner",
    }));
    await expect(readFile(claimPath, "utf8")).resolves.toContain("recovered-owner");
    await expect(access(recoveryPath)).rejects.toMatchObject({ code: "ENOENT" });
    await owner.release();
  });

  it("recovers a stale handoff marker after its owner crashes", async () => {
    const directory = await root();
    const claimPath = join(directory, "repeat-claim.json");
    const recoveryPath = join(directory, "repeat-claim-recovery.lock");
    const staleState = JSON.stringify({
      candidate: identity.candidate,
      createdAtMs: 1,
      generationId: identity.generationId,
      ownerToken: "stale-owner",
      pid: 44,
    });
    await writeFile(claimPath, staleState, "utf8");
    await writeFile(recoveryPath, staleState, "utf8");
    const handoffDigest = createHash("sha256").update(staleState).digest("hex");
    await writeFile(join(directory, `repeat-claim-recovery.lock.handoff-${handoffDigest}`), JSON.stringify({
      candidate: identity.candidate,
      createdAtMs: 1,
      generationId: identity.generationId,
      ownerToken: "crashed-handoff-owner",
      pid: 55,
    }), "utf8");

    const owner = await acquireM5ARepeatClaim(directory, identity, dependencies({
      now: () => 2 + M5A_REPEAT_CLAIM_STALE_MS,
      ownerToken: () => "recovered-owner",
    }));
    await expect(readFile(claimPath, "utf8")).resolves.toContain("recovered-owner");
    await owner.release();
  });

  it("does not let a contender rename a winner's fresh recovery lock after its final recheck", async () => {
    const directory = await root();
    const claimPath = join(directory, "repeat-claim.json");
    const recoveryPath = join(directory, "repeat-claim-recovery.lock");
    const staleState = JSON.stringify({
      candidate: identity.candidate,
      createdAtMs: 1,
      generationId: identity.generationId,
      ownerToken: "stale-owner",
      pid: 44,
    });
    await writeFile(claimPath, staleState, "utf8");
    await writeFile(recoveryPath, staleState, "utf8");
    let allowFirst!: () => void;
    let firstReachedFinalRecheck!: () => void;
    const firstMayContinue = new Promise<void>((resolvePromise) => { allowFirst = resolvePromise; });
    const firstReached = new Promise<void>((resolvePromise) => { firstReachedFinalRecheck = resolvePromise; });
    let recoveryReads = 0;
    const first = acquireM5ARepeatClaim(directory, identity, dependencies({
      now: () => 2 + M5A_REPEAT_CLAIM_STALE_MS,
      ownerToken: () => "first-owner",
      readFile: async (...args: Parameters<typeof readFile>) => {
        const bytes = await readFile(...args);
        if (args[0] === recoveryPath && ++recoveryReads === 2) {
          firstReachedFinalRecheck();
          await firstMayContinue;
        }
        return bytes;
      },
    }));

    await firstReached;
    let allowSecond!: () => void;
    let secondReachedRecovery!: () => void;
    const secondMayRecover = new Promise<void>((resolvePromise) => { allowSecond = resolvePromise; });
    const secondReached = new Promise<void>((resolvePromise) => { secondReachedRecovery = resolvePromise; });
    const second = acquireM5ARepeatClaim(directory, identity, dependencies({
      now: () => 2 + M5A_REPEAT_CLAIM_STALE_MS,
      ownerToken: () => "second-owner",
      beforeStaleRecovery: async () => {
        secondReachedRecovery();
        await secondMayRecover;
      },
    }));

    await secondReached;
    allowFirst();
    try {
      await expect(first).rejects.toThrow("M5A repeat generation is already claimed");
      await expect(readFile(recoveryPath, "utf8")).resolves.toContain("second-owner");
    } finally {
      allowSecond();
      const [, secondResult] = await Promise.allSettled([first, second]);
      if (secondResult.status === "fulfilled") await secondResult.value.release();
    }
  });

  it("keeps an active recovery lock for its exact owner while a contender loses", async () => {
    const directory = await root();
    const claimPath = join(directory, "repeat-claim.json");
    const recoveryPath = join(directory, "repeat-claim-recovery.lock");
    await writeFile(claimPath, JSON.stringify({
      candidate: identity.candidate,
      createdAtMs: 1,
      generationId: identity.generationId,
      ownerToken: "stale-owner",
      pid: 44,
    }), "utf8");
    let allowFirstRecovery!: () => void;
    let firstReachedRecovery!: () => void;
    const initialNow = 2 + M5A_REPEAT_CLAIM_STALE_MS;
    let now = initialNow;
    const firstMayRecover = new Promise<void>((resolvePromise) => { allowFirstRecovery = resolvePromise; });
    const firstReached = new Promise<void>((resolvePromise) => { firstReachedRecovery = resolvePromise; });
    const first = acquireM5ARepeatClaim(directory, identity, dependencies({
      now: () => now,
      ownerToken: () => "first-recovery-owner",
      pid: 1234,
      beforeStaleRecovery: async () => {
        firstReachedRecovery();
        await firstMayRecover;
      },
    }));

    await firstReached;
    try {
      await expect(readFile(recoveryPath, "utf8")).resolves.toBe(JSON.stringify({
        candidate: identity.candidate,
        createdAtMs: initialNow,
        generationId: identity.generationId,
        ownerToken: "first-recovery-owner",
        pid: 1234,
      }));
      now += M5A_REPEAT_CLAIM_STALE_MS + 1;
      const checkedPids: number[] = [];
      await expect(acquireM5ARepeatClaim(directory, identity, dependencies({
        isProcessActive: (pid: number) => {
          checkedPids.push(pid);
          return pid === 1234;
        },
        now: () => now,
        ownerToken: () => "losing-owner",
      }))).rejects.toThrow("M5A repeat generation is already claimed");
      expect(checkedPids).toEqual([1234]);
      await expect(readFile(recoveryPath, "utf8")).resolves.toContain("first-recovery-owner");
    } finally {
      allowFirstRecovery();
    }
    const owner = await first;
    await expect(access(recoveryPath)).rejects.toMatchObject({ code: "ENOENT" });
    await owner.release();
  });

  it("keeps a contender from unlinking a claim after another contender's final stale recheck", async () => {
    const directory = await root();
    const path = join(directory, "repeat-claim.json");
    await writeFile(path, JSON.stringify({
      candidate: identity.candidate,
      createdAtMs: 1,
      generationId: identity.generationId,
      ownerToken: "stale-owner",
      pid: 44,
    }), "utf8");
    let allowFirstUnlink!: () => void;
    let firstReachedUnlink!: () => void;
    const firstMayUnlink = new Promise<void>((resolvePromise) => { allowFirstUnlink = resolvePromise; });
    const firstReached = new Promise<void>((resolvePromise) => { firstReachedUnlink = resolvePromise; });
    let unlinks = 0;
    const first = acquireM5ARepeatClaim(directory, identity, dependencies({
      now: () => 2 + M5A_REPEAT_CLAIM_STALE_MS,
      ownerToken: () => "first-owner",
      unlink: async (claimPath: string) => {
        unlinks += 1;
        if (unlinks === 1) {
          firstReachedUnlink();
          await firstMayUnlink;
        }
        await unlinkFile(claimPath);
      },
    }));
    await firstReached;
    try {
      await expect(acquireM5ARepeatClaim(directory, identity, dependencies({
        now: () => 2 + M5A_REPEAT_CLAIM_STALE_MS,
        ownerToken: () => "second-owner",
      }))).rejects.toThrow("M5A repeat generation is already claimed");
    } finally {
      allowFirstUnlink();
    }
    const owner = await first;
    await expect(readFile(path, "utf8")).resolves.toContain("first-owner");
    await owner.release();
  });

  it("rejects and removes a claim when aborted while its exclusive write is pending", async () => {
    const directory = await root();
    const path = join(directory, "repeat-claim.json");
    const controller = new AbortController();
    let allowWrite!: () => void;
    let writeStarted!: () => void;
    const writeMayFinish = new Promise<void>((resolvePromise) => { allowWrite = resolvePromise; });
    const writeStartedPromise = new Promise<void>((resolvePromise) => { writeStarted = resolvePromise; });
    const acquisition = acquireM5ARepeatClaim(directory, identity, dependencies({
      signal: controller.signal,
      writeFile: async (...args: Parameters<typeof writeFile>) => {
        writeStarted();
        await writeMayFinish;
        await writeFile(...args);
      },
    }));

    await writeStartedPromise;
    controller.abort();
    allowWrite();

    await expect(acquisition).rejects.toThrow("M5A repeat claim aborted");
    await expect(access(path)).rejects.toMatchObject({ code: "ENOENT" });
  });
});

const schemaIdentity = Object.freeze({
  candidate: "a".repeat(40),
  command_set_sha256: "b".repeat(64),
  generation_id: "m5a-generation-12345678-1234-4234-8234-123456789abc",
  lockfile_sha256: "c".repeat(64),
  safe_snapshot_id: `m5a_safe_snapshot_${"d".repeat(64)}`,
  safe_snapshot_sha256: "d".repeat(64),
  schema_version: 2,
  toolchain_policy_sha256: "e".repeat(64),
  trust_scope: "local-controlled-checkout-v1",
});

function generation(
  status = "claimed",
  overrides: Record<string, unknown> = {},
) {
  return {
    ...schemaIdentity,
    claimed_at: "2026-07-30T01:00:00.000Z",
    status,
    updated_at: "2026-07-30T01:00:00.000Z",
    ...overrides,
  };
}

describe("M5A schema-2 evidence lifecycle", () => {
  it("accepts only the exact shared identity and generation keys", () => {
    expect(M5A_EVIDENCE_SCHEMA_VERSION).toBe(2);
    expect(M5A_LOCAL_TRUST_SCOPE).toBe("local-controlled-checkout-v1");
    expect(parseM5AGenerationRecord(generation())).toEqual(generation());

    expect(() => parseM5AGenerationRecord({
      ...generation(),
      schema_version: 1,
    })).toThrow("M5A evidence generation is invalid");
    expect(() => {
      const { lockfile_sha256: _missing, ...missing } = generation();
      return parseM5AGenerationRecord(missing);
    }).toThrow("M5A evidence generation is invalid");
    expect(() => parseM5AGenerationRecord({
      ...generation(),
      trusted_run_id: "424242",
    })).toThrow("M5A evidence generation is invalid");
  });

  it("freezes the exact state machine and rejects skipped or terminal transitions", () => {
    expect(M5A_GENERATION_TRANSITIONS).toEqual({
      claimed: ["canonical-running", "failed"],
      "canonical-running": ["canonical-passed", "failed"],
      "canonical-passed": ["repeat-running", "failed"],
      "repeat-running": ["repeat-passed", "failed"],
      "repeat-passed": ["audited", "failed"],
      audited: [],
      failed: [],
    });

    const running = generation("canonical-running", {
      updated_at: "2026-07-30T01:00:01.000Z",
    });
    expect(assertM5AGenerationTransition(generation(), running)).toEqual(running);
    expect(() => assertM5AGenerationTransition(
      generation(),
      generation("repeat-running", {
        updated_at: "2026-07-30T01:00:01.000Z",
      }),
    )).toThrow("M5A evidence generation transition is invalid");
    expect(() => assertM5AGenerationTransition(
      generation("failed"),
      generation("audited", {
        updated_at: "2026-07-30T01:00:01.000Z",
      }),
    )).toThrow("M5A evidence generation transition is invalid");
  });

  it("does not accept a local generation as a trusted wrapper", () => {
    expect(() => parseM5ATrustedRecord(generation("repeat-passed")))
      .toThrow("M5A trusted evidence record is invalid");
  });

  it("writes canonical JSON atomically and exact-compares transitions", async () => {
    const directory = await root();
    const evidenceRoot = join(directory, "local");
    await mkdir(evidenceRoot);
    const store = await createM5AEvidenceStore(evidenceRoot);
    const claimed = parseM5AGenerationRecord(generation());

    await expect(writeM5AEvidenceAtomic(
      store,
      "generation.json",
      claimed,
    )).resolves.toMatch(/^[a-f0-9]{64}$/u);
    await expect(readM5AEvidenceRecord(
      store,
      "generation.json",
      parseM5AGenerationRecord,
    )).resolves.toEqual(claimed);

    const next = generation("canonical-running", {
      updated_at: "2026-07-30T01:00:01.000Z",
    });
    await expect(transitionM5AGeneration(store, claimed, next))
      .resolves.toEqual(next);
    await expect(transitionM5AGeneration(
      store,
      claimed,
      generation("failed", {
        updated_at: "2026-07-30T01:00:02.000Z",
      }),
    )).rejects.toThrow("M5A evidence generation does not match");

    expect(await readFile(join(evidenceRoot, "generation.json"), "utf8"))
      .toBe(`${JSON.stringify(next, Object.keys(next).sort())}\n`);
  });

  it("rejects a changed parent identity immediately before rename", async () => {
    const directory = await root();
    const evidenceRoot = join(directory, "local");
    await mkdir(evidenceRoot);
    let parentChecks = 0;
    const store = await createM5AEvidenceStore(evidenceRoot, {
      identifyPath: async (path: string, identify: (path: string) => Promise<unknown>) => {
        const identified = await identify(path) as Record<string, unknown>;
        if (path === evidenceRoot && ++parentChecks === 2) {
          return { ...identified, ino: Number(identified.ino) + 1 };
        }
        return identified;
      },
    });

    await expect(writeM5AEvidenceAtomic(
      store,
      "generation.json",
      parseM5AGenerationRecord(generation()),
    )).rejects.toThrow("M5A evidence path identity changed");
    await expect(access(join(evidenceRoot, "generation.json")))
      .rejects.toMatchObject({ code: "ENOENT" });
    expect((await readdir(evidenceRoot)).filter((name) => name.includes(".tmp")))
      .toEqual([]);
  });
});
