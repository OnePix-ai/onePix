import { randomUUID } from "node:crypto";
import { lstat, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

export const M5A_REPEAT_CLAIM_STALE_MS = 86_400_000;

const candidatePattern = /^[a-f0-9]{40}$/u;
const generationPattern = /^m5a-generation-[a-f0-9-]{36}$/u;
const claimName = "repeat-claim.json";
const recoveryName = "repeat-claim-recovery.lock";

function invalidClaim() {
  throw new TypeError("M5A repeat claim is invalid");
}

function assertIdentity(identity) {
  if (
    identity === null ||
    typeof identity !== "object" ||
    !candidatePattern.test(identity.candidate ?? "") ||
    !generationPattern.test(identity.generationId ?? "")
  ) invalidClaim();
}

function exactClaim(value) {
  if (
    value === null ||
    typeof value !== "object" ||
    JSON.stringify(Object.keys(value).sort()) !== JSON.stringify([
      "candidate",
      "createdAtMs",
      "generationId",
      "ownerToken",
      "pid",
    ]) ||
    !candidatePattern.test(value.candidate) ||
    !generationPattern.test(value.generationId) ||
    typeof value.ownerToken !== "string" ||
    value.ownerToken.length < 1 ||
    value.ownerToken.length > 256 ||
    !Number.isSafeInteger(value.pid) ||
    value.pid < 1 ||
    !Number.isSafeInteger(value.createdAtMs) ||
    value.createdAtMs < 0
  ) invalidClaim();
  return Object.freeze(value);
}

async function readCurrentClaim(path, dependencies) {
  let bytes;
  let metadata;
  try {
    [bytes, metadata] = await Promise.all([dependencies.readFile(path), dependencies.lstat(path)]);
  } catch {
    invalidClaim();
  }
  if (!metadata.isFile() || metadata.isSymbolicLink() || bytes.length > 4_096) invalidClaim();
  try {
    return Object.freeze({
      bytes: Buffer.from(bytes),
      claim: exactClaim(JSON.parse(Buffer.from(bytes).toString("utf8"))),
      metadata,
    });
  } catch {
    invalidClaim();
  }
}

function sameIdentity(left, right) {
  return left.dev === right.dev && left.ino === right.ino;
}

function defaultIsProcessActive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(error && typeof error === "object" && error.code === "ESRCH");
  }
}

function claimMatchesIdentity(claim, identity) {
  return claim.candidate === identity.candidate && claim.generationId === identity.generationId;
}

function recoveryLockBytes(identity, ownerToken, api) {
  return Buffer.from(JSON.stringify({
    candidate: identity.candidate,
    createdAtMs: api.now(),
    generationId: identity.generationId,
    ownerToken,
    pid: api.pid,
  }), "utf8");
}

async function releaseRecoveryLock(path, identity, ownerToken, api) {
  const first = await readCurrentClaim(path, api);
  if (first.claim.ownerToken !== ownerToken || !claimMatchesIdentity(first.claim, identity)) {
    throw new Error("M5A repeat claim owner mismatch");
  }
  const second = await readCurrentClaim(path, api);
  if (
    !sameIdentity(first.metadata, second.metadata) ||
    !first.bytes.equals(second.bytes) ||
    second.claim.ownerToken !== ownerToken ||
    !claimMatchesIdentity(second.claim, identity)
  ) {
    throw new Error("M5A repeat claim owner mismatch");
  }
  await api.unlink(path);
}

async function acquireRecoveryLock(path, identity, ownerToken, api) {
  const lock = recoveryLockBytes(identity, ownerToken, api);
  try {
    await api.writeFile(path, lock, { flag: "wx", mode: 0o600 });
    return;
  } catch (error) {
    if (!(error && typeof error === "object" && error.code === "EEXIST")) throw error;
  }
  const current = await readCurrentClaim(path, api);
  const age = api.now() - current.claim.createdAtMs;
  if (
    !claimMatchesIdentity(current.claim, identity) ||
    age <= M5A_REPEAT_CLAIM_STALE_MS ||
    api.isProcessActive(current.claim.pid)
  ) {
    throw new Error("M5A repeat generation is already claimed");
  }
  const rechecked = await readCurrentClaim(path, api);
  if (!sameIdentity(current.metadata, rechecked.metadata) || !current.bytes.equals(rechecked.bytes)) {
    throw new Error("M5A repeat generation is already claimed");
  }
  const retiredPath = `${path}.${randomUUID()}.retired`;
  try {
    await api.rename(path, retiredPath);
  } catch (error) {
    if (error && typeof error === "object" && error.code === "ENOENT") {
      throw new Error("M5A repeat generation is already claimed");
    }
    throw error;
  }
  try {
    await api.writeFile(path, lock, { flag: "wx", mode: 0o600 });
  } finally {
    try {
      await api.unlink(retiredPath);
    } catch {
      // A retired stale lock cannot block another contender.
    }
  }
}

