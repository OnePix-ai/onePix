# M5A Local Evidence Gate Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the blocked Task 16 gate with a modular pure-JavaScript local evidence system that closes all eight final review findings and four deferred Minors, produces honest schema-2 `LOCAL_PASS` evidence, and unlocks the existing Task 17 full-verification plan.

**Architecture:** A Node-built-in-only bootstrap captures one immutable execution context and installs process/network controls before any third-party module loads. Focused Git, toolchain, package-policy, evidence-store, and repeat-claim modules consume that context without ambient rereads. Local evidence is explicitly scoped to a controlled checkout; clean full-SHA GitHub Actions jobs bind and attest trusted evidence separately.

**Tech Stack:** Node.js 24, pnpm 11.7.0 workspaces, JavaScript ESM, TypeScript 7 strict tests, Vitest 4.1.10, YAML 2.9.0 loaded only after guard installation, Electron 43.1.0, Playwright 1.61, existing package and GitHub attestation tooling.

**Approved specification:** `docs/superpowers/specs/2026-07-30-m5a-local-evidence-gate-redesign.md`

**Parent plan:** `docs/superpowers/plans/2026-07-28-m5a-provider-core-openai-text.md`, replacing blocked Task 16 only. Its Task 17 remains authoritative after this plan passes.

## Global Constraints

- Product identity remains `onePix` / `一素`; npm packages remain `@onepix/*`.
- Node remains `>=24 <26`; pnpm remains `>=11 <12`; TypeScript remains `7.0.2`.
- `pnpm-workspace.yaml` `allowBuilds` remains exactly `electron`, `electron-winstaller`, and `esbuild`.
- All replacement gate implementation is pure JavaScript/TypeScript; no legacy-source runtime, shell command string, OS sandbox, or repository-external verifier is added.
- Public commands remain exactly `test:m5a`, `test:m5a:coverage`, `test:m5a:canonical`, `test:m5a:repeat`, and `m5a:audit`.
- Canonical order remains exactly:
  1. `pnpm test:m5a`
  2. `pnpm test:m5a:coverage`
  3. `pnpm vitest run tests/integration/standard-provider.test.ts`
  4. `pnpm vitest run apps/desktop/test/renderer-app.test.tsx`
  5. `pnpm vitest run --config vitest.renderer-layout.config.ts`
  6. `pnpm --filter @onepix/desktop build`
  7. `pnpm playwright test tests/e2e/provider-settings.electron.spec.ts`
- Repeat evidence contains exactly 20 fresh sequential attempts; no attempt or run ID is reused.
- `@onepix/provider-adapters` coverage remains at least 85% lines and 80% branches.
- The guard permits expected `127.0.0.1` fixture/E2E traffic only and records zero external attempts.
- No third-party package loads before process/network controls are installed in a guarded process.
- Local evidence uses `schema_version: 2` and `trust_scope: "local-controlled-checkout-v1"`; old evidence is rejected without conversion.
- A local record can produce `LOCAL_PASS` only. It cannot produce `TRUSTED_EVIDENCE_PASS`.
- Trusted Actions use full 40-character commit SHAs and artifact identity includes candidate, workflow, `run_id`, `run_attempt`, job, and platform.
- Production package verification rejects fixture capability, credentials, raw provider material, legacy-source runtime, and unexpected test assets.
- Provider Settings remains one flat Settings page with one inline-expanded row and adjacent Test/Save actions; no modal or secondary window is added.
- Follow strict TDD. Each task ends with focused tests, `pnpm typecheck`, `git diff --check`, a task report, independent review, and one intentional commit.
- Do not start parent-plan Task 17 until all three tasks below pass review and the new Task 16 completion gate is clean.

## File Structure

New focused modules:

```text
scripts/m5a/
  bootstrap.mjs
    built-in-only startup ordering and guarded dynamic runtime loading
  execution-context.mjs
    one-time runtime snapshots, plain-data validation, and deep freezing
  network-policy.mjs
    socket, DNS, request, listen, audit-record, and nested-handoff policy
  process-policy.mjs
    child API snapshots, executable/entrypoint grammars, and CLI resolution
  git-snapshot.mjs
    absolute Git execution, sanitized Git environment, and candidate snapshot
  toolchain-policy.mjs
    bounded candidate tree/blob reader and semantic workflow policy
  installed-tooling.mjs
    repository-scoped package resolution without pnpm path derivation
  sensitive-source-policy.mjs
    bounded finite-string analysis for candidate-owned provider sources
  repeat-claim.mjs
    exclusive owner-token repeat lease and stale recovery
  evidence-schema.mjs
    exact schema-2 record parsers and lifecycle transitions
  evidence-store.mjs
    bounded tree reads and same-directory atomic writes with identity rechecks
scripts/write-m5a-trusted-record.mjs
  thin CI record writer using the schema-2 trusted-wrapper contract
```

Stable thin entrypoints:

```text
scripts/m5a-network-guard.mjs
scripts/m5a-toolchain-policy.mjs
scripts/run-m5a-tests.mjs
scripts/run-m5a-coverage.mjs
scripts/run-m5a-canonical.mjs
scripts/run-m5a-repeat.mjs
scripts/m5a-audit.mjs
```

Focused tests:

```text
tests/contract/m5a-bootstrap.test.ts
tests/contract/m5a-toolchain-policy.test.ts
tests/contract/m5a-evidence-store.test.ts
tests/contract/m5a-gate-runner.test.ts
tests/contract/m5a-audit.test.ts
tests/contract/m5a-package.contract.test.ts
tests/contract/package-config.test.ts
packages/testing/test/provider-fixture.test.ts
tests/contract/provider-http.contract.test.ts
```

`m5a-gate-runner.test.ts` retains command-order and end-to-end runner contracts.
Bootstrap, policy, and evidence edge cases move to their named focused files so
the original 2,617-line file no longer owns unrelated responsibilities.

---

### Task 1: Built-in-Only Bootstrap, Immutable Execution Context, And Git Snapshot

**Files:**
- Create: `scripts/m5a/bootstrap.mjs`
- Create: `scripts/m5a/execution-context.mjs`
- Create: `scripts/m5a/network-policy.mjs`
- Create: `scripts/m5a/process-policy.mjs`
- Create: `scripts/m5a/git-snapshot.mjs`
- Create: `tests/contract/m5a-bootstrap.test.ts`
- Modify: `scripts/m5a-network-guard.mjs`
- Modify: `tests/contract/m5a-gate-runner.test.ts`

