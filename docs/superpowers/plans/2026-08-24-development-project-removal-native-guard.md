# Development Project Removal Native Guard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make project removal and relocation work in development by resolving the verified host-native filesystem guard from the repository cache and preparing that cache before the desktop dev server starts.

**Architecture:** Packaged builds continue resolving the helper exclusively below Electron's `resourcesPath`. Development derives a dedicated native-guard resources root from Main's trusted application root, independently of the ordinary resources root and its E2E override, then resolves the canonical target manifest and exact executable bytes from `.cache/native-fs-guard/<runtime-target>`. Main passes the separately validated native root and execution mode to Utility; no Renderer, IPC, setting, or environment input may select the helper. The desktop `predev` lifecycle builds the reviewed host target so a clean development launch cannot defer the missing-helper failure until project removal.

**Tech Stack:** Electron 43, strict TypeScript, Node.js 24, Vitest 4, pnpm 11, Rust 1.85.1.

**Spec:** `docs/superpowers/specs/2026-08-13-native-project-output-publication-design.md`

## Global Constraints

- Product-facing copy must use `onePix` or `一素`; do not introduce alternate spellings.
- Renderer code must not receive filesystem paths, native helper authority, or unrestricted IPC.
- Project removal must preserve the user's project directory while removing only the repository record.
- Relocate/remove must keep the cross-process native mutation lease and must fail closed when the helper or manifest is invalid.
- Packaged resolution remains fixed below `process.resourcesPath`; development accepts no environment or IPC helper-path override.
- Native source and `Cargo.lock` remain pinned to Rust `1.85.1` and protocol `1.1`.

---

### Task 1: Resolve the reviewed development cache

**Files:**
- Modify: `apps/desktop/src/native-fs-guard/client.ts`
- Modify: `apps/desktop/src/native-fs-guard/resolver.ts`
- Modify: `apps/desktop/src/native-fs-guard/startup.ts`
- Modify: `apps/desktop/src/main/electron-utility-child.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Test: `apps/desktop/test/electron-utility-child.test.ts`
- Test: `apps/desktop/test/native-fs-guard-client.test.ts`
- Test: `apps/desktop/test/native-fs-guard-manifest.test.ts`
- Test: `apps/desktop/test/project-mutation-lease.test.ts`

**Interfaces:**
- Consumes: `resourcesRoot`, `leaseRoot`, `NativeFsGuardRuntimeTarget`, and the trusted execution identity already known by Main/Utility.
- Produces: `NativeFsGuardClient` construction with `executionMode: "development" | "packaged"`; development resolver paths fixed to `.cache/native-fs-guard/<target>/manifest.json` and the target's exact binary basename.

- [x] **Step 1: Write the failing development-cache resolver test**

Create a temporary repository fixture with `resources/` and `.cache/native-fs-guard/darwin-x64/`, place a canonical manifest plus exact helper bytes in the cache directory, construct the resolver with `executionMode: "development"`, and assert `resolveForClient` succeeds. The test must fail against the current resolver because it looks for `resources/native/onepix-fs-guard/manifest.json`.

```ts
const resolver = new NativeFsGuardResolver({
  executionMode: "development",
  platform: "darwin",
  resourcesRoot: join(repositoryRoot, "resources"),
  target: "darwin-x64",
});
await expect(resolver.resolveForClient({})).resolves.toBeDefined();
```

- [x] **Step 2: Run the focused test and verify RED**

Run:

```bash
pnpm vitest run apps/desktop/test/native-fs-guard-manifest.test.ts
```

Expected: FAIL because the development cache execution mode is not implemented and the packaged manifest path is used.

- [x] **Step 3: Implement mode-bound path resolution**

Require an execution mode in production client options. In the resolver, retain the packaged root and manifest logic unchanged. For development, canonicalize the trusted `resourcesRoot`, require its basename to be `resources`, derive its parent repository root, then resolve and canonicalize `.cache/native-fs-guard/<target>`. Read `manifest.json` there and verify the direct target binary only after checking the manifest's recorded packaged path is exactly `native/onepix-fs-guard/<target-binary-name>`.

```ts
export type NativeFsGuardExecutionMode = "development" | "packaged";

