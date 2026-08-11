import { createHash, randomUUID } from "node:crypto";
import { link, lstat, readFile, readdir, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";

export const PROVIDER_CORE_REPEAT_CLAIM_STALE_MS = 86_400_000;

const candidatePattern = /^[a-f0-9]{40}$/u;
const generationPattern = /^provider-core-generation-[a-f0-9-]{36}$/u;
const claimName = "repeat-claim.json";
const recoveryName = "repeat-claim-recovery.lock";
const handoffPattern = /^[a-f0-9]{64}$/u;
const absentHandoffDigest = createHash("sha256")
  .update("provider-core-repeat-claim-recovery-lock:absent:v1", "utf8")
  .digest("hex");

function invalidClaim() {
  throw new TypeError("PROVIDER_CORE repeat claim is invalid");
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

function sameState(left, right) {
  return sameIdentity(left.metadata, right.metadata) && left.bytes.equals(right.bytes);
}

function sameOptionalState(left, right) {
  if (left === undefined || right === undefined) return left === right;
  return sameState(left, right);
}

function isNotFound(error) {
  return error && typeof error === "object" && error.code === "ENOENT";
}

function defaultIsProcessActive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(error && typeof error === "object" && error.code === "ESRCH");
  }
}

function guardedFilesystemOperation(assertPath, operation) {
  return async (...args) => {
    await assertPath();
    return operation(...args);
  };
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

function stateDigest(state) {
  return createHash("sha256").update(state.bytes).digest("hex");
}

function handoffPrefix(path) {
  return `${basename(path)}.handoff-`;
}

function handoffDigest(state) {
  return state === undefined ? absentHandoffDigest : stateDigest(state);
}

function handoffPath(path, digest) {
  return join(dirname(path), `${handoffPrefix(path)}${digest}`);
}

async function unlinkTransient(path, api) {
  try {
    await api.unlinkTemporary(path);
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
}

async function publishExactState(path, bytes, api) {
  const pendingPath = join(dirname(path), `.${basename(path)}.pending-${randomUUID()}`);
  try {
    await api.writeFile(pendingPath, bytes, { flag: "wx", mode: 0o600 });
    await api.link(pendingPath, path);
    const published = await readCurrentClaim(path, api);
    if (!published.bytes.equals(bytes)) invalidClaim();
    return published;
  } finally {
    await unlinkTransient(pendingPath, api);
  }
}

async function readOptionalClaim(path, api) {
  try {
    await api.lstat(path);
  } catch (error) {
    if (isNotFound(error)) return undefined;
    invalidClaim();
  }
  return readCurrentClaim(path, api);
}

async function readHandoffs(path, api) {
  let names;
  try {
    names = await api.readdir(dirname(path));
  } catch {
    invalidClaim();
  }
  const prefix = handoffPrefix(path);
  const handoffs = new Map();
  for (const name of names) {
    if (!name.startsWith(prefix)) continue;
    const digest = name.slice(prefix.length);
    if (!handoffPattern.test(digest) || handoffs.has(digest)) invalidClaim();
    const markerPath = join(dirname(path), name);
    handoffs.set(digest, Object.freeze({
      path: markerPath,
      state: await readCurrentClaim(markerPath, api),
    }));
  }
  return handoffs;
}

function sameHandoffsWithOwnedAddition(before, after, digest, markerPath, markerState) {
  if (before.has(digest) || after.size !== before.size + 1) return false;
  for (const [priorDigest, prior] of before) {
    const rechecked = after.get(priorDigest);
    if (
      rechecked === undefined ||
      rechecked.path !== prior.path ||
      !sameState(prior.state, rechecked.state)
    ) return false;
  }
  const owned = after.get(digest);
  return owned !== undefined && owned.path === markerPath && sameState(owned.state, markerState);
}

function assertStaleInactive(state, identity, api) {
  const age = api.now() - state.claim.createdAtMs;
  if (
    !claimMatchesIdentity(state.claim, identity) ||
    age <= PROVIDER_CORE_REPEAT_CLAIM_STALE_MS ||
    api.isProcessActive(state.claim.pid)
  ) {
    throw new Error("PROVIDER_CORE repeat generation is already claimed");
  }
}

function terminalHandoff(current, handoffs) {
  let terminal = current;
  const visited = new Set();
  for (;;) {
    const digest = stateDigest(terminal);
    if (visited.has(digest)) invalidClaim();
    visited.add(digest);
    const next = handoffs.get(digest);
    if (next === undefined) return terminal;
    terminal = next.state;
  }
}

function loneTerminalHandoff(handoffs) {
  const predecessorDigests = new Set(handoffs.keys());
  const terminals = [...handoffs.values()].filter(({ state }) => !predecessorDigests.has(stateDigest(state)));
  if (terminals.length !== 1) invalidClaim();
  return terminals[0].state;
}

async function releaseRecoveryLock(path, identity, ownerToken, api) {
  const first = await readCurrentClaim(path, api);
  if (first.claim.ownerToken !== ownerToken || !claimMatchesIdentity(first.claim, identity)) {
    throw new Error("PROVIDER_CORE repeat claim owner mismatch");
  }
  const second = await readCurrentClaim(path, api);
  if (
    !sameIdentity(first.metadata, second.metadata) ||
    !first.bytes.equals(second.bytes) ||
    second.claim.ownerToken !== ownerToken ||
    !claimMatchesIdentity(second.claim, identity)
  ) {
    throw new Error("PROVIDER_CORE repeat claim owner mismatch");
  }
  await api.unlinkRecoveryState(path);
}

async function acquireRecoveryLock(path, identity, ownerToken, api) {
  const lock = recoveryLockBytes(identity, ownerToken, api);
  const current = await readOptionalClaim(path, api);
  const handoffs = await readHandoffs(path, api);
  let predecessor;
  if (current === undefined && handoffs.size === 0) {
    predecessor = undefined;
  } else {
    predecessor = current === undefined
      ? loneTerminalHandoff(handoffs)
      : terminalHandoff(current, handoffs);
    assertStaleInactive(predecessor, identity, api);
  }
  const predecessorRecheck = await readOptionalClaim(path, api);
  if (!sameOptionalState(current, predecessorRecheck)) {
    throw new Error("PROVIDER_CORE repeat generation is already claimed");
  }
  const markerDigest = handoffDigest(predecessor);
  const markerPath = handoffPath(path, markerDigest);
  let markerState;
  try {
    markerState = await publishExactState(markerPath, lock, api);
  } catch (error) {
    if (error && typeof error === "object" && error.code === "EEXIST") {
      throw new Error("PROVIDER_CORE repeat generation is already claimed");
    }
    throw error;
  }
  try {
    const recheckedCurrent = await readOptionalClaim(path, api);
    const recheckedHandoffs = await readHandoffs(path, api);
    if (
      !sameOptionalState(current, recheckedCurrent) ||
      !sameHandoffsWithOwnedAddition(handoffs, recheckedHandoffs, markerDigest, markerPath, markerState)
    ) {
      throw new Error("PROVIDER_CORE repeat generation is already claimed");
    }
    if (current !== undefined) {
      await api.unlinkRecoveryState(path);
    }
    try {
      await publishExactState(path, lock, api);
    } catch (error) {
      if (error && typeof error === "object" && error.code === "EEXIST") {
        throw new Error("PROVIDER_CORE repeat generation is already claimed");
      }
      throw error;
    }
  } finally {
    try {
      await releaseRecoveryLock(markerPath, identity, ownerToken, api);
    } catch {
      // A stale handoff can be recovered through its exact owner state.
    }
  }
}

export async function releasePROVIDER_CORERepeatClaim(localRoot, ownerToken, dependencies = {}) {
  if (typeof localRoot !== "string" || !isAbsolute(localRoot) || typeof ownerToken !== "string") {
    invalidClaim();
  }
  const assertPath = dependencies.assertPath ?? (async () => {});
  if (typeof assertPath !== "function") invalidClaim();
  const api = {
    lstat: guardedFilesystemOperation(
      assertPath,
      dependencies.lstat ?? lstat,
    ),
    readFile: guardedFilesystemOperation(
      assertPath,
      dependencies.readFile ?? readFile,
    ),
    unlink: guardedFilesystemOperation(
      assertPath,
      dependencies.unlink ?? unlink,
    ),
  };
  const path = join(localRoot, claimName);
  const first = await readCurrentClaim(path, api);
  if (first.claim.ownerToken !== ownerToken) {
    throw new Error("PROVIDER_CORE repeat claim owner mismatch");
  }
  const expected = dependencies.identity;
  if (
    expected !== undefined &&
    (first.claim.candidate !== expected.candidate || first.claim.generationId !== expected.generationId)
  ) {
    throw new Error("PROVIDER_CORE repeat claim owner mismatch");
  }
  await dependencies.beforeRelease?.(path);
  const second = await readCurrentClaim(path, api);
  if (
    !sameIdentity(first.metadata, second.metadata) ||
    !first.bytes.equals(second.bytes) ||
    second.claim.ownerToken !== ownerToken
  ) {
    throw new Error("PROVIDER_CORE repeat claim owner mismatch");
  }
  await api.unlink(path);
}

export async function acquirePROVIDER_CORERepeatClaim(localRoot, identity, dependencies = {}) {
  if (typeof localRoot !== "string" || !isAbsolute(localRoot)) invalidClaim();
  assertIdentity(identity);
  const assertPath = dependencies.assertPath ?? (async () => {});
  if (typeof assertPath !== "function") invalidClaim();
  const api = {
    assertPath,
    isProcessActive: dependencies.isProcessActive ?? defaultIsProcessActive,
    link: guardedFilesystemOperation(
      assertPath,
      dependencies.link ?? link,
    ),
    lstat: guardedFilesystemOperation(
      assertPath,
      dependencies.lstat ?? lstat,
    ),
    now: dependencies.now ?? Date.now,
    ownerToken: dependencies.ownerToken ?? randomUUID,
    pid: dependencies.pid ?? process.pid,
    readFile: guardedFilesystemOperation(
      assertPath,
      dependencies.readFile ?? readFile,
    ),
    readdir: guardedFilesystemOperation(
      assertPath,
      dependencies.readdir ?? readdir,
    ),
    unlink: guardedFilesystemOperation(
      assertPath,
      dependencies.unlink ?? unlink,
    ),
    unlinkRecoveryState: guardedFilesystemOperation(
      assertPath,
      dependencies.unlinkRecoveryState ?? unlink,
    ),
    unlinkTemporary: guardedFilesystemOperation(
      assertPath,
      dependencies.unlinkTemporary ?? unlink,
    ),
    writeFile: guardedFilesystemOperation(
      assertPath,
      dependencies.writeFile ?? writeFile,
    ),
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
      releasePromise = releasePROVIDER_CORERepeatClaim(localRoot, ownerToken, { ...api, identity });
    }
    await releasePromise;
  };
  const signal = dependencies.signal;
  if (signal?.aborted) throw new Error("PROVIDER_CORE repeat claim aborted");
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
        if (age <= PROVIDER_CORE_REPEAT_CLAIM_STALE_MS || api.isProcessActive(current.claim.pid)) {
          throw new Error("PROVIDER_CORE repeat generation is already claimed");
        }
        await dependencies.beforeStaleRecovery?.(path);
        const rechecked = await readCurrentClaim(path, api);
        if (!sameIdentity(current.metadata, rechecked.metadata) || !current.bytes.equals(rechecked.bytes)) {
          throw new Error("PROVIDER_CORE repeat generation is already claimed");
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
      throw new Error("PROVIDER_CORE repeat claim aborted");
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
