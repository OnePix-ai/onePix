import { execFile } from "node:child_process";
import {
  access,
  link as linkFile,
  lstat,
  mkdir,
  mkdtemp,
  open as openFile,
  readFile,
  readdir,
  rename,
  symlink,
  unlink as unlinkFile,
  writeFile,
} from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

// @ts-expect-error Executable Node scripts intentionally have no declaration files.
import { acquirePROVIDER_CORERepeatClaim, PROVIDER_CORE_REPEAT_CLAIM_STALE_MS, releasePROVIDER_CORERepeatClaim } from "../../scripts/quality/provider-core/repeat-claim.mjs";
// @ts-expect-error Executable Node scripts intentionally have no declaration files.
import * as evidenceSchemaModule from "../../scripts/quality/provider-core/evidence-schema.mjs";
// @ts-expect-error Executable Node scripts intentionally have no declaration files.
import * as evidenceStoreModule from "../../scripts/quality/provider-core/evidence-store.mjs";

const {
  PROVIDER_CORE_EVIDENCE_SCHEMA_VERSION,
  PROVIDER_CORE_GENERATION_TRANSITIONS,
  PROVIDER_CORE_LOCAL_TRUST_SCOPE,
  assertPROVIDER_COREGenerationTransition,
  canonicalJson,
  parsePROVIDER_CORECanonicalRecord,
  parsePROVIDER_COREGenerationRecord,
  parsePROVIDER_CORERepeatSummaryRecord,
  parsePROVIDER_CORETrustedRecord,
  sha256,
} = evidenceSchemaModule;
const {
  createPROVIDER_COREEvidenceStore,
  PROVIDER_CORE_GENERATION_TRANSITION_LOCK_STALE_MS,
  readPROVIDER_COREEvidenceRecord,
  transitionPROVIDER_COREGeneration,
  writePROVIDER_COREEvidenceAtomic,
} = evidenceStoreModule;

const identity = Object.freeze({
  candidate: "a".repeat(40),
  generationId: "provider-core-generation-12345678-1234-1234-1234-123456789abc",
});
const cleanup: string[] = [];
const execFileAsync = promisify(execFile);

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(async (root) => {
    await import("node:fs/promises").then(({ rm }) => rm(root, { force: true, recursive: true }));
  }));
});

async function root(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "onepix-provider-core-repeat-claim-"));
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