interface ProductionOptions {
  readonly executionMode: NativeFsGuardExecutionMode;
  readonly leaseRoot: string;
  readonly resourcesRoot: string;
  readonly target: NativeFsGuardRuntimeTarget;
}
```

Pass `app.isPackaged ? "packaged" : "development"` from Main and the already parsed `executionMode` from Utility. Derive the development native resources root from Main's trusted `appRoot`, keep it independent from `ONEPIX_E2E_RESOURCES_ROOT`, and pass both the ordinary and native resources roots to Utility as distinct validated arguments.

- [x] **Step 4: Run native client and resolver tests and verify GREEN**

Run:

```bash
pnpm vitest run apps/desktop/test/native-fs-guard-manifest.test.ts apps/desktop/test/native-fs-guard-manifest-bounds.test.ts apps/desktop/test/native-fs-guard-client.test.ts apps/desktop/test/project-mutation-lease.test.ts
```

Expected: PASS with packaged path rejection cases unchanged and the new development-cache case green.

- [x] **Step 5: Prepare a reviewable commit boundary**

Suggested commit message if the user requests commits:

```text
fix: resolve native guard in development
```

---

### Task 2: Prepare the host helper before development launch

**Files:**
- Modify: `scripts/native-fs-guard/build.mjs`
- Modify: `scripts/test/native-fs-guard-build.test.mjs`
- Modify: `apps/desktop/package.json`
- Modify: `README.md`

**Interfaces:**
- Consumes: `process.platform`, `process.arch`, the existing four-target allowlist, reviewed native source policy, and pinned Rust toolchain.
- Produces: `--host` CLI selection for the existing deterministic builder and a desktop `predev` lifecycle that invokes it before `electron-vite dev`.

- [x] **Step 1: Write the failing host-target CLI test**

Export a pure parser/selector from `build.mjs`, then test literal mappings for the four supported host pairs and rejection of unsupported pairs. Assert `--host` selects only the actual injected host target and that `--target <target>` remains unchanged.

```js
assert.equal(parseNativeFsGuardBuildCli(["--host"], {
  platform: "darwin",
  arch: "x64",
}), "darwin-x64");
assert.throws(() => parseNativeFsGuardBuildCli(["--host"], {
  platform: "linux",
  arch: "arm64",
}));
```

- [x] **Step 2: Run the script test and verify RED**

Run:

```bash
node --test scripts/test/native-fs-guard-build.test.mjs
```

Expected: FAIL because `parseNativeFsGuardBuildCli` and `--host` do not exist.

- [x] **Step 3: Implement host selection and predev provisioning**

Add a pure allowlisted host-target selector to `build.mjs`, keep `--target <runtime-target>` supported, and make `--host` build exactly `${platform}-${arch}` only when it is one of `darwin-arm64`, `darwin-x64`, `linux-x64`, or `win32-x64`. Add this lifecycle to `apps/desktop/package.json`:

```json
"predev": "node ../../scripts/native-fs-guard/build.mjs --host"
```

Update the README clean-checkout commands to include:

```bash
pnpm native-fs-guard:build -- --host
```

- [x] **Step 4: Run script tests and build the host bundle**

Run:

```bash
node --test scripts/test/native-fs-guard-build.test.mjs
pnpm native-fs-guard:build -- --host
pnpm native-fs-guard:verify -- --target darwin-x64
```

On a non-x64 macOS host, substitute the exact host target in the verification command. Expected: all commands PASS and `.cache/native-fs-guard/<host-target>` contains exactly the binary and canonical manifest.

- [x] **Step 5: Prepare a reviewable commit boundary**

Suggested commit message if the user requests commits:

```text
fix: provision native guard for desktop dev
```

---

### Task 3: Verify project-removal regression coverage

**Files:**
- Test: `apps/desktop/test/project-service.test.ts`
- Test: `apps/desktop/test/project-mutation-lease.test.ts`
- Verify: all files modified by Tasks 1-2

**Interfaces:**
- Consumes: the development-cache client, native mutation lease, project repository, and existing removal contract.
- Produces: evidence that a real native lease can be acquired/released and that removal still deletes only the project record.

- [x] **Step 1: Run the native lease smoke verification**

Run:

```bash
pnpm native-fs-guard:smoke -- --target darwin-x64
```

On a non-x64 macOS host, substitute the exact host target. Expected: `NATIVE_FS_GUARD_SMOKE_PASS` with `no_overwrite=1`.

- [x] **Step 2: Run the focused project removal suites**

Run:

```bash
pnpm vitest run apps/desktop/test/project-service.test.ts apps/desktop/test/project-mutation-lease.test.ts apps/desktop/test/preload-api.test.ts apps/desktop/test/renderer/project-action-menu.test.tsx
```

Expected: PASS; removal returns `{ removed: true }`, invalidates the project scope, and leaves disk files untouched.

- [x] **Step 3: Run repository-wide static and build checks**

Run:

```bash
pnpm typecheck
pnpm --filter @onepix/desktop build
git diff --check
```

Expected: PASS with no TypeScript, build, or whitespace errors.

- [x] **Step 4: Review the final diff for scope and security invariants**

Confirm the diff contains no Renderer filesystem path, IPC/environment helper override, lease bypass, project-directory deletion, unrelated refactor, or generated native binary.