**Interfaces:**
- Produces: `captureM5ABootstrapSnapshot(runtime, dependencies)`.
- Produces: `createM5AExecutionContext(input, dependencies)`.
- Produces: `bootstrapM5AGuard(options, dependencies)`.
- Produces: `captureM5AGitSnapshot(context, dependencies)`.
- Produces: `createM5AGuardedChildProcessApi(context, nativeApi)`.
- Produces: `installM5ANetworkGuard(audit, options)` and the existing public guard helpers through the stable facade.
- Consumes later: every Task 2/3 module receives the resulting immutable context rather than reading ambient process state.

- [ ] **Step 1: Add RED tests for bootstrap order and immutable runtime snapshots**

Create `tests/contract/m5a-bootstrap.test.ts` with direct tests for built-in-only
imports, one-time runtime reads, plain-data snapshots, and guard-before-runtime
ordering:

```ts
import { readFile } from "node:fs/promises";

import { describe, expect, it, vi } from "vitest";

// @ts-expect-error Executable Node scripts intentionally have no declarations.
import {
  bootstrapM5AGuard,
  captureM5ABootstrapSnapshot,
} from "../../scripts/m5a/bootstrap.mjs";

describe("M5A bootstrap", () => {
  it("reads the Node executable once and freezes the forwarded value", () => {
    let reads = 0;
    const runtime = {
      argv: ["node", "gate"],
      execArgv: [],
      get execPath() {
        reads += 1;
        return reads === 1 ? process.execPath : "/usr/bin/true";
      },
      env: Object.freeze({ PATH: process.env.PATH ?? "" }),
      pid: 123,
      platform: process.platform,
    };

    const snapshot = captureM5ABootstrapSnapshot(runtime);

    expect(reads).toBe(1);
    expect(snapshot.nodeExecutable).not.toBe("/usr/bin/true");
    expect(Object.isFrozen(snapshot)).toBe(true);
  });

  it("installs the guard before loading guarded runtime code", async () => {
    const order: string[] = [];
    await bootstrapM5AGuard(
      { mode: "test" },
      {
        capture: () => Object.freeze({ nodeExecutable: process.execPath }),
        createContext: async (snapshot: object) => Object.freeze(snapshot),
        install: () => order.push("guard"),
        loadRuntime: async () => {
          order.push("runtime");
          return { run: async () => 0 };
        },
      },
    );
    expect(order).toEqual(["guard", "runtime"]);
  });

  it("keeps bootstrap modules free of bare package imports", async () => {
    for (const path of [
      "scripts/m5a/bootstrap.mjs",
      "scripts/m5a/execution-context.mjs",
      "scripts/m5a/network-policy.mjs",
      "scripts/m5a/process-policy.mjs",
      "scripts/m5a/git-snapshot.mjs",
    ]) {
      const source = await readFile(path, "utf8");
      expect(source).not.toMatch(
        /(?:from\s+|import\s*\()\s*["'](?!node:|\.{1,2}\/)/u,
      );
    }
  });
});
```

Add tests that reject accessor-bearing option/environment objects and verify
that argument arrays, child options, `execArgv`, and `execPath` are each
observed exactly once.

- [ ] **Step 2: Add RED tests for frozen child dispatch and exact Electron grammar**

Move the child-snapshot cases from `m5a-gate-runner.test.ts` into the bootstrap
test and add the final-review repro:

```ts
it("passes the authorized fork executable snapshot to native fork", async () => {
  const nativeFork = vi.fn(() => Object.freeze({ pid: 456 }));
  let reads = 0;
  const options = {
    get execPath() {
      reads += 1;
      return reads === 1 ? process.execPath : "/usr/bin/true";
    },
    execArgv: [],
  };
  const context = Object.freeze({
    allowedExecutables: Object.freeze([process.execPath]),
    allowedNodeEntrypoints: Object.freeze(["/allowed/worker.mjs"]),
    nodeExecutable: process.execPath,
    repositoryRoot: "/allowed",
  });
  const api = createM5AGuardedChildProcessApi(
    context,
    { fork: nativeFork },
  );

  api.fork("/allowed/worker.mjs", [], options);

  expect(reads).toBe(1);
  expect(nativeFork).toHaveBeenCalledWith(
    "/allowed/worker.mjs",
    [],
    expect.objectContaining({ execPath: process.execPath }),
  );
});
```

Add table cases that accept Playwright Electron inspection arguments only for
the exact fixture launcher, desktop working directory, and E2E phase token.
Reject the same flags for a second allowed Node entrypoint, extra arguments,
wrong cwd, non-E2E phase, shell mode, and external bind arguments.

- [ ] **Step 3: Add RED tests for absolute Git and sanitized environment**

Test `captureM5AGitSnapshot()` with a fake runner that records its executable,
arguments, and environment:

```ts
it("uses one absolute Git executable and strips inherited Git overrides", async () => {
  const calls: Array<Record<string, unknown>> = [];
  const context = Object.freeze({
    gitExecutable: "/trusted/bin/git",
    gitEnvironment: Object.freeze({
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      LANG: "C",
      LC_ALL: "C",
    }),
    repositoryRoot: "/repo",
  });

  await captureM5AGitSnapshot(context, {
    runGit: async (call: Record<string, unknown>) => {
      calls.push(call);
      const args = call.args as readonly string[];
      if (args.includes("rev-parse")) return Buffer.from("a".repeat(40) + "\n");
      if (args.includes("status")) return Buffer.from("");
      return Buffer.from("100644 blob 0\tpackage.json\n");
    },
  });

  expect(calls.every((call) => call.executable === "/trusted/bin/git")).toBe(true);
  expect(JSON.stringify(calls)).not.toMatch(
    /GIT_(?:WORK_TREE|INDEX_FILE|DIR|OBJECT_DIRECTORY)/u,
  );
});
```

Also assert full porcelain status includes `--untracked-files=all`, every Git
call uses the frozen repository root, and a candidate change between snapshot
checks fails with `M5A candidate changed during guarded execution`. Explicit
fixtures set `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_DIR`,
`GIT_OBJECT_DIRECTORY`, and `GIT_ALTERNATE_OBJECT_DIRECTORIES`; none may reach
the frozen Git runner.

- [ ] **Step 4: Run the new tests and confirm RED**

Run:

```bash
pnpm vitest run tests/contract/m5a-bootstrap.test.ts tests/contract/m5a-gate-runner.test.ts
```

Expected: FAIL because the five `scripts/m5a/` modules and their exports do not
exist, and the inherited `fork()` executable repro dispatches the wrong value.

- [ ] **Step 5: Implement the built-in-only snapshot and execution context**