describe("PROVIDER_CORE repeat claims", () => {
  it("documents the fixed twenty-four-hour stale bound", () => {
    expect(PROVIDER_CORE_REPEAT_CLAIM_STALE_MS).toBe(86_400_000);
  });

  it("lets only the owner token release a repeat claim", async () => {
    const directory = await root();
    const owner = await acquirePROVIDER_CORERepeatClaim(directory, identity, dependencies());
    await expect(acquirePROVIDER_CORERepeatClaim(directory, identity, dependencies()))
      .rejects.toThrow("PROVIDER_CORE repeat generation is already claimed");
    await expect(releasePROVIDER_CORERepeatClaim(directory, "wrong-token", dependencies()))
      .rejects.toThrow("PROVIDER_CORE repeat claim owner mismatch");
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

    await expect(acquirePROVIDER_CORERepeatClaim(directory, identity, dependencies({
      now: () => 1 + PROVIDER_CORE_REPEAT_CLAIM_STALE_MS,
    }))).rejects.toThrow("PROVIDER_CORE repeat generation is already claimed");
    await expect(acquirePROVIDER_CORERepeatClaim(directory, identity, dependencies({
      now: () => 2 + PROVIDER_CORE_REPEAT_CLAIM_STALE_MS,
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
    await expect(acquirePROVIDER_CORERepeatClaim(directory, identity, dependencies({
      isProcessActive: () => true,
      now: () => 2 + PROVIDER_CORE_REPEAT_CLAIM_STALE_MS,
    }))).rejects.toThrow("PROVIDER_CORE repeat generation is already claimed");
  });

  it("releases its own claim on abort", async () => {
    const directory = await root();
    const controller = new AbortController();
    let complete!: (error?: unknown) => void;
    const cleaned = new Promise<unknown>((resolvePromise) => { complete = resolvePromise; });
    await acquirePROVIDER_CORERepeatClaim(directory, identity, dependencies({
      onAbortCleanup: complete,
      signal: controller.signal,
    }));

    controller.abort();
    await expect(cleaned).resolves.toBeUndefined();

    await expect(access(join(directory, "repeat-claim.json"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("cannot unlink a valid replacement claim after losing contention", async () => {
    const directory = await root();
    const first = await acquirePROVIDER_CORERepeatClaim(directory, identity, dependencies());
    await first.release();
    const replacement = await acquirePROVIDER_CORERepeatClaim(directory, identity, dependencies({
      ownerToken: () => "replacement-owner",
    }));
    await expect(releasePROVIDER_CORERepeatClaim(directory, "owner-token", dependencies()))
      .rejects.toThrow("PROVIDER_CORE repeat claim owner mismatch");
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

    await expect(acquirePROVIDER_CORERepeatClaim(directory, identity, dependencies({
      beforeStaleRecovery: async () => {
        await writeFile(path, JSON.stringify({
          candidate: identity.candidate,
          createdAtMs: 2 + PROVIDER_CORE_REPEAT_CLAIM_STALE_MS,
          generationId: identity.generationId,
          ownerToken: "replacement-owner",
          pid: 55,
        }), "utf8");
      },
      now: () => 2 + PROVIDER_CORE_REPEAT_CLAIM_STALE_MS,
    }))).rejects.toThrow("PROVIDER_CORE repeat generation is already claimed");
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

    const owner = await acquirePROVIDER_CORERepeatClaim(directory, identity, dependencies({
      now: () => 2 + PROVIDER_CORE_REPEAT_CLAIM_STALE_MS,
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

    await expect(acquirePROVIDER_CORERepeatClaim(directory, identity, dependencies({
      now: () => 2 + PROVIDER_CORE_REPEAT_CLAIM_STALE_MS,
    }))).rejects.toThrow("PROVIDER_CORE repeat claim is invalid");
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

    await expect(acquirePROVIDER_CORERepeatClaim(directory, identity, dependencies({
      now: () => 2 + PROVIDER_CORE_REPEAT_CLAIM_STALE_MS,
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

    const owner = await acquirePROVIDER_CORERepeatClaim(directory, identity, dependencies({
      now: () => 2 + PROVIDER_CORE_REPEAT_CLAIM_STALE_MS,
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

    const owner = await acquirePROVIDER_CORERepeatClaim(directory, identity, dependencies({
      now: () => 2 + PROVIDER_CORE_REPEAT_CLAIM_STALE_MS,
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
    const first = acquirePROVIDER_CORERepeatClaim(directory, identity, dependencies({
      link: async (source: string, target: string) => {
        await linkFile(source, target);
        if (target === recoveryPath) firstRecoveryPublications.push(target);
      },
      now: () => 2 + PROVIDER_CORE_REPEAT_CLAIM_STALE_MS,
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
    const second = acquirePROVIDER_CORERepeatClaim(directory, identity, dependencies({
      now: () => 2 + PROVIDER_CORE_REPEAT_CLAIM_STALE_MS,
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
          message: "PROVIDER_CORE repeat generation is already claimed",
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
    const first = acquirePROVIDER_CORERepeatClaim(directory, identity, dependencies({
      link: async (source: string, target: string) => {
        await linkFile(source, target);
        if (!firstLinkPaused) {
          firstLinkPaused = true;
          firstLinked(target);
          await firstMayContinue;
        }
      },
      now: () => 2 + PROVIDER_CORE_REPEAT_CLAIM_STALE_MS,
      ownerToken: () => "first-owner",
    }));

    const firstTarget = await firstLinkedState;
    const second = acquirePROVIDER_CORERepeatClaim(directory, identity, dependencies({
      now: () => 2 + PROVIDER_CORE_REPEAT_CLAIM_STALE_MS,
      ownerToken: () => "second-owner",
    }));
    const [secondResult] = await Promise.allSettled([second]);
    try {
      expect(secondResult?.status).toBe("rejected");
      if (secondResult?.status === "rejected") {
        expect(secondResult.reason).toMatchObject({
          message: "PROVIDER_CORE repeat generation is already claimed",
        });
      }
      expect(firstTarget).toMatch(/repeat-claim-recovery\.lock\.handoff-[a-f0-9]{64}$/u);
      await expect(access(recoveryPath)).rejects.toMatchObject({ code: "ENOENT" });
      const handoffNames = (await readdir(directory))
        .filter((name) => name.startsWith("repeat-claim-recovery.lock.handoff-"));
      expect(handoffNames).toHaveLength(1);
      await expect(readFile(join(directory, handoffNames[0]!), "utf8")).resolves.toBe(JSON.stringify({
        candidate: identity.candidate,
        createdAtMs: 2 + PROVIDER_CORE_REPEAT_CLAIM_STALE_MS,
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

    await expect(acquirePROVIDER_CORERepeatClaim(directory, identity, dependencies({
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
    const owner = await acquirePROVIDER_CORERepeatClaim(directory, identity, dependencies({
      isProcessActive: (pid: number) => {
        checkedPids.push(pid);
        return false;
      },
      now: () => 3 + PROVIDER_CORE_REPEAT_CLAIM_STALE_MS,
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

    await expect(acquirePROVIDER_CORERepeatClaim(directory, identity, dependencies({
      isProcessActive: (pid: number) => pid === 55,
      now: () => 2 + PROVIDER_CORE_REPEAT_CLAIM_STALE_MS,
      ownerToken: () => "losing-owner",
    }))).rejects.toThrow("PROVIDER_CORE repeat generation is already claimed");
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

    await expect(acquirePROVIDER_CORERepeatClaim(directory, identity, dependencies({
      now: () => 2 + PROVIDER_CORE_REPEAT_CLAIM_STALE_MS,
      ownerToken: () => "losing-owner",
    }))).rejects.toThrow("PROVIDER_CORE repeat claim is invalid");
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

    const owner = await acquirePROVIDER_CORERepeatClaim(directory, identity, dependencies({
      now: () => 2 + PROVIDER_CORE_REPEAT_CLAIM_STALE_MS,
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

    const owner = await acquirePROVIDER_CORERepeatClaim(directory, identity, dependencies({
      now: () => 2 + PROVIDER_CORE_REPEAT_CLAIM_STALE_MS,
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
    const first = acquirePROVIDER_CORERepeatClaim(directory, identity, dependencies({
      now: () => 2 + PROVIDER_CORE_REPEAT_CLAIM_STALE_MS,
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
    const second = acquirePROVIDER_CORERepeatClaim(directory, identity, dependencies({
      now: () => 2 + PROVIDER_CORE_REPEAT_CLAIM_STALE_MS,
      ownerToken: () => "second-owner",
      beforeStaleRecovery: async () => {
        secondReachedRecovery();
        await secondMayRecover;
      },
    }));

    await secondReached;
    allowFirst();
    try {
      await expect(first).rejects.toThrow("PROVIDER_CORE repeat generation is already claimed");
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
    const initialNow = 2 + PROVIDER_CORE_REPEAT_CLAIM_STALE_MS;
    let now = initialNow;
    const firstMayRecover = new Promise<void>((resolvePromise) => { allowFirstRecovery = resolvePromise; });
    const firstReached = new Promise<void>((resolvePromise) => { firstReachedRecovery = resolvePromise; });
    const first = acquirePROVIDER_CORERepeatClaim(directory, identity, dependencies({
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
      now += PROVIDER_CORE_REPEAT_CLAIM_STALE_MS + 1;
      const checkedPids: number[] = [];
      await expect(acquirePROVIDER_CORERepeatClaim(directory, identity, dependencies({
        isProcessActive: (pid: number) => {
          checkedPids.push(pid);
          return pid === 1234;
        },
        now: () => now,
        ownerToken: () => "losing-owner",
      }))).rejects.toThrow("PROVIDER_CORE repeat generation is already claimed");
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
    const first = acquirePROVIDER_CORERepeatClaim(directory, identity, dependencies({
      now: () => 2 + PROVIDER_CORE_REPEAT_CLAIM_STALE_MS,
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
      await expect(acquirePROVIDER_CORERepeatClaim(directory, identity, dependencies({
        now: () => 2 + PROVIDER_CORE_REPEAT_CLAIM_STALE_MS,
        ownerToken: () => "second-owner",
      }))).rejects.toThrow("PROVIDER_CORE repeat generation is already claimed");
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
    const acquisition = acquirePROVIDER_CORERepeatClaim(directory, identity, dependencies({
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

    await expect(acquisition).rejects.toThrow("PROVIDER_CORE repeat claim aborted");
    await expect(access(path)).rejects.toMatchObject({ code: "ENOENT" });
  });
});

const schemaIdentity = Object.freeze({
  candidate: "a".repeat(40),
  command_set_sha256: "b".repeat(64),
  generation_id: "provider-core-generation-12345678-1234-4234-8234-123456789abc",
  lockfile_sha256: "c".repeat(64),
  safe_snapshot_id: `provider-core_safe_snapshot_${"d".repeat(64)}`,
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

function transitionOwnerRecord(
  current: Readonly<Record<string, unknown>>,
  next: Readonly<Record<string, unknown>>,
  overrides: Record<string, unknown> = {},
) {
  return {
    candidate: current.candidate,
    createdAtMs: 1,
    expectedSha256: sha256(Buffer.from(`${canonicalJson(current)}\n`)),
    generationId: current.generation_id,
    nextSha256: sha256(Buffer.from(`${canonicalJson(next)}\n`)),
    ownerToken: "crashed-owner",
    pid: 44,
    ...overrides,
  };
}

function transitionOwnerTemporaryName(
  record: Readonly<Record<string, unknown>>,
) {
  return `..generation-transition.lock.${String(record.pid)}.${
    sha256(String(record.ownerToken))
  }.tmp`;
}

function versionOfLength(length: number) {
  return `1.2.3-${"a".repeat(length - 6)}`;
}

function canonicalRecord({
  nodeVersion = "v25.9.0",
  policyPnpmVersion = "11.7.0",
  pnpmVersion = "11.7.0",
} = {}) {
  const toolchainPolicy = {
    actionSetupSha: "1".repeat(40),
    candidate: schemaIdentity.candidate,
    kind: "provider-core-repository-toolchain-policy",
    packageJsonBlob: "2".repeat(40),
    pnpmLockBlob: "3".repeat(40),
    policyManifestBlob: "4".repeat(40),
    policySourceSha256: "5".repeat(64),
    pnpmVersion: policyPnpmVersion,
    schemaVersion: 2,
    workflowSetupCount: 6,
    workflowTreeSha256: "6".repeat(64),
  };
  const identity = {
    ...schemaIdentity,
    toolchain_policy_sha256: sha256(canonicalJson(toolchainPolicy)),
  };
  const startedAt = "2026-07-30T01:00:00.000Z";
  const completedAt = "2026-07-30T01:00:01.000Z";
  const commands = Array.from({ length: 7 }, (_value, index) => ({
    args: [],
    commandSha256: (index + 1).toString(16).repeat(64),
    completedAt,
    executable: "node",
    exitCode: 0,
    externalConnections: 0,
    loopbackConnections: 0,
    nestedSessions: 0,
    outputSha256: (index + 8).toString(16).repeat(64),
    startedAt,
  }));
  return {
    ...identity,
    architecture: "arm64",
    commands,
    completedAt,
    dirty: false,
    evidence: commands.map((command, index) => ({
      path: `runs/canonical/command-${index + 1}.log`,
      sha256: command.outputSha256,
    })),
    nodeVersion,
    platform: "darwin",
    pnpmVersion,
    pnpmVersionSource: "repository-policy",
    runId: "canonical-schema",
    startedAt,
    status: "PASS",
    toolchainPolicy,
    versionEvidence: {
      path: "runs/canonical/version.log",
      sha256: "f".repeat(64),
    },
    versionProbe: {
      actionSetupSha: toolchainPolicy.actionSetupSha,
      args: [],
      commandSha256: "a".repeat(64),
      completedAt,
      executable: "node",
      exitCode: 0,
      externalConnections: 0,
      kind: "repository-policy",
      loopbackConnections: 0,
      nestedSessions: 0,
      outputSha256: "f".repeat(64),
      policySourceSha256: toolchainPolicy.policySourceSha256,
      startedAt,
      workflowSetupCount: toolchainPolicy.workflowSetupCount,
    },
  };
}

function repeatSummary(firstRunId: string) {
  const attempts = Array.from({ length: 20 }, (_value, index) => ({
    attempt: index + 1,
    candidate: schemaIdentity.candidate,
    commandOutputHashes: Array.from(
      { length: 7 },
      () => (index + 1).toString(16).padStart(2, "0").repeat(32),
    ),
    evidenceSha256: (index + 21).toString(16).padStart(2, "0").repeat(32),
    runId: index === 0
      ? firstRunId
      : `repeat-${(index + 1).toString().padStart(2, "0")}`,
    status: "PASS",
  }));
  return {
    ...schemaIdentity,
    attempts,
    attemptSetSha256: sha256(JSON.stringify(attempts)),
    completedAt: "2026-07-30T01:10:00.000Z",
    startedAt: "2026-07-30T01:00:00.000Z",
    status: "PASS",
  };
}

function trustedRecord(repository: string, workflowRef?: string) {
  return {
    candidate: schemaIdentity.candidate,
    created_at: "2026-07-30T01:00:00.000Z",
    invocation_id:
      `https://github.com/${repository}/actions/runs/424242/attempts/1`,
    job: "provider-core-contract",
    lane: "contract",
    platform: "darwin-x64",
    producer_result: "success",
    repository,
    run_attempt: "1",
    run_id: "424242",
    runtime_target: null,
    schema_version: 2,
    source_digest: schemaIdentity.candidate,
    status: "PASS",
    subject_path: "test-results/provider-core/subject.json",
    subject_sha256: "f".repeat(64),
    trust_scope: "github-actions-attested-v1",
    workflow_ref: workflowRef ??
      `${repository}/.github/workflows/desktop-build.yml@refs/heads/main`,
    workflow_sha: schemaIdentity.candidate,
  };
}

describe("PROVIDER_CORE schema-2 evidence lifecycle", () => {
  it("accepts only the exact shared identity and generation keys", () => {
    expect(PROVIDER_CORE_EVIDENCE_SCHEMA_VERSION).toBe(2);
    expect(PROVIDER_CORE_LOCAL_TRUST_SCOPE).toBe("local-controlled-checkout-v1");
    expect(parsePROVIDER_COREGenerationRecord(generation())).toEqual(generation());

    expect(() => parsePROVIDER_COREGenerationRecord({
      ...generation(),
      schema_version: 1,
    })).toThrow("PROVIDER_CORE evidence generation is invalid");
    expect(() => {
      const { lockfile_sha256: _missing, ...missing } = generation();
      return parsePROVIDER_COREGenerationRecord(missing);
    }).toThrow("PROVIDER_CORE evidence generation is invalid");
    expect(() => parsePROVIDER_COREGenerationRecord({
      ...generation(),
      trusted_run_id: "424242",
    })).toThrow("PROVIDER_CORE evidence generation is invalid");
  });

  it("freezes the exact state machine and rejects skipped or terminal transitions", () => {
    expect(PROVIDER_CORE_GENERATION_TRANSITIONS).toEqual({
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
    expect(assertPROVIDER_COREGenerationTransition(generation(), running)).toEqual(running);
    expect(() => assertPROVIDER_COREGenerationTransition(
      generation(),
      generation("repeat-running", {
        updated_at: "2026-07-30T01:00:01.000Z",
      }),
    )).toThrow("PROVIDER_CORE evidence generation transition is invalid");
    expect(() => assertPROVIDER_COREGenerationTransition(
      generation("failed"),
      generation("audited", {
        updated_at: "2026-07-30T01:00:01.000Z",
      }),
    )).toThrow("PROVIDER_CORE evidence generation transition is invalid");
  });

  it("does not accept a local generation as a trusted wrapper", () => {
    expect(() => parsePROVIDER_CORETrustedRecord(generation("repeat-passed")))
      .toThrow("PROVIDER_CORE trusted evidence record is invalid");
  });

  it("bounds policy and run versions at 64 bytes", () => {
    expect(parsePROVIDER_CORECanonicalRecord(canonicalRecord({
      nodeVersion: versionOfLength(64),
      policyPnpmVersion: versionOfLength(64),
      pnpmVersion: versionOfLength(64),
    }))).toBeDefined();
    expect(() => parsePROVIDER_CORECanonicalRecord(canonicalRecord({
      policyPnpmVersion: versionOfLength(65),
    }))).toThrow("PROVIDER_CORE toolchain policy evidence is invalid");
    expect(() => parsePROVIDER_CORECanonicalRecord(canonicalRecord({
      nodeVersion: versionOfLength(65),
    }))).toThrow("PROVIDER_CORE canonical evidence record is invalid");
  });

  it("bounds repeat-summary run ids at 96 bytes", () => {
    expect(parsePROVIDER_CORERepeatSummaryRecord(
      repeatSummary(`r-${"a".repeat(94)}`),
    )).toBeDefined();
    expect(() => parsePROVIDER_CORERepeatSummaryRecord(
      repeatSummary(`r-${"a".repeat(95)}`),
    )).toThrow("PROVIDER_CORE repeat attempt summary is invalid");
  });

  it("bounds trusted repositories at 256 bytes and workflow refs at 512 bytes", () => {
    const maximumRepository = `${"a".repeat(127)}/${"b".repeat(128)}`;
    expect(parsePROVIDER_CORETrustedRecord(
      trustedRecord(maximumRepository),
    )).toBeDefined();
    expect(() => parsePROVIDER_CORETrustedRecord(
      trustedRecord(`${"a".repeat(128)}/${"b".repeat(128)}`),
    )).toThrow("PROVIDER_CORE trusted evidence record is invalid");

    const repository = `${"a".repeat(109)}/${"b".repeat(110)}`;
    const workflowPrefix =
      `${repository}/.github/workflows/desktop-build.yml@`;
    const maximumWorkflowRef =
      `${workflowPrefix}${"r".repeat(512 - workflowPrefix.length)}`;
    expect(maximumWorkflowRef).toHaveLength(512);
    expect(parsePROVIDER_CORETrustedRecord(trustedRecord(
      repository,
      maximumWorkflowRef,
    ))).toBeDefined();
    const oversizedWorkflowRef =
      `${workflowPrefix}${"r".repeat(513 - workflowPrefix.length)}`;
    expect(oversizedWorkflowRef).toHaveLength(513);
    expect(() => parsePROVIDER_CORETrustedRecord(trustedRecord(
      repository,
      oversizedWorkflowRef,
    ))).toThrow("PROVIDER_CORE trusted evidence record is invalid");
  });

  it("writes canonical JSON atomically and exact-compares transitions", async () => {
    const directory = await root();
    const evidenceRoot = join(directory, "local");
    await mkdir(evidenceRoot);
    const store = await createPROVIDER_COREEvidenceStore(evidenceRoot);
    const claimed = parsePROVIDER_COREGenerationRecord(generation());

    await expect(writePROVIDER_COREEvidenceAtomic(
      store,
      "generation.json",
      claimed,
    )).resolves.toMatch(/^[a-f0-9]{64}$/u);
    await expect(readPROVIDER_COREEvidenceRecord(
      store,
      "generation.json",
      parsePROVIDER_COREGenerationRecord,
    )).resolves.toEqual(claimed);

    const next = generation("canonical-running", {
      updated_at: "2026-07-30T01:00:01.000Z",
    });
    await expect(transitionPROVIDER_COREGeneration(store, claimed, next))
      .resolves.toEqual(next);
    await expect(transitionPROVIDER_COREGeneration(
      store,
      claimed,
      generation("failed", {
        updated_at: "2026-07-30T01:00:02.000Z",
      }),
    )).rejects.toThrow("PROVIDER_CORE evidence generation does not match");

    expect(await readFile(join(evidenceRoot, "generation.json"), "utf8"))
      .toBe(`${JSON.stringify(next, Object.keys(next).sort())}\n`);
  });

  it("holds one owner-safe lock across generation compare and transition", async () => {
    const directory = await root();
    const evidenceRoot = join(directory, "local");
    await mkdir(evidenceRoot);
    const initialStore = await createPROVIDER_COREEvidenceStore(evidenceRoot);
    const repeatPassed = parsePROVIDER_COREGenerationRecord(generation("repeat-passed"));
    await writePROVIDER_COREEvidenceAtomic(
      initialStore,
      "generation.json",
      repeatPassed,
    );

    let observedRead!: () => void;
    const readObserved = new Promise<void>((resolve) => {
      observedRead = resolve;
    });
    let allowFirstTransition!: () => void;
    const firstMayTransition = new Promise<void>((resolve) => {
      allowFirstTransition = resolve;
    });
    const firstBaseStore = await createPROVIDER_COREEvidenceStore(evidenceRoot);
    const firstStore = {
      ...firstBaseStore,
      readRegularBounded: async (path: string, maximumBytes?: number) => {
        const bytes = await firstBaseStore.readRegularBounded(
          path,
          maximumBytes,
        );
        observedRead();
        await firstMayTransition;
        return bytes;
      },
    };
    const secondStore = await createPROVIDER_COREEvidenceStore(evidenceRoot);
    const audited = generation("audited", {
      updated_at: "2026-07-30T01:00:01.000Z",
    });
    const failed = generation("failed", {
      updated_at: "2026-07-30T01:00:02.000Z",
    });

    const first = transitionPROVIDER_COREGeneration(
      firstStore,
      repeatPassed,
      audited,
    );
    await readObserved;
    const secondResult = await transitionPROVIDER_COREGeneration(
      secondStore,
      repeatPassed,
      failed,
    ).then(
      () => ({ status: "fulfilled" as const }),
      (error: unknown) => ({ error, status: "rejected" as const }),
    );
    const activeLock = JSON.parse(await readFile(
      join(evidenceRoot, ".generation-transition.lock"),
      "utf8",
    ));
    expect(activeLock).toMatchObject({
      candidate: schemaIdentity.candidate,
      generationId: schemaIdentity.generation_id,
      pid: process.pid,
    });
    expect(activeLock.ownerToken).toMatch(/^[a-f0-9-]{36}$/u);
    expect(activeLock.expectedSha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(activeLock.nextSha256).toMatch(/^[a-f0-9]{64}$/u);
    allowFirstTransition();

    await expect(first).resolves.toEqual(audited);
    expect(secondResult.status).toBe("rejected");
    expect(String(
      secondResult.status === "rejected" ? secondResult.error : "",
    )).toContain("generation transition is locked");
    await expect(readPROVIDER_COREEvidenceRecord(
      secondStore,
      "generation.json",
      parsePROVIDER_COREGenerationRecord,
    )).resolves.toEqual(audited);
    await expect(access(join(
      evidenceRoot,
      ".generation-transition.lock",
    ))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each(["before", "after"] as const)(
    "recovers a crashed stale generation transition %s its state write",
    async (crashPoint) => {
      const directory = await root();
      const evidenceRoot = join(directory, "local");
      await mkdir(evidenceRoot);
      const canonicalRunning = parsePROVIDER_COREGenerationRecord(generation(
        "canonical-running",
      ));
      const canonicalPassed = parsePROVIDER_COREGenerationRecord(generation(
        "canonical-passed",
        { updated_at: "2026-07-30T01:00:01.000Z" },
      ));
      const repeatRunning = parsePROVIDER_COREGenerationRecord(generation(
        "repeat-running",
        { updated_at: "2026-07-30T01:00:02.000Z" },
      ));
      const initial = crashPoint === "before"
        ? canonicalRunning
        : canonicalPassed;
      const initialStore = await createPROVIDER_COREEvidenceStore(evidenceRoot);
      await writePROVIDER_COREEvidenceAtomic(initialStore, "generation.json", initial);
      await writeFile(
        join(evidenceRoot, ".generation-transition.lock"),
        JSON.stringify({
          candidate: schemaIdentity.candidate,
          createdAtMs: 1,
          expectedSha256: sha256(
            Buffer.from(`${canonicalJson(canonicalRunning)}\n`),
          ),
          generationId: schemaIdentity.generation_id,
          nextSha256: sha256(
            Buffer.from(`${canonicalJson(canonicalPassed)}\n`),
          ),
          ownerToken: "crashed-owner",
          pid: 44,
        }),
      );
      const store = await createPROVIDER_COREEvidenceStore(evidenceRoot, {
        isProcessActive: () => false,
        now: () => 2 + PROVIDER_CORE_GENERATION_TRANSITION_LOCK_STALE_MS,
        ownerToken: () => "replacement-owner",
        pid: 1234,
      });
      const expected = crashPoint === "before"
        ? canonicalRunning
        : canonicalPassed;
      const next = crashPoint === "before"
        ? canonicalPassed
        : repeatRunning;

      await expect(transitionPROVIDER_COREGeneration(store, expected, next))
        .resolves.toEqual(next);
      await expect(access(join(
        evidenceRoot,
        ".generation-transition.lock",
      ))).rejects.toMatchObject({ code: "ENOENT" });
    },
  );

  it("recovers when a transition owner crashes before atomic lock publication", async () => {
    const directory = await root();
    const evidenceRoot = join(directory, "local");
    await mkdir(evidenceRoot);
    const current = parsePROVIDER_COREGenerationRecord(generation("canonical-running"));
    const next = parsePROVIDER_COREGenerationRecord(generation("canonical-passed", {
      updated_at: "2026-07-30T01:00:01.000Z",
    }));
    const initialStore = await createPROVIDER_COREEvidenceStore(evidenceRoot);
    await writePROVIDER_COREEvidenceAtomic(initialStore, "generation.json", current);
    const lockPath = join(evidenceRoot, ".generation-transition.lock");
    let publicationAttempts = 0;
    const crashingStore = await createPROVIDER_COREEvidenceStore(evidenceRoot, {
      link: async (source: string, target: string) => {
        publicationAttempts += 1;
        expect(target).toBe(lockPath);
        throw new Error(`owner crashed before publishing ${source}`);
      },
      open: async (path: string, flags: string, mode: number) => {
        if (path === lockPath) {
          const handle = await openFile(path, flags, mode);
          await handle.close();
          throw new Error("owner crashed after exclusive open");
        }
        return openFile(path, flags, mode);
      },
    });

    await expect(transitionPROVIDER_COREGeneration(crashingStore, current, next))
      .rejects.toThrow(/owner crashed/iu);
    expect(publicationAttempts).toBe(1);
    await expect(access(lockPath)).rejects.toMatchObject({ code: "ENOENT" });

    const contender = await createPROVIDER_COREEvidenceStore(evidenceRoot);
    await expect(transitionPROVIDER_COREGeneration(contender, current, next))
      .resolves.toEqual(next);
  });

  it("recovers a complete stale owner temporary left by actual process death", async () => {
    const directory = await root();
    const evidenceRoot = join(directory, "local");
    const crashPath = join(directory, "crash-before-publication.mjs");
    await mkdir(evidenceRoot);
    const current = parsePROVIDER_COREGenerationRecord(generation("canonical-running"));
    const next = parsePROVIDER_COREGenerationRecord(generation("canonical-passed", {
      updated_at: "2026-07-30T01:00:01.000Z",
    }));
    const initialStore = await createPROVIDER_COREEvidenceStore(evidenceRoot);
    await writePROVIDER_COREEvidenceAtomic(initialStore, "generation.json", current);
    await writeFile(crashPath, `
      const storeModule = await import(${JSON.stringify(
        pathToFileURL(join(process.cwd(), "scripts", "quality", "provider-core", "evidence-store.mjs")).href,
      )});
      const schemaModule = await import(${JSON.stringify(
        pathToFileURL(join(process.cwd(), "scripts", "quality", "provider-core", "evidence-schema.mjs")).href,
      )});
      const current = schemaModule.parsePROVIDER_COREGenerationRecord(${JSON.stringify(current)});
      const next = schemaModule.parsePROVIDER_COREGenerationRecord(${JSON.stringify(next)});
      const store = await storeModule.createPROVIDER_COREEvidenceStore(${JSON.stringify(evidenceRoot)}, {
        link: async () => process.exit(86),
        now: () => 1,
        ownerToken: () => "subprocess-owner",
        pid: process.pid,
      });
      await storeModule.transitionPROVIDER_COREGeneration(store, current, next);
      process.exit(87);
    `, "utf8");
    const crash = async () => {
      await expect(execFileAsync(process.execPath, [crashPath]))
        .rejects.toMatchObject({ code: 86 });
      const names = await readdir(evidenceRoot);
      expect(names.filter((name) =>
        name.startsWith("..generation-transition.lock.")
      )).toHaveLength(1);
    };

    await crash();
    const auditStore = await createPROVIDER_COREEvidenceStore(evidenceRoot, {
      now: () => 2 + PROVIDER_CORE_GENERATION_TRANSITION_LOCK_STALE_MS,
    });
    await expect(auditStore.listRegularFilesBounded()).resolves.toEqual([
      expect.objectContaining({ relativePath: "generation.json" }),
    ]);
    expect((await readdir(evidenceRoot)).filter((name) =>
      name.startsWith("..generation-transition.lock.")
    )).toEqual([]);

    await crash();
    const transitionStore = await createPROVIDER_COREEvidenceStore(evidenceRoot, {
      now: () => 2 + PROVIDER_CORE_GENERATION_TRANSITION_LOCK_STALE_MS,
    });
    await expect(transitionPROVIDER_COREGeneration(transitionStore, current, next))
      .resolves.toEqual(next);
    expect((await readdir(evidenceRoot)).filter((name) =>
      name.startsWith("..generation-transition.lock.")
    )).toEqual([]);
  }, 30_000);

  it.each([
    "live",
    "malformed",
    "young",
    "foreign",
    "unrelated",
  ] as const)("leaves a %s transition owner temporary untouched and blocks", async (kind) => {
    const directory = await root();
    const evidenceRoot = join(directory, "local");
    await mkdir(evidenceRoot);
    const current = parsePROVIDER_COREGenerationRecord(generation("canonical-running"));
    const next = parsePROVIDER_COREGenerationRecord(generation("canonical-passed", {
      updated_at: "2026-07-30T01:00:01.000Z",
    }));
    const initialStore = await createPROVIDER_COREEvidenceStore(evidenceRoot);
    await writePROVIDER_COREEvidenceAtomic(initialStore, "generation.json", current);
    const record = transitionOwnerRecord(current, next, {
      ...(kind === "young" ? { createdAtMs: 2 } : {}),
      ...(kind === "foreign" ? { candidate: "f".repeat(40) } : {}),
    });
    const name = kind === "unrelated"
      ? "..generation-transition.lock.unrelated.tmp"
      : transitionOwnerTemporaryName(record);
    const source = kind === "malformed"
      ? "{\"candidate\":"
      : canonicalJson(record);
    const temporary = join(evidenceRoot, name);
    await writeFile(temporary, source, "utf8");
    const store = await createPROVIDER_COREEvidenceStore(evidenceRoot, {
      isProcessActive: () => kind === "live",
      now: () => 2 + PROVIDER_CORE_GENERATION_TRANSITION_LOCK_STALE_MS,
      ownerToken: () => "replacement-owner",
      pid: 1234,
    });

    await expect(transitionPROVIDER_COREGeneration(store, current, next))
      .rejects.toThrow(/generation transition/iu);
    await expect(readFile(temporary, "utf8")).resolves.toBe(source);
    await expect(readPROVIDER_COREEvidenceRecord(
      store,
      "generation.json",
      parsePROVIDER_COREGenerationRecord,
    )).resolves.toEqual(current);
  });

  it("leaves a non-regular transition owner temporary untouched and blocks", async () => {
    const directory = await root();
    const evidenceRoot = join(directory, "local");
    await mkdir(evidenceRoot);
    const current = parsePROVIDER_COREGenerationRecord(generation("canonical-running"));
    const next = parsePROVIDER_COREGenerationRecord(generation("canonical-passed", {
      updated_at: "2026-07-30T01:00:01.000Z",
    }));
    const initialStore = await createPROVIDER_COREEvidenceStore(evidenceRoot);
    await writePROVIDER_COREEvidenceAtomic(initialStore, "generation.json", current);
    const record = transitionOwnerRecord(current, next);
    const temporary = join(
      evidenceRoot,
      transitionOwnerTemporaryName(record),
    );
    await mkdir(temporary);
    const store = await createPROVIDER_COREEvidenceStore(evidenceRoot, {
      isProcessActive: () => false,
      now: () => 2 + PROVIDER_CORE_GENERATION_TRANSITION_LOCK_STALE_MS,
    });

    await expect(transitionPROVIDER_COREGeneration(store, current, next))
      .rejects.toThrow(/generation transition/iu);
    expect((await lstat(temporary)).isDirectory()).toBe(true);
  });

  it("preserves a replaced transition owner temporary during recovery", async () => {
    const directory = await root();
    const evidenceRoot = join(directory, "local");
    const displaced = join(directory, "displaced-owner.tmp");
    await mkdir(evidenceRoot);
    const current = parsePROVIDER_COREGenerationRecord(generation("canonical-running"));
    const next = parsePROVIDER_COREGenerationRecord(generation("canonical-passed", {
      updated_at: "2026-07-30T01:00:01.000Z",
    }));
    const initialStore = await createPROVIDER_COREEvidenceStore(evidenceRoot);
    await writePROVIDER_COREEvidenceAtomic(initialStore, "generation.json", current);
    const record = transitionOwnerRecord(current, next);
    const source = canonicalJson(record);
    const temporary = join(
      evidenceRoot,
      transitionOwnerTemporaryName(record),
    );
    await writeFile(temporary, source, "utf8");
    let replacementPublished = false;
    const store = await createPROVIDER_COREEvidenceStore(evidenceRoot, {
      beforeOrphanedTransitionRecovery: async () => {
        await rename(temporary, displaced);
        await writeFile(temporary, source, "utf8");
        replacementPublished = true;
      },
      isProcessActive: () => false,
      now: () => 2 + PROVIDER_CORE_GENERATION_TRANSITION_LOCK_STALE_MS,
    });

    await expect(transitionPROVIDER_COREGeneration(store, current, next))
      .rejects.toThrow(/generation transition/iu);
    expect(replacementPublished).toBe(true);
    await expect(readFile(temporary, "utf8")).resolves.toBe(source);
  });

  it("preserves an orphan when its evidence parent identity changes", async () => {
    const directory = await root();
    const evidenceRoot = join(directory, "local");
    await mkdir(evidenceRoot);
    const current = parsePROVIDER_COREGenerationRecord(generation("canonical-running"));
    const next = parsePROVIDER_COREGenerationRecord(generation("canonical-passed", {
      updated_at: "2026-07-30T01:00:01.000Z",
    }));
    const initialStore = await createPROVIDER_COREEvidenceStore(evidenceRoot);
    await writePROVIDER_COREEvidenceAtomic(initialStore, "generation.json", current);
    const record = transitionOwnerRecord(current, next);
    const source = canonicalJson(record);
    const temporary = join(
      evidenceRoot,
      transitionOwnerTemporaryName(record),
    );
    await writeFile(temporary, source, "utf8");
    let identityChanged = false;
    const store = await createPROVIDER_COREEvidenceStore(evidenceRoot, {
      beforeOrphanedTransitionRecovery: async () => {
        identityChanged = true;
      },
      identifyPath: async (
        path: string,
        identify: (path: string) => Promise<Record<string, unknown>>,
      ) => {
        const identified = await identify(path);
        if (identityChanged && path === evidenceRoot) {
          return {
            ...identified,
            ino: Number(identified.ino) + 1,
          };
        }
        return identified;
      },
      isProcessActive: () => false,
      now: () => 2 + PROVIDER_CORE_GENERATION_TRANSITION_LOCK_STALE_MS,
    });

    await expect(transitionPROVIDER_COREGeneration(store, current, next))
      .rejects.toThrow(/generation transition|path identity/iu);
    await expect(readFile(temporary, "utf8")).resolves.toBe(source);
  });

  it("bounds transition owner temporary recovery before mutation", async () => {
    const directory = await root();
    const evidenceRoot = join(directory, "local");
    await mkdir(evidenceRoot);
    const current = parsePROVIDER_COREGenerationRecord(generation("canonical-running"));
    const next = parsePROVIDER_COREGenerationRecord(generation("canonical-passed", {
      updated_at: "2026-07-30T01:00:01.000Z",
    }));
    const initialStore = await createPROVIDER_COREEvidenceStore(evidenceRoot);
    await writePROVIDER_COREEvidenceAtomic(initialStore, "generation.json", current);
    const record = transitionOwnerRecord(current, next);
    const temporary = join(
      evidenceRoot,
      transitionOwnerTemporaryName(record),
    );
    const source = canonicalJson(record);
    await writeFile(temporary, source, "utf8");
    await Promise.all(Array.from({ length: 511 }, (_value, index) =>
      writeFile(join(evidenceRoot, `bounded-${String(index)}`), "x", "utf8")
    ));
    const store = await createPROVIDER_COREEvidenceStore(evidenceRoot, {
      isProcessActive: () => false,
      now: () => 2 + PROVIDER_CORE_GENERATION_TRANSITION_LOCK_STALE_MS,
    });

    await expect(transitionPROVIDER_COREGeneration(store, current, next))
      .rejects.toThrow("PROVIDER_CORE evidence set exceeds bounds");
    await expect(readFile(temporary, "utf8")).resolves.toBe(source);
  });

  it("preserves a replacement transition owner during stale recovery", async () => {
    const directory = await root();
    const evidenceRoot = join(directory, "local");
    await mkdir(evidenceRoot);
    const current = parsePROVIDER_COREGenerationRecord(generation("canonical-running"));
    const next = parsePROVIDER_COREGenerationRecord(generation("canonical-passed", {
      updated_at: "2026-07-30T01:00:01.000Z",
    }));
    const initialStore = await createPROVIDER_COREEvidenceStore(evidenceRoot);
    await writePROVIDER_COREEvidenceAtomic(initialStore, "generation.json", current);
    const lockPath = join(evidenceRoot, ".generation-transition.lock");
    const lock = (ownerToken: string, pid: number) => JSON.stringify({
      candidate: schemaIdentity.candidate,
      createdAtMs: 1,
      expectedSha256: sha256(Buffer.from(`${canonicalJson(current)}\n`)),
      generationId: schemaIdentity.generation_id,
      nextSha256: sha256(Buffer.from(`${canonicalJson(next)}\n`)),
      ownerToken,
      pid,
    });
    await writeFile(lockPath, lock("stale-owner", 44));
    const replacement = lock("replacement-owner", 45);
    const store = await createPROVIDER_COREEvidenceStore(evidenceRoot, {
      beforeStaleTransitionRecovery: async () => {
        await unlinkFile(lockPath);
        await writeFile(lockPath, replacement);
      },
      isProcessActive: () => false,
      now: () => 2 + PROVIDER_CORE_GENERATION_TRANSITION_LOCK_STALE_MS,
    });

    await expect(transitionPROVIDER_COREGeneration(store, current, next))
      .rejects.toThrow("PROVIDER_CORE evidence generation transition is locked");
    await expect(readFile(lockPath, "utf8")).resolves.toBe(replacement);
    await expect(readPROVIDER_COREEvidenceRecord(
      store,
      "generation.json",
      parsePROVIDER_COREGenerationRecord,
    )).resolves.toEqual(current);
  });

  it("does not recover a stale-aged generation transition from a live owner", async () => {
    const directory = await root();
    const evidenceRoot = join(directory, "local");
    await mkdir(evidenceRoot);
    const current = parsePROVIDER_COREGenerationRecord(generation("canonical-running"));
    const next = parsePROVIDER_COREGenerationRecord(generation("canonical-passed", {
      updated_at: "2026-07-30T01:00:01.000Z",
    }));
    const store = await createPROVIDER_COREEvidenceStore(evidenceRoot, {
      isProcessActive: () => true,
      now: () => 2 + PROVIDER_CORE_GENERATION_TRANSITION_LOCK_STALE_MS,
    });
    await writePROVIDER_COREEvidenceAtomic(store, "generation.json", current);
    const lock = JSON.stringify({
      candidate: schemaIdentity.candidate,
      createdAtMs: 1,
      expectedSha256: sha256(
        Buffer.from(`${canonicalJson(current)}\n`),
      ),
      generationId: schemaIdentity.generation_id,
      nextSha256: sha256(Buffer.from(`${canonicalJson(next)}\n`)),
      ownerToken: "live-owner",
      pid: 44,
    });
    const lockPath = join(evidenceRoot, ".generation-transition.lock");
    await writeFile(lockPath, lock);

    await expect(transitionPROVIDER_COREGeneration(store, current, next))
      .rejects.toThrow("PROVIDER_CORE evidence generation transition is locked");
    await expect(readFile(lockPath, "utf8")).resolves.toBe(lock);
  });

  it("does not recover a stale transition lock for unrelated generation state", async () => {
    const directory = await root();
    const evidenceRoot = join(directory, "local");
    await mkdir(evidenceRoot);
    const current = parsePROVIDER_COREGenerationRecord(generation("canonical-passed"));
    const next = parsePROVIDER_COREGenerationRecord(generation("repeat-running", {
      updated_at: "2026-07-30T01:00:01.000Z",
    }));
    const store = await createPROVIDER_COREEvidenceStore(evidenceRoot, {
      isProcessActive: () => false,
      now: () => 2 + PROVIDER_CORE_GENERATION_TRANSITION_LOCK_STALE_MS,
    });
    await writePROVIDER_COREEvidenceAtomic(store, "generation.json", current);
    const lockPath = join(evidenceRoot, ".generation-transition.lock");
    const lock = JSON.stringify({
      candidate: schemaIdentity.candidate,
      createdAtMs: 1,
      expectedSha256: "1".repeat(64),
      generationId: schemaIdentity.generation_id,
      nextSha256: "2".repeat(64),
      ownerToken: "unrelated-owner",
      pid: 44,
    });
    await writeFile(lockPath, lock);

    await expect(transitionPROVIDER_COREGeneration(store, current, next))
      .rejects.toThrow("PROVIDER_CORE evidence generation transition is locked");
    await expect(readFile(lockPath, "utf8")).resolves.toBe(lock);
  });

  it("rejects a changed parent identity immediately before rename", async () => {
    const directory = await root();
    const evidenceRoot = join(directory, "local");
    await mkdir(evidenceRoot);
    let parentChecks = 0;
    const store = await createPROVIDER_COREEvidenceStore(evidenceRoot, {
      identifyPath: async (path: string, identify: (path: string) => Promise<unknown>) => {
        const identified = await identify(path) as Record<string, unknown>;
        if (path === evidenceRoot && ++parentChecks === 2) {
          return { ...identified, ino: Number(identified.ino) + 1 };
        }
        return identified;
      },
    });

    await expect(writePROVIDER_COREEvidenceAtomic(
      store,
      "generation.json",
      parsePROVIDER_COREGenerationRecord(generation()),
    )).rejects.toThrow("PROVIDER_CORE evidence path identity changed");
    await expect(access(join(evidenceRoot, "generation.json")))
      .rejects.toMatchObject({ code: "ENOENT" });
    expect((await readdir(evidenceRoot)).filter((name) => name.includes(".tmp")))
      .toEqual([]);
  });
});

describe("PROVIDER_CORE bounded evidence traversal", () => {
  it("counts empty directories against the entry bound before descent", async () => {
    const directory = await root();
    const evidenceRoot = join(directory, "local");
    await mkdir(evidenceRoot);
    await Promise.all(Array.from(
      { length: 513 },
      (_value, index) => mkdir(
        join(evidenceRoot, `entry-${index.toString().padStart(3, "0")}`),
      ),
    ));
    await symlink(
      evidenceRoot,
      join(evidenceRoot, "entry-512", "nested-link"),
      "dir",
    );
    const store = await createPROVIDER_COREEvidenceStore(evidenceRoot);

    await expect(store.listRegularFilesBounded())
      .rejects.toThrow("PROVIDER_CORE evidence set exceeds bounds");
  });

  it("rejects an empty evidence tree deeper than 64 directories", async () => {
    const directory = await root();
    const evidenceRoot = join(directory, "local");
    await mkdir(evidenceRoot);
    let current = evidenceRoot;
    for (let depth = 1; depth <= 65; depth += 1) {
      current = join(current, `d${depth}`);
      await mkdir(current);
    }
    const store = await createPROVIDER_COREEvidenceStore(evidenceRoot);

    await expect(store.listRegularFilesBounded())
      .rejects.toThrow("PROVIDER_CORE evidence set exceeds bounds");
  });
});
