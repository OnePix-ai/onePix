# M5A Installed Tooling Integration Repair Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Repair the post-breaker Task 2 integration failure by proving installed package identity without requiring a package default entry, while failing closed when declared esbuild tooling cannot be authenticated.

**Architecture:** Package identity remains anchored to the repository package, committed and active lockfiles, exact real manifest, and exact installed package root. The root is derived from the resolved manifest's direct `node_modules/<package-name>/package.json` suffix without predicting pnpm's virtual-store directory; a resolvable default or declared bin entry is optional additional nearest-manifest evidence, while caller-owned worker/bin paths keep their existing nearest-manifest checks. Declared esbuild tooling is mandatory for the onePix M5A gate and may not disappear through an optional-tool catch.

**Tech Stack:** Node.js 24 built-ins, JavaScript ESM, pnpm 11 workspaces, TypeScript 7 strict tests, Vitest 4.1.10.

**Approved decision:** User-approved architecture option A after the Task 2 five-round breaker and controller root-cause investigation.

## Global Constraints

- Product identity remains `onePix` / `一素`; npm packages remain `@onepix/*`.
- Node remains `>=24 <26`; pnpm remains `>=11 <12`; TypeScript remains `7.0.2`.
- `pnpm-workspace.yaml` `allowBuilds` remains exactly `electron`, `electron-winstaller`, and `esbuild`.
- No pnpm virtual-store directory name, peer suffix, hash length, or `virtualStoreDirMaxLength` value is derived or copied.
- No legacy-source runtime, shell command string, repository-external verifier, or new dependency is added.
- No third-party package loads before Task 1 process/network controls are installed.
- Package identity failures for tooling declared by the root onePix manifest fail closed.
- Existing Task 1 guard behavior, Task 2 sensitive-source and repeat-claim protocols, and Task 3 evidence interfaces remain unchanged.
- Follow strict TDD. The task ends with focused tests, the full Task 2 eight-suite command, `pnpm typecheck`, package verification, `git diff --check`, one intentional commit, and independent review.

## File Structure

Modified units only:

```text
scripts/m5a/installed-tooling.mjs
  resolve manifest-root ownership without requiring a default package entry
scripts/m5a/network-policy.mjs
  require declared esbuild identities and retain caller-level worker/bin ownership checks
tests/contract/m5a-toolchain-policy.test.ts
  direct manifest-root, bin-only, nested-manifest, and missing-entry contracts
tests/contract/m5a-gate-runner.test.ts
  real esbuild executable and fork-tooling integration regressions
```

---

### Task 1: Repair Manifest-Root And Declared Tooling Identity

**Files:**
- Modify: `scripts/m5a/installed-tooling.mjs`
- Modify: `scripts/m5a/network-policy.mjs`
- Modify: `tests/contract/m5a-toolchain-policy.test.ts`
- Modify: `tests/contract/m5a-gate-runner.test.ts`

**Interfaces:**
- Preserves: `resolveInstalledToolingIdentity(context, packageName, dependencies)`.
- Preserves: `assertM5AForkToolingOwnership(modulePath, preloadPath, options)`.
- Preserves: `createM5ANetworkEnvironment(options)`.
- Produces: exact installed identity for default-entry, bin-only, and worker-only packages whose resolved root manifest and lock identity match.
- Produces: an executable environment containing every authenticated root and electron-vite-owned esbuild platform binary.

- [ ] **Step 1: Add RED direct-root tests for packages without default entries**

Extend `tests/contract/m5a-toolchain-policy.test.ts` with a fixture whose only
resolvable export is `tool/package.json`. The default `tool` resolution throws
`MODULE_NOT_FOUND`, the manifest is a direct package root, and the manifest
declares a bin:

```ts
it("accepts a bin-only package without requiring a default entry", () => {
  const manifestPath =
    "/controlled/repository/node_modules/.pnpm/tool@1.2.3/node_modules/tool/package.json";
  const binPath =
    "/controlled/repository/node_modules/.pnpm/tool@1.2.3/node_modules/tool/bin/tool";
  const identity = resolveInstalledToolingIdentity(context, "tool", {
    assertVirtualStoreLockMatches() {},
    createRequire: () => ({
      resolve(specifier: string) {
        if (specifier === "tool/package.json") return manifestPath;
        throw Object.assign(new Error("missing default entry"), {
          code: "MODULE_NOT_FOUND",
        });
      },
    }),
    existsSync: (path: string) =>
      path === manifestPath || path === binPath,
    lstatSync: () => ({
      isDirectory: () => false,
      isFile: () => true,
      isSymbolicLink: () => false,
    }),
    readJson: () => ({
      bin: { tool: "bin/tool" },
      name: "tool",
      version: "1.2.3",
    }),
    readLockedIdentity: () => ({
      name: "tool",
      version: "1.2.3",
    }),
    realpathSync: (path: string) => path,
  });
  expect(identity).toMatchObject({
    manifestPath,
    name: "tool",
    version: "1.2.3",
  });
});
```

Add a worker-only control with no `main`, `exports`, or `bin`. Its manifest
must still pass when it is exactly the direct
`node_modules/<package-name>/package.json` root because the caller validates
the concrete worker/preload path through `assertM5AForkToolingOwnership()`.

- [ ] **Step 2: Add RED structural-root and nearest-manifest rejection tests**

Retain the existing nested exported-manifest regression and add these exact
failures:

```ts
it.each([
  "/controlled/repository/node_modules/tool/internal/package.json",
  "/controlled/repository/node_modules/other/package.json",
  "/controlled/repository/vendor/tool/package.json",
])("rejects a manifest outside the direct installed package root: %s",
  (manifestPath) => {
    expect(() => resolveInstalledToolingIdentity(context, "tool", {
      assertVirtualStoreLockMatches() {},
      createRequire: () => ({
        resolve: () => manifestPath,
      }),
      existsSync: () => true,
      lstatSync: () => ({
        isSymbolicLink: () => false,
      }),
      readJson: () => ({
        name: "tool",
        version: "1.2.3",
      }),
      readLockedIdentity: () => ({
        name: "tool",
        version: "1.2.3",
      }),
      realpathSync: (path: string) => path,
    })).toThrow("M5A tooling package identity is invalid");
  });
```

Keep wrong nearest name/version, symlink escape, committed/active lock
mismatch, and peer-qualified/hashed/long pnpm layouts green.

- [ ] **Step 3: Freeze the two controller integration regressions**

In `tests/contract/m5a-gate-runner.test.ts`, keep and, if needed, sharpen:

```ts
it("binds every approved esbuild binary to its owning package context", ...);
it("anchors fork tooling resolution at the repository package root and lockfile", ...);
```

Add an assertion that the root and electron-vite-owned esbuild versions are
both represented by their platform binary realpaths. Add a fixture where the
root manifest declares esbuild but installed identity resolution fails;
`createM5ANetworkEnvironment()` must throw an M5A esbuild/package identity
error rather than returning an environment with esbuild omitted.

- [ ] **Step 4: Run the repair tests and confirm RED**

Run:

```bash
pnpm vitest run \
  tests/contract/m5a-toolchain-policy.test.ts \
  tests/contract/m5a-gate-runner.test.ts \
  -t "bin-only package|worker-only package|direct installed package root|binds every approved esbuild binary|anchors fork tooling resolution|declared esbuild"
```

Expected: FAIL because `resolveInstalledToolingIdentity()` unconditionally
calls `ownerRequire.resolve(packageName)`, and
`defaultAllowedExecutables()` catches and suppresses declared esbuild identity
failures.

- [ ] **Step 5: Derive the exact package root from the resolved manifest**

In `scripts/m5a/installed-tooling.mjs`, replace the mandatory default-entry
resolution with a direct package-root proof:

```js
function installedPackageRoot(
  repositoryRoot,
  manifestPath,
  packageName,
) {
  const manifestSegments = relative(
    repositoryRoot,
    manifestPath,
  ).split(sep);
  const expectedSuffix = [
    "node_modules",
    ...packageName.split("/"),
    "package.json",
  ];
  if (
    manifestSegments.length < expectedSuffix.length ||
    expectedSuffix.some((segment, index) =>
      manifestSegments[
        manifestSegments.length - expectedSuffix.length + index
      ] !== segment)
  ) {
    invalidTooling();
  }
  return dirname(manifestPath);
}
```

The resolver must:

1. resolve `${packageName}/package.json` from the owner require;
2. reject symlink ancestry before and after realpath resolution;
3. require the direct package-root suffix above;
4. exact-parse name/version and compare the committed plus active lock;
5. optionally resolve `packageName` as additional nearest-manifest evidence;
6. if no default entry exists, optionally validate every declared bin path
   that is used by the caller, but never reject merely because no default
   entry or bin exists;
7. return the exact direct manifest root.

If a default entry resolves, walk from that exact real entry to the nearest
manifest and require equality with the exact root manifest. Any other
resolution error besides a genuine missing/unexported default entry fails
closed.

- [ ] **Step 6: Fail closed for declared esbuild identities**

In `scripts/m5a/network-policy.mjs`, remove the broad optional catch around
`installedEsbuildExecutables()` in `defaultAllowedExecutables()`:

```js
function defaultAllowedExecutables(additional = []) {
  const candidates = [
    process.execPath,
    ...additional,
    ...installedEsbuildExecutables().keys(),
  ];
  try {
    candidates.push(lockedElectronExecutable());
  } catch {
    // Electron remains optional for non-desktop gate contexts.
  }
  // Existing exact-file, realpath, dedupe, and byte-order sorting follows.
}
```

The root onePix manifest declares `esbuild` and `electron-vite`; their missing,
wrong, escaped, or lock-mismatched identities are policy failures. Do not
reintroduce virtual-store-name prediction.

Keep `assertM5AForkToolingOwnership()` as the caller-level proof that actual
Vitest and Playwright worker/preload paths have a nearest manifest matching the
authenticated identity map.

- [ ] **Step 7: Run focused GREEN verification**

Run:

```bash
pnpm vitest run \
  tests/contract/m5a-toolchain-policy.test.ts \
  tests/contract/m5a-gate-runner.test.ts
```

Expected: both previously failing integration tests pass; bin-only and
worker-only identities pass; nested/wrong-root manifests and failed declared
esbuild identities fail closed.

- [ ] **Step 8: Run the full Task 2 combination**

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
```

Expected: every non-platform-gated test passes, including all five repeat-claim
fix rounds and every sensitive-source regression.

- [ ] **Step 9: Verify types, artifact policy, and diff**

Run:

```bash
pnpm typecheck
node scripts/verify-package.mjs release/mac/onePix.app/Contents
git diff --check
```

If the existing package artifact is absent or predates Task 2 build inputs,
run `pnpm --filter @onepix/desktop build` and `pnpm package:current` before the
verifier. Do not claim package verification from a stale artifact.

- [ ] **Step 10: Commit the repair**

```bash
git add \
  scripts/m5a/installed-tooling.mjs \
  scripts/m5a/network-policy.mjs \
  tests/contract/m5a-toolchain-policy.test.ts \
  tests/contract/m5a-gate-runner.test.ts
git commit -m "fix: authenticate M5A bin-only tooling"
```

---

## Plan Self-Review Checklist

- [x] The two deterministic controller failures are explicit RED tests.
- [x] Bin-only and worker-only packages no longer require a default entry.
- [x] Nested exported manifests remain rejected.
- [x] Real caller worker/bin paths retain nearest-manifest verification.
- [x] Declared esbuild identity failures are no longer swallowed.
- [x] No pnpm virtual-store filename rule is reintroduced.
- [x] Full Task 2 combination and artifact verification are required.
- [x] No placeholder, deferred implementation step, or Task 3 change is included.