In `execution-context.mjs`, capture descriptors rather than reading arbitrary
accessors and return only recursively frozen plain data:

```js
import { realpathSync } from "node:fs";

const environmentName = /^[A-Za-z_][A-Za-z0-9_]*$/u;

export function captureM5ABootstrapSnapshot(runtime = process, dependencies = {}) {
  const resolveRealpath = dependencies.realpathSync ?? realpathSync;
  const nodeExecutableValue = runtime.execPath;
  const argvValue = Array.from(runtime.argv);
  const execArgvValue = Array.from(runtime.execArgv);
  const environmentValue = snapshotEnvironment(runtime.env);
  return deepFreeze({
    argv: argvValue,
    execArgv: execArgvValue,
    environment: environmentValue,
    nodeExecutable: resolveRealpath(nodeExecutableValue),
    pid: runtime.pid,
    platform: runtime.platform,
  });
}

export async function createM5AExecutionContext(input, dependencies = {}) {
  const resolveRealpath = dependencies.realpathSync ?? realpathSync;
  const resolveGit = dependencies.resolveGitExecutable ?? defaultResolveGitExecutable;
  const repositoryRoot = resolveRealpath(input.repositoryRoot);
  const gitExecutable = await resolveGit();
  return deepFreeze({
    ...input.snapshot,
    gitEnvironment: createM5AGitEnvironment(input.snapshot.environment),
    gitExecutable,
    repositoryRoot,
  });
}
```

`snapshotEnvironment()` accepts enumerable data descriptors with string values
only, rejects symbol keys/accessors, strips all inherited `GIT_*` entries, and
does not invoke `toJSON`, iterators, or getters. `deepFreeze()` handles only the
plain-data shapes created by this module.

- [ ] **Step 6: Implement bootstrap order and stable guard facade**

`bootstrap.mjs` installs controls before its injected dynamic runtime loader:

```js
import { captureM5ABootstrapSnapshot, createM5AExecutionContext } from "./execution-context.mjs";
import { installM5ANetworkGuard } from "./network-policy.mjs";

export async function bootstrapM5AGuard(options, dependencies = {}) {
  const capture = dependencies.capture ?? captureM5ABootstrapSnapshot;
  const createContext = dependencies.createContext ?? createM5AExecutionContext;
  const install = dependencies.install ?? installM5ANetworkGuard;
  const snapshot = capture(dependencies.runtime ?? process);
  const context = await createContext({
    repositoryRoot: options.repositoryRoot,
    snapshot,
  }, dependencies);
  const audit = install(context, options.audit, dependencies);
  if (dependencies.loadRuntime === undefined) {
    return Object.freeze({ audit, context });
  }
  const runtime = await dependencies.loadRuntime();
  return runtime.run(context, audit, options);
}
```

Keep `m5a-network-guard.mjs` as the preload/facade path expected by
`NODE_OPTIONS`. It may statically import only `node:*` and the built-in-only
local modules. Re-export existing public names so runner callers do not change
in this task.

- [ ] **Step 7: Implement the frozen process policy**

Move process authorization into `process-policy.mjs`. Snapshot arguments and
options once, explicitly set the captured Node path on every fork, and pass the
same frozen values to authorization and native dispatch:

```js
export function prepareForkDispatch(context, modulePath, args, options) {
  const moduleSnapshot = snapshotAbsolutePath(modulePath);
  const argsSnapshot = snapshotStringArray(args);
  const optionsSnapshot = snapshotChildOptions(options);
  const dispatch = Object.freeze({
    args: argsSnapshot,
    modulePath: moduleSnapshot,
    options: Object.freeze({
      ...optionsSnapshot,
      execArgv: snapshotForkExecArgv(context, optionsSnapshot),
      execPath: context.nodeExecutable,
    }),
  });
  authorizeForkDispatch(context, dispatch);
  return dispatch;
}
```

- [ ] **Step 8: Implement the network and Electron E2E policy**

Move socket/DNS/listen/audit logic into `network-policy.mjs`. Preserve exact
`127.0.0.1` fixture authorization, authenticated nested audit handoff, strict
`NODE_OPTIONS`, and zero-external assertions. Scope Electron inspection to the
exact E2E phase/launcher tuple instead of every allowed Node entrypoint.

- [ ] **Step 9: Implement the frozen Git snapshot**

`git-snapshot.mjs` receives the context and one injected byte runner:

```js
export async function captureM5AGitSnapshot(context, dependencies = {}) {
  const runGit = dependencies.runGit ?? runGitBytes;
  const invoke = (args) => runGit({
    args: ["-C", context.repositoryRoot, ...args],
    env: context.gitEnvironment,
    executable: context.gitExecutable,
  });
  const candidate = exactCandidate(await invoke(["rev-parse", "HEAD"]));
  const status = await invoke([
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
  ]);
  const indexBytes = await invoke(["ls-files", "-s", "-z"]);
  return Object.freeze({
    candidate,
    dirty: status.length !== 0,
    indexBytes: Buffer.from(indexBytes),
    safeSnapshotId: safeSnapshotIdentity(indexBytes).safeSnapshotId,
    safeSnapshotSha256: safeSnapshotIdentity(indexBytes).safeSnapshotSha256,
  });
}
```

Use one absolute Git realpath selected during context creation. The Git
environment removes all inherited `GIT_*` keys, then adds deterministic locale,
color, and platform null-device configuration. Never search `PATH` after
context creation.

- [ ] **Step 10: Run focused GREEN verification**

Run:

```bash
pnpm vitest run tests/contract/m5a-bootstrap.test.ts tests/contract/m5a-gate-runner.test.ts
pnpm typecheck
git diff --check
```

Expected: all named tests pass, the changing `execPath` repro dispatches only
the captured Node executable, fake Git environment variables do not reach the
runner, and typecheck/diff checks exit 0.

- [ ] **Step 11: Commit Task 1**

```bash
git add scripts/m5a scripts/m5a-network-guard.mjs \
  tests/contract/m5a-bootstrap.test.ts tests/contract/m5a-gate-runner.test.ts
git commit -m "refactor: establish M5A guarded execution context"
```

---

### Task 2: Semantic Toolchain Policy, Sensitive Source Rules, Waiters, And Repeat Claim