export async function releaseM5ARepeatClaim(localRoot, ownerToken, dependencies = {}) {
  if (typeof localRoot !== "string" || !isAbsolute(localRoot) || typeof ownerToken !== "string") {
    invalidClaim();
  }
  const api = {
    lstat: dependencies.lstat ?? lstat,
    readFile: dependencies.readFile ?? readFile,
    unlink: dependencies.unlink ?? unlink,
  };
  const path = join(localRoot, claimName);
  const first = await readCurrentClaim(path, api);
  if (first.claim.ownerToken !== ownerToken) {
    throw new Error("M5A repeat claim owner mismatch");
  }
  const expected = dependencies.identity;
  if (
    expected !== undefined &&
    (first.claim.candidate !== expected.candidate || first.claim.generationId !== expected.generationId)
  ) {
    throw new Error("M5A repeat claim owner mismatch");
  }
  await dependencies.beforeRelease?.(path);
  const second = await readCurrentClaim(path, api);
  if (
    !sameIdentity(first.metadata, second.metadata) ||
    !first.bytes.equals(second.bytes) ||
    second.claim.ownerToken !== ownerToken
  ) {
    throw new Error("M5A repeat claim owner mismatch");
  }
  await api.unlink(path);
}

export async function acquireM5ARepeatClaim(localRoot, identity, dependencies = {}) {
  if (typeof localRoot !== "string" || !isAbsolute(localRoot)) invalidClaim();
  assertIdentity(identity);
  const api = {
    isProcessActive: dependencies.isProcessActive ?? defaultIsProcessActive,
    lstat: dependencies.lstat ?? lstat,
    now: dependencies.now ?? Date.now,
    ownerToken: dependencies.ownerToken ?? randomUUID,
    pid: dependencies.pid ?? process.pid,
    readFile: dependencies.readFile ?? readFile,
    rename: dependencies.rename ?? rename,
    unlink: dependencies.unlink ?? unlink,
    writeFile: dependencies.writeFile ?? writeFile,
  };
  const ownerToken = api.ownerToken();
  if (typeof ownerToken !== "string" || ownerToken.length < 1 || ownerToken.length > 256) invalidClaim();
  const path = join(localRoot, claimName);
  const recoveryPath = join(localRoot, recoveryName);
  let claimWritten = false;
  let releasePromise;
  let abortNotified = false;
  const notifyAbortCleanup = (error) => {
    if (abortNotified) return;
    abortNotified = true;
    dependencies.onAbortCleanup?.(error);
  };
  const release = async () => {
    if (releasePromise === undefined) {
      releasePromise = releaseM5ARepeatClaim(localRoot, ownerToken, { ...api, identity });
    }
    await releasePromise;
  };
  const signal = dependencies.signal;
  if (signal?.aborted) throw new Error("M5A repeat claim aborted");
  const abort = () => {
    if (!claimWritten) return;
    void release().then(
      () => notifyAbortCleanup(),
      (error) => notifyAbortCleanup(error),
    );
  };
  signal?.addEventListener("abort", abort, { once: true });
  const claim = Buffer.from(JSON.stringify({
    candidate: identity.candidate,
    createdAtMs: api.now(),
    generationId: identity.generationId,
    ownerToken,
    pid: api.pid,
  }), "utf8");
  try {
    try {
      await api.writeFile(path, claim, { flag: "wx", mode: 0o600 });
      claimWritten = true;
    } catch (error) {
      if (!(error && typeof error === "object" && error.code === "EEXIST")) throw error;
      await acquireRecoveryLock(recoveryPath, identity, ownerToken, api);
      try {
        const current = await readCurrentClaim(path, api);
        const age = api.now() - current.claim.createdAtMs;
        if (age <= M5A_REPEAT_CLAIM_STALE_MS || api.isProcessActive(current.claim.pid)) {
          throw new Error("M5A repeat generation is already claimed");
        }
        await dependencies.beforeStaleRecovery?.(path);
        const rechecked = await readCurrentClaim(path, api);
        if (!sameIdentity(current.metadata, rechecked.metadata) || !current.bytes.equals(rechecked.bytes)) {
          throw new Error("M5A repeat generation is already claimed");
        }
        await api.unlink(path);
        await api.writeFile(path, claim, { flag: "wx", mode: 0o600 });
        claimWritten = true;
      } finally {
        await releaseRecoveryLock(recoveryPath, identity, ownerToken, api);
      }
    }
    if (signal?.aborted) {
      signal.removeEventListener("abort", abort);
      await release();
      notifyAbortCleanup();
      throw new Error("M5A repeat claim aborted");
    }
  } catch (error) {
    signal?.removeEventListener("abort", abort);
    throw error;
  }
  return Object.freeze({
    ownerToken,
    release: async () => {
      signal?.removeEventListener("abort", abort);
      await release();
    },
  });
}