**Files:**
- Create: `scripts/m5a/toolchain-policy.mjs`
- Create: `scripts/m5a/installed-tooling.mjs`
- Create: `scripts/m5a/sensitive-source-policy.mjs`
- Create: `scripts/m5a/repeat-claim.mjs`
- Create: `tests/contract/m5a-toolchain-policy.test.ts`
- Create: `tests/contract/m5a-evidence-store.test.ts`
- Modify: `scripts/m5a-toolchain-policy.mjs`
- Modify: `scripts/m5a-network-guard.mjs`
- Modify: `scripts/verify-package.mjs`
- Modify: `apps/desktop/electron.vite.config.ts`
- Modify: `tests/contract/m5a-gate-runner.test.ts`
- Modify: `tests/contract/m5a-package.contract.test.ts`
- Modify: `tests/contract/package-config.test.ts`
- Modify: `packages/testing/src/provider-fixture/server.ts`
- Modify: `packages/testing/test/provider-fixture.test.ts`
- Modify: `tests/contract/provider-http.contract.test.ts`

**Interfaces:**
- Consumes: Task 1 immutable execution context and Git runner.
- Produces: `readM5ACandidatePolicySource(context, dependencies)`.
- Produces: `deriveM5AToolchainPolicy(source, dependencies)`.
- Produces: `resolveInstalledToolingIdentity(context, packageName, dependencies)`.
- Produces: `assertNoSensitiveProviderSource(path, source)`.
- Produces: `acquireM5ARepeatClaim(localRoot, identity, dependencies)` and
  `releaseM5ARepeatClaim(localRoot, ownerToken, dependencies)`.
- Changes: `ProviderFixtureServer.waitForRequests(count, { timeoutMs, signal? })`.
- Consumed by Task 3: canonical/repeat runners use the semantic policy and repeat claim.

- [ ] **Step 1: Add RED candidate-tree and semantic YAML tests**

Create `m5a-toolchain-policy.test.ts` with a byte-runner fixture. Assert that a
65-entry tree is rejected after exactly one `ls-tree` call and before
`cat-file`, while an allowed tree uses one batch read:

```ts
it("enforces entry bounds before one batch blob read", async () => {
  const calls: Array<{
    readonly args: readonly string[];
    readonly env: Readonly<Record<string, string>>;
    readonly executable: string;
  }> = [];
  await expect(readM5ACandidatePolicySource(context, {
    runGit: recordingGit(calls, treeWithEntries(65)),
  })).rejects.toThrow("M5A candidate policy source exceeds file limit");
  expect(calls.map((call) => call.args)).toEqual([
    ["-C", repositoryRoot, "ls-tree", "-rz", "-l", candidate, "--", ...policyRoots],
  ]);
});
```

Add workflow cases containing:

```yaml
steps:
  - uses: "pnp\u006d/action-setup@f40ffcd9367d9f12939873eb1018b921a783ffaa"
```

Expect quoted and Unicode-escaped values to decode and count as
`pnpm/action-setup`. Add rejection tests for aliases, custom tags, duplicate
keys, multiple documents, non-string `uses`, unpinned Actions, and more than the
allowed workflow/setup count.

- [ ] **Step 2: Add RED installed-tooling tests without virtual-store name prediction**

Create package fixtures whose resolved realpaths use:

- a Windows-like short hashed directory;
- a configured long directory name;
- a peer-qualified package directory;
- a symlink escape;
- a nearest manifest with wrong name or version;
- a virtual-store lock that differs from the committed lock.

Inject `createRequire`, `realpath`, manifest reads, and lock policy. Assert valid
layouts pass without calling or exporting `pnpmVirtualStoreName`, without
copying `virtualStoreDirMaxLength`, and every identity mismatch fails closed.

- [ ] **Step 3: Add RED sensitive conditional-property tests**

Extend `m5a-package.contract.test.ts`:

```ts
it.each([
  ['headers[flag ? "Author" + "ization" : "safe"] = credential;', /authorization/iu],
  ['payload[flag ? "raw_" + "body" : "safe"] = body;', /provider|raw/iu],
])("rejects conditional sensitive provider assignments", (source, message) => {
  expect(() => assertNoSensitiveProviderSource(
    "packages/provider-adapters/src/probe.ts",
    source,
  )).toThrow(message);
});
```

Add passing controls for finite safe branches. Add failing cases for
budget-exhausted or unknown computed properties on provider headers, request
body, response-capture, and serialization roots.

Add a package-configuration RED test requiring the Main build to emit one
sorted `out/main/m5a-build-inputs.json` asset. The manifest must contain exact
repository-relative candidate-owned input paths and SHA-256 digests, reject
outside-root modules, and be present in the sealed ASAR inventory.

- [ ] **Step 4: Add RED fixture waiter and repeat-claim tests**

Change the fixture test contract to:

```ts
const receipt = server.waitForRequests(1, { timeoutMs: 1_000 });
```

Add fake-timer tests for success, close-before-receipt, timeout, abort, waiter
capacity, and listener/timer cleanup.

In `m5a-evidence-store.test.ts`, add:

```ts
it("lets only the owner token release a repeat claim", async () => {
  const owner = await acquireM5ARepeatClaim(root, identity, dependencies);
  await expect(acquireM5ARepeatClaim(root, identity, dependencies))
    .rejects.toThrow("M5A repeat generation is already claimed");
  await expect(releaseM5ARepeatClaim(root, "wrong-token", dependencies))
    .rejects.toThrow("M5A repeat claim owner mismatch");
  await owner.release();
});
```

Cover exclusive create, active contention, bounded stale recovery, inactive PID
validation, abort cleanup, and a losing process that cannot remove a valid
replacement claim.

- [ ] **Step 5: Run Task 2 tests and confirm RED**

Run:

```bash
pnpm vitest run \
  tests/contract/m5a-toolchain-policy.test.ts \
  tests/contract/m5a-evidence-store.test.ts \
  tests/contract/m5a-package.contract.test.ts \
  tests/contract/package-config.test.ts \
  packages/testing/test/provider-fixture.test.ts \
  tests/contract/provider-http.contract.test.ts
```

Expected: FAIL because semantic policy, installed-tooling, sensitive-source,
repeat-claim exports, and the waiter options contract do not exist.

- [ ] **Step 6: Implement bounded candidate source reads and semantic workflow policy**

In `scripts/m5a/toolchain-policy.mjs`, list once, validate all entries, then
batch-read:

```js
export async function readM5ACandidatePolicySource(context, dependencies = {}) {
  const listing = await dependencies.runGit({
    args: [
      "-C",
      context.repositoryRoot,
      "ls-tree",
      "-rz",
      "-l",
      context.candidate,
      "--",
      ...POLICY_ROOTS,
    ],
    env: context.gitEnvironment,
    executable: context.gitExecutable,
  });
  const entries = parseBoundedTree(listing, {
    maxBytes: 8 * 1024 * 1024,
    maxFiles: 64,
  });
  const files = await dependencies.readBatch({
    context,
    entries,
  });
  return Object.freeze({
    candidate: context.candidate,
    files,
    kind: "m5a-candidate-policy-source",
    schemaVersion: 2,
  });
}
```

`parseBoundedTree()` rejects before `readBatch()` when count, total size, path,
mode, blob ID, duplication, or syntax is invalid. `readBatch()` uses one
`git cat-file --batch` child and verifies every returned header/size/blob.

Dynamically import `yaml` only after bootstrap guard installation. Parse with
`maxAliasCount: 0`, `uniqueKeys: true`, one-document enforcement, and custom-tag
rejection. Walk decoded job/step objects and validate every semantic `uses`.

Keep top-level `m5a-toolchain-policy.mjs` as a thin CLI/facade that delegates to
the new module.

- [ ] **Step 7: Implement repository-scoped installed tooling identity**

In `installed-tooling.mjs`, resolve from the root package and validate what pnpm
installed rather than constructing a virtual-store directory:

```js
export function resolveInstalledToolingIdentity(
  context,
  packageName,
  dependencies = {},
) {
  const ownerRequire = dependencies.createRequire(
    join(context.repositoryRoot, "package.json"),
  );
  const manifestPath = ownerRequire.resolve(`${packageName}/package.json`);
  const exactManifestPath = dependencies.realpathSync(manifestPath);
  const manifest = dependencies.readJson(exactManifestPath);
  const lockIdentity = readLockedIdentity(context.lockfile, packageName);
  assertContainedInstalledPath(context, exactManifestPath);
  assertNearestManifest(exactManifestPath, manifest, lockIdentity);
  assertVirtualStoreLockMatches(context);
  return Object.freeze({
    manifestPath: exactManifestPath,
    name: manifest.name,
    root: dependencies.realpathSync(dirname(exactManifestPath)),
    version: manifest.version,
  });
}
```

Delete `pnpmVirtualStoreName()` and all hard-coded 120-character behavior.
Update process-policy tool ownership to consume these identities after the guard
is active.

- [ ] **Step 8: Implement bounded finite-string sensitive source analysis**

Create `sensitive-source-policy.mjs`. Its evaluator returns:

```js
{ kind: "finite", values: readonly string[] }
{ kind: "unknown" }
{ kind: "budget" }
```

Support literals, parentheses, `+`, templates, conditional expressions, and
bounded logical/sequence expressions. Cap nodes at 512, values at 32, depth at
128, and each result at 4,096 UTF-16 code units.

Scan only the exact candidate-owned provider source allowlist. For governed
provider headers, request bodies, response capture, and serializers:

- check every finite branch;
- reject normalized `authorization`, `rawbody`, `rawproviderresponse`, and
  their existing aliases;
- reject `unknown` and `budget` keys.

`verify-package.mjs` invokes this source policy before sealed output inspection.
The packaged output scan retains exact inventory, credential/key/literal,
fixture, legacy source implementation, runtime-import, and raw-material checks.

- [ ] **Step 9: Emit and verify the deterministic Main build-input manifest**

Add a Main-only Rollup plugin in `electron.vite.config.ts`. At
`generateBundle`, enumerate `this.getModuleIds()`, retain normalized
candidate-owned inputs, read their bytes, sort by repository-relative path, and
emit:

```ts
const manifest = {
  inputs: records
    .sort((left, right) =>
      Buffer.compare(Buffer.from(left.path), Buffer.from(right.path)))
    .map(({ path, source }) => ({
      path,
      sha256: createHash("sha256").update(source).digest("hex"),
    })),
  schemaVersion: 1,
};
```

Package verification exact-parses this manifest,
requires every governed provider source in its expected set, rejects duplicate
or outside-root paths, recomputes candidate source digests, and allows
`out/main/m5a-build-inputs.json` as one exact sealed ASAR entry.

- [ ] **Step 10: Implement bounded fixture waiters**

Change the interface:

```ts
export interface FixtureRequestWaitOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs: number;
}

export interface ProviderFixtureServer {
  readonly origin: string;
  close(): Promise<void>;
  requests(): readonly ProviderFixtureRequest[];
  waitForRequests(
    count: number,
    options: FixtureRequestWaitOptions,
  ): Promise<void>;
}
```

Use a fixed `MAX_FIXTURE_REQUEST_WAITERS` no larger than 64. Each waiter owns
one timer and optional abort listener, removes both in one idempotent settle
function, rejects on close/timeout/abort, and never remains in
`requestWaiters` after settlement.

Update all four current call sites in provider fixture and HTTP contract tests
to pass `{ timeoutMs: 1_000 }`.

- [ ] **Step 11: Implement the exclusive repeat claim**

In `repeat-claim.mjs`, write `repeat-claim.json` with `flag: "wx"`, mode
`0o600`, candidate, generation ID, PID, owner token, and timestamp. On release:

1. read and exact-parse the current claim;
2. compare owner token, candidate, and generation;
3. recheck path identity;
4. unlink only that matching claim.

Stale recovery requires both age beyond the documented bound and an inactive
PID check. A malformed or ambiguous claim fails closed.

- [ ] **Step 12: Run focused GREEN verification**

Run:

```bash
pnpm vitest run \
  tests/contract/m5a-bootstrap.test.ts \
  tests/contract/m5a-toolchain-policy.test.ts \
  tests/contract/m5a-evidence-store.test.ts \
  tests/contract/m5a-gate-runner.test.ts \
  tests/contract/m5a-package.contract.test.ts \
  tests/contract/package-config.test.ts \
  packages/testing/test/provider-fixture.test.ts \
  tests/contract/provider-http.contract.test.ts
pnpm typecheck
git diff --check
```

Expected: all named suites pass; the 65-entry fixture performs no blob read;
escaped YAML Actions are counted; custom pnpm layouts pass; conditional
sensitive assignments fail; waiter and claim resources are released.

- [ ] **Step 13: Commit Task 2**

```bash
git add scripts/m5a scripts/m5a-toolchain-policy.mjs \
  scripts/m5a-network-guard.mjs scripts/verify-package.mjs \
  tests/contract/m5a-toolchain-policy.test.ts \
  tests/contract/m5a-evidence-store.test.ts \
  tests/contract/m5a-gate-runner.test.ts \
  tests/contract/m5a-package.contract.test.ts \
  tests/contract/package-config.test.ts \
  apps/desktop/electron.vite.config.ts \
  packages/testing/src/provider-fixture/server.ts \
  packages/testing/test/provider-fixture.test.ts \
  tests/contract/provider-http.contract.test.ts
git commit -m "refactor: harden M5A policy inputs"
```

---

### Task 3: Schema-2 Evidence Lifecycle, Runner Integration, Trusted CI, And Task 16 Gate

**Files:**
- Create: `scripts/m5a/evidence-schema.mjs`
- Create: `scripts/m5a/evidence-store.mjs`
- Create: `scripts/write-m5a-trusted-record.mjs`
- Modify: `scripts/run-m5a-tests.mjs`
- Modify: `scripts/run-m5a-coverage.mjs`
- Modify: `scripts/run-m5a-canonical.mjs`
- Modify: `scripts/run-m5a-repeat.mjs`
- Modify: `scripts/m5a-audit.mjs`
- Modify: `scripts/m5a-network-guard.mjs`
- Modify: `scripts/m5a-toolchain-policy.mjs`
- Modify: `scripts/verify-package.mjs`
- Modify: `tests/contract/m5a-evidence-store.test.ts`
- Modify: `tests/contract/m5a-gate-runner.test.ts`
- Modify: `tests/contract/m5a-audit.test.ts`
- Modify: `tests/contract/m5a-package.contract.test.ts`
- Modify: `tests/contract/package-config.test.ts`
- Modify: `.github/workflows/desktop-build.yml`
- Modify: `README.md`
- Remove from Git index only: `.superpowers/sdd/2026-07-28-m5a-provider-core-openai-text/task-16-report.md`

**Interfaces:**
- Consumes: Tasks 1-2 immutable context, Git snapshot, semantic policy, tooling identity, repeat claim, and package policy.
- Produces: exact schema-2 canonical, generation, attempt, summary, and trusted-wrapper records.
- Produces: `writeM5AEvidenceAtomic()`, `readM5AEvidenceRecord()`, and `transitionM5AGeneration()`.
- Produces: `writeM5ATrustedRecord(options, dependencies)`.
- Produces: audit dimensions `local_status` and `trusted_evidence_status`.
- Preserves: all five public root commands and exact canonical command order.
- Unlocks: parent-plan Task 17 only after fresh Task 16 review is clean.

- [ ] **Step 1: Add RED schema-2 and lifecycle tests**

Refactor audit fixtures to build records through exported test-safe factories
from `evidence-schema.mjs`, then assert exact keys:

```ts
const identity = {
  candidate,
  command_set_sha256: commandSetSha,
  generation_id: generationId,
  lockfile_sha256: lockfileSha,
  safe_snapshot_id: safeSnapshotId,
  safe_snapshot_sha256: snapshotHash,
  schema_version: 2,
  toolchain_policy_sha256: policySha,
  trust_scope: "local-controlled-checkout-v1",
};
```

Add cases that reject:

- every schema-1 generation/summary and prior canonical format;
- unknown/missing keys;
- a local record presented as trusted evidence;
- stale, dirty, duplicate, partial, cross-generation, cross-candidate, or
  cross-snapshot records;
- state skips such as `claimed -> repeat-running`;
- a failed command followed by a fabricated PASS summary;
- an owner-mismatched claim cleanup;
- an evidence path whose parent identity changes immediately before rename.

- [ ] **Step 2: Add RED audit status tests**

Define the new result contract:

```ts
expect(auditM5A({
  local: "pass",
  packageScan: "pass",
  trusted: "missing",
})).toEqual({
  blockers: ["M5A_TRUSTED_EVIDENCE_MISSING"],
  local_status: "LOCAL_PASS",
  trusted_evidence_status: "TRUSTED_EVIDENCE_BLOCKED",
});
```

Assert local failure never reports trusted PASS. Assert trusted PASS requires
one exact candidate/run/attempt contract record plus every required package
lane, successful attestation verification, and matching subject digests.

- [ ] **Step 3: Add RED runner and workflow contracts**

Keep the existing exact command-order test and add:

- exactly one immutable context per canonical invocation;
- context candidate/index/toolchain/lock digests copied identically into all 21
  run records;
- canonical transitions before repeat;
- repeat owns and releases one claim;
- a command failure writes a failed generation but no PASS attempt;
- old evidence is removed before a fresh schema-2 generation;
- trusted artifact names contain exact current `run_id` and `run_attempt`;
- the trusted record writer rejects missing/non-decimal GitHub run identity,
  candidate mismatch, unknown lanes, and package lanes without an exact runtime
  target;
- every trusted Action remains pinned to the reviewed full SHA;
- M5A collector patterns cannot match another attempt.

Run the workflow parser semantically with `yaml`, not regex.

- [ ] **Step 4: Run Task 3 tests and confirm RED**

Run:

```bash
pnpm vitest run \
  tests/contract/m5a-bootstrap.test.ts \
  tests/contract/m5a-toolchain-policy.test.ts \
  tests/contract/m5a-evidence-store.test.ts \
  tests/contract/m5a-gate-runner.test.ts \
  tests/contract/m5a-audit.test.ts \
  tests/contract/m5a-package.contract.test.ts \
  tests/contract/package-config.test.ts
```

Expected: FAIL because schema-2 lifecycle modules and dual audit status do not
exist and the workflow has no M5A trusted artifact contract.

- [ ] **Step 5: Implement exact evidence schemas and transitions**

In `evidence-schema.mjs`, export:

```js
export const M5A_EVIDENCE_SCHEMA_VERSION = 2;
export const M5A_LOCAL_TRUST_SCOPE = "local-controlled-checkout-v1";

export const M5A_GENERATION_TRANSITIONS = Object.freeze({
  claimed: Object.freeze(["canonical-running", "failed"]),
  "canonical-running": Object.freeze(["canonical-passed", "failed"]),
  "canonical-passed": Object.freeze(["repeat-running", "failed"]),
  "repeat-running": Object.freeze(["repeat-passed", "failed"]),
  "repeat-passed": Object.freeze(["audited", "failed"]),
  audited: Object.freeze([]),
  failed: Object.freeze([]),
});

export function parseM5AGenerationRecord(value) {
  return parseExactGenerationRecord(value, {
    schemaVersion: M5A_EVIDENCE_SCHEMA_VERSION,
    trustScope: M5A_LOCAL_TRUST_SCOPE,
  });
}

export function assertM5AGenerationTransition(previous, next) {
  const allowed = M5A_GENERATION_TRANSITIONS[previous.status];
  if (!allowed?.includes(next.status)) {
    throw new Error("M5A evidence generation transition is invalid");
  }
  assertImmutableIdentity(previous, next);
  return Object.freeze(next);
}
```

Canonical, attempt, summary, and trusted-wrapper parsers exact-check every key,
bound every collection/string/time interval, and share one identity parser.
Local records reject any trusted-only fields.

- [ ] **Step 6: Implement atomic evidence storage**

`evidence-store.mjs`:

- resolves all paths below the candidate-local root;
- rejects symlinks and non-regular existing targets;
- bounds file count and bytes before parsing;
- writes a same-directory `wx` temporary file with mode `0o600`;
- flushes and closes it;
- repeats parent/target identity checks;
- renames atomically;
- removes only its own temporary file on failure.

Expose thin operations over the store's exact byte primitives:

```js
export async function writeM5AEvidenceAtomic(store, relativePath, value) {
  const bytes = Buffer.from(`${canonicalJson(value)}\n`, "utf8");
  await store.writeAtomic(relativePath, bytes);
  return sha256(bytes);
}

export async function readM5AEvidenceRecord(store, relativePath, parser) {
  const bytes = await store.readRegularBounded(relativePath);
  return parser(parseJsonExact(bytes));
}

export async function transitionM5AGeneration(store, expected, next) {
  const current = await readM5AEvidenceRecord(
    store,
    "generation.json",
    parseM5AGenerationRecord,
  );
  assertExpectedGeneration(current, expected);
  const validated = assertM5AGenerationTransition(current, next);
  await writeM5AEvidenceAtomic(store, "generation.json", validated);
  return validated;
}
```

`transitionM5AGeneration()` exact-compares the current generation identity and
status before writing the next record. Concurrent mismatches fail without
deleting valid evidence.

- [ ] **Step 7: Integrate one context into tests and coverage**

`run-m5a-tests.mjs` and `run-m5a-coverage.mjs` create or receive one guarded
context, resolve their Node CLI from installed-tooling identities, and invoke
the existing test lists.

- [ ] **Step 8: Integrate the schema-2 canonical and repeat runners**

`run-m5a-canonical.mjs`:

1. captures one Git/context identity;
2. creates the schema-2 generation in `claimed`;
3. transitions to `canonical-running`;
4. runs the guarded policy probe and seven frozen commands;
5. rechecks candidate/snapshot around each command;
6. writes one canonical record;
7. transitions to `canonical-passed`.

`run-m5a-repeat.mjs`:

1. verifies canonical-passed state;
2. acquires one repeat claim;
3. transitions to `repeat-running`;
4. runs exactly 20 fresh attempts sequentially;
5. writes one hash-bound summary;
6. transitions to `repeat-passed`;
7. releases only its owner claim in `finally`.

Any failure transitions to `failed` when the current owner still controls the
generation. No failure path writes a PASS record or removes another generation.

- [ ] **Step 9: Implement dual local/trusted audit status**

Update `m5a-audit.mjs` to validate schema-2 evidence and return:

```js
export function auditM5A(options = {}) {
  const blockers = collectM5ABlockers(options);
  return Object.freeze({
    blockers,
    local_status:
      options.local === "pass" && options.packageScan === "pass"
        ? "LOCAL_PASS"
        : "LOCAL_FAILED",
    trusted_evidence_status:
      options.trusted === "pass"
        ? "TRUSTED_EVIDENCE_PASS"
        : "TRUSTED_EVIDENCE_BLOCKED",
  });
}
```

Default CLI behavior exits zero when local status is PASS and prints trusted
blocking honestly. `--require-trusted` exits non-zero unless both dimensions
pass. Missing, skipped, cancelled, expired, budget-blocked, cross-attempt, or
unattested trusted lanes remain blocked.

For each trusted subject, the audit executes:

```bash
gh attestation verify "<subject-path>" \
  --repo "$GITHUB_REPOSITORY" \
  --signer-workflow "github.com/${GITHUB_REPOSITORY}/.github/workflows/desktop-build.yml" \
  --source-digest "<candidate-sha>" \
  --deny-self-hosted-runners \
  --format json
```

It parses the verified subject digest and signer repository from structured
output, then compares them with the exact trusted-wrapper record. Command
failure, malformed output, a different repository, or a different subject
digest is `M5A_TRUSTED_ATTESTATION_INVALID`.

- [ ] **Step 10: Implement the exact trusted-wrapper record CLI**

Implement `scripts/write-m5a-trusted-record.mjs` as a thin CLI over
`writeM5ATrustedRecord()`. It exact-parses `ONEPIX_EVIDENCE_CANDIDATE`,
`GITHUB_WORKFLOW_REF`, `GITHUB_RUN_ID`, `GITHUB_RUN_ATTEMPT`, `GITHUB_JOB`,
lane, platform, runtime target, and subject path. It verifies the checked-out
`HEAD` equals `ONEPIX_EVIDENCE_CANDIDATE`, hashes the subject bytes, writes one
exact-key record atomically, and never serializes the remaining environment.

- [ ] **Step 11: Add M5A trusted workflow records with exact attempt binding**

Modify `.github/workflows/desktop-build.yml` using the already reviewed full-SHA
Actions.

Add an `m5a-contract` macOS x64 job that performs:

```yaml
- run: pnpm install --frozen-lockfile
- run: pnpm electron:install
- run: pnpm test:m5a:canonical
- run: pnpm test:m5a:repeat
- run: >-
    node scripts/write-m5a-trusted-record.mjs
    --lane contract
    --output test-results/m5a/trusted/contract.json
    --subject test-results/m5a/${{ github.sha }}/local/repeat-summary.json
  env:
    ONEPIX_EVIDENCE_CANDIDATE: ${{ github.sha }}
    ONEPIX_M5A_PRODUCER_RESULT: ${{ job.status }}
```

For both `pull_request` and `push`, the checkout ref and trusted candidate are
`${{ github.sha }}`. On pull requests this is GitHub's synthetic merge commit,
which is also the workflow provenance identity. The record binds candidate,
source digest, workflow ref and workflow SHA, invocation ID, `run_id`,
`run_attempt`, exact job, successful producer result, platform, local summary
digest, and PASS. Attest both the wrapper and repeat summary, then upload both
as:

```text
onepix-m5a-contract-${run_id}-${run_attempt}
```

In each existing `package` matrix lane, run package verification with an exact
machine-readable output and write a target-specific record:

```bash
node scripts/verify-package.mjs release \
  --evidence "test-results/m5a/package-${{ matrix.runtime-target }}-scan.json"
node scripts/write-m5a-trusted-record.mjs \
  --lane package \
  --runtime-target "${{ matrix.runtime-target }}" \
  --output "test-results/m5a/trusted/package-${{ matrix.runtime-target }}.json" \
  --subject "test-results/m5a/package-${{ matrix.runtime-target }}-scan.json"
```

Set `ONEPIX_EVIDENCE_CANDIDATE` to `${{ github.sha }}` for both commands and
set `ONEPIX_M5A_PRODUCER_RESULT` to `${{ job.status }}` when writing the
trusted package record.

The scan record contains the exact packaged archive/directory digest and
inventory digest. Attest the trusted wrapper, scan record, and exact package
subject paths, then upload the wrapper and scan record:

```text
onepix-m5a-package-${runtime_target}-${run_id}-${run_attempt}
```

Add `m5a-audit` with `if: always()` and needs on `m5a-contract` plus `package`.
Download only exact current-attempt names and run:

```bash
pnpm m5a:audit -- --trusted trusted-evidence --require-trusted
```

Pass `needs.m5a-contract.result` and `needs.package.result` into the audit. A
trusted PASS requires both exact producer results to be `success`.

Give `m5a-contract` only `contents: read`, `id-token: write`, and
`attestations: write`. Give `m5a-audit` only `actions: read`,
`attestations: read`, and `contents: read`. Pass `GH_TOKEN: ${{ github.token }}`
only to the audit step. The audit verifies attestations for every wrapper,
repeat summary, package scan record, and package digest named by those records.

Do not add a movable Action tag. Do not permit wildcard patterns that omit
`${{ github.run_attempt }}`.

- [ ] **Step 12: Remove obsolete paths and tracked scratch evidence**

Reduce `m5a-network-guard.mjs` and `m5a-toolchain-policy.mjs` to thin facades.
Delete old duplicated monolithic helpers after all callers use focused modules.

Move still-valid tests from the giant gate file into the focused files. Remove
only tests whose sole requirement is active same-user resistance excluded by
the approved specification; record each removed test and its trust-model ruling
in the Task 3 report.

Remove the scratch report from Git while preserving the ignored local file:

```bash
git rm --cached .superpowers/sdd/2026-07-28-m5a-provider-core-openai-text/task-16-report.md
```

Update `README.md` with the two evidence dimensions and state that local PASS is
not trusted PASS.

- [ ] **Step 13: Run focused Task 16 verification**

Run:

```bash
pnpm vitest run \
  tests/contract/m5a-bootstrap.test.ts \
  tests/contract/m5a-toolchain-policy.test.ts \
  tests/contract/m5a-evidence-store.test.ts \
  tests/contract/m5a-gate-runner.test.ts \
  tests/contract/m5a-audit.test.ts \
  tests/contract/m5a-package.contract.test.ts \
  tests/contract/package-config.test.ts \
  packages/testing/test/provider-fixture.test.ts \
  tests/contract/provider-http.contract.test.ts
pnpm typecheck
git diff --check
```

Expected: every named suite and all eight final-finding regressions pass;
workflow contracts prove full Action SHAs and current-attempt artifact matching.

- [ ] **Step 14: Run full M5A local verification**

Run serially:

```bash
pnpm test:m5a
pnpm test:m5a:coverage
pnpm test:m5a:canonical
pnpm test:m5a:repeat
pnpm --filter @onepix/desktop build
pnpm package:current
node scripts/verify-package.mjs release
node scripts/verify-package.mjs --smoke release
pnpm m5a:audit
```

Expected:

- every command exits 0;
- adapter lines are at least 85% and branches at least 80%;
- canonical and exactly 20 fresh attempts pass;
- every audit reports zero external attempts;
- package and smoke verification pass;
- audit reports `LOCAL_PASS / TRUSTED_EVIDENCE_BLOCKED` until genuine matching
  CI evidence is downloaded.

- [ ] **Step 15: Recheck the user-facing Provider Settings flow**

Run:

```bash
pnpm playwright test tests/e2e/provider-settings.electron.spec.ts
pnpm vitest run apps/desktop/test/renderer-app.test.tsx
pnpm vitest run --config vitest.renderer-layout.config.ts
```

Inspect the existing `1280x800` and `390x844` screenshots. Record that the page
still has one inline editor, adjacent Test/Save actions, no nested dialog,
secondary window, clipping, horizontal overflow, or secret echo. No UI source
change is expected in this plan.

- [ ] **Step 16: Commit Task 3**

Before staging, confirm `git status --short` contains only Task 3 paths and the
intentional scratch-report index removal.

```bash
git add scripts/m5a scripts/run-m5a-tests.mjs scripts/run-m5a-coverage.mjs \
  scripts/run-m5a-canonical.mjs scripts/run-m5a-repeat.mjs \
  scripts/m5a-audit.mjs scripts/m5a-network-guard.mjs \
  scripts/m5a-toolchain-policy.mjs scripts/verify-package.mjs \
  scripts/write-m5a-trusted-record.mjs \
  tests/contract/m5a-evidence-store.test.ts \
  tests/contract/m5a-gate-runner.test.ts \
  tests/contract/m5a-audit.test.ts \
  tests/contract/m5a-package.contract.test.ts \
  tests/contract/package-config.test.ts \
  .github/workflows/desktop-build.yml README.md
git commit -m "test: rebuild M5A local evidence gate"
```

- [ ] **Step 17: Run fresh Task 16 reviews before Task 17**

Dispatch a fresh specification reviewer against:

- the approved redesign specification;
- this implementation plan;
- Task 1-3 commits;
- all eight final findings and four Minor rulings.

Then dispatch a fresh quality/security reviewer over the same range. Critical
and Important findings enter the normal five-round SDD fix loop. Minor findings
are recorded in the progress ledger for parent-plan Task 17 triage.

Task 16 completes only when both reviews are clean or every cap-time parked item
has a written non-load-bearing ruling consistent with the approved local trust
model.

---

## Plan Self-Review Checklist

- Every final review finding maps to a RED test and implementation step.
- All four deferred Minor items map to code, tests, removal, or an explicit
  approved trust-boundary statement.
- Task 1 establishes the only ambient snapshot and child authorization path.
- Task 2 contains all semantic policy, installed tooling, waiter, and claim
  behavior.
- Task 3 owns evidence lifecycle, audit status, CI binding, cleanup, and full
  verification.
- No task changes Provider runtime contracts, Agent boundaries, credentials,
  IPC, or UI flow.
- Public M5A commands, canonical order, coverage thresholds, and repeat count
  remain exact.
- Parent-plan Task 17 remains pending until Task 16 review is clean.
