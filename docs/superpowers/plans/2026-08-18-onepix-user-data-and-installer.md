# onePix User Data and Installer Isolation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `~/.onepix` the only authoritative onePix data root and prove that installation, upgrade, rollback, reinstall, and uninstall preserve it byte-for-byte.

**Architecture:** A shared immutable layout contract derives every onePix path from the operating-system home directory, while a Main-owned bootstrap verifies and creates the protected tree. Configuration uses hardened atomic adapters under `config/`; Main and Utility consume the same layout for durable `data/` and `cache/`; Electron `userData` remains non-authoritative. Release hardening snapshots the complete protected tree and checks it after every package lifecycle phase.

**Tech Stack:** TypeScript 5, Electron 43, Node.js filesystem APIs, Zod, React, Vitest, Playwright, electron-builder/NSIS, pnpm workspaces.

**Spec:** `docs/superpowers/specs/2026-08-17-onepix-user-data-and-installer-design.md`

## Global Constraints

- Product-facing name is exactly `onePix`; the technical data directory is exactly lowercase `.onepix`.
- Production has one fixed root derived from the current operating-system user's home directory; there is no user setting, CLI flag, or environment override for it.
- Main owns root bootstrap; Utility receives a validated absolute root; Renderer receives no filesystem path or unrestricted filesystem capability.
- Electron `userData` is framework-owned and non-authoritative.
- No current Electron `userData` file is read, migrated, copied, renamed, or deleted.
- JSON task artifacts remain the first-release source of truth; do not introduce SQLite.
- Provider credentials remain encrypted with Electron safe storage and never enter JSON or backups.
- Installation, upgrade, rollback, reinstall, and uninstall must not mutate any pre-existing entry below `~/.onepix`.
- Configuration is never reset or rewritten automatically after validation failure.
- Runtime behavior changes follow strict RED → GREEN → refactor TDD.
- Use pnpm workspaces and strict TypeScript; add no dependency or Python production file.

---

### Task 1: Add the authoritative layout and secure bootstrap

**Files:**
- Create: `apps/desktop/src/shared/onepix-user-data-layout.ts`
- Create: `apps/desktop/src/main/onepix-user-data-bootstrap.ts`
- Create: `apps/desktop/test/onepix-user-data-layout.test.ts`
- Create: `apps/desktop/test/onepix-user-data-bootstrap.test.ts`

**Interfaces:**
- Produces `OnePixUserDataLayout`, the immutable path table consumed by every later task.
- Produces `createOnePixUserDataLayout(homeRoot, pathFlavor)` for pure macOS/Windows projection.
- Produces `createOnePixUserDataLayoutFromRoot(root, pathFlavor)` for a validated Main-to-Utility handoff.
- Produces `prepareOnePixUserDataLayout(homeRoot)` for Main-owned canonicalization, directory creation, link rejection, and permission setup.

- [ ] **Step 1: Write the failing layout tests**

```ts
expect(createOnePixUserDataLayout("/Users/alice", "posix")).toMatchObject({
  root: "/Users/alice/.onepix",
  settingsFile: "/Users/alice/.onepix/config/settings.json",
  providersFile: "/Users/alice/.onepix/config/providers.json",
  credentialsFile: "/Users/alice/.onepix/config/credentials.bin",
  tasksRoot: "/Users/alice/.onepix/data/tasks",
  mediaCacheRoot: "/Users/alice/.onepix/cache/media",
});
expect(createOnePixUserDataLayout("C:\\Users\\alice", "win32").root)
  .toBe("C:\\Users\\alice\\.onepix");
expect(() => createOnePixUserDataLayout("relative", "posix")).toThrow();
expect(Object.isFrozen(createOnePixUserDataLayout("/Users/alice", "posix")))
  .toBe(true);
```

Name the protected mutation: changing `.onepix` casing, returning a mutable table, or placing a managed file outside the root must fail these assertions.

- [ ] **Step 2: Run the layout test and verify RED**

Run:

```bash
pnpm vitest run apps/desktop/test/onepix-user-data-layout.test.ts
```

Expected: FAIL because the layout module and exports do not exist.

- [ ] **Step 3: Implement the immutable layout projection**

```ts
export interface OnePixUserDataLayout {
  readonly agentRoot: string;
  readonly backupsRoot: string;
  readonly batchesRoot: string;
  readonly cacheRoot: string;
  readonly configRoot: string;
  readonly credentialsFile: string;
  readonly dataRoot: string;
  readonly mediaCacheRoot: string;
  readonly providersBackupFile: string;
  readonly providersFile: string;
  readonly root: string;
  readonly settingsBackupFile: string;
  readonly settingsFile: string;
  readonly tasksRoot: string;
  readonly workflowMappingsFile: string;
}

export type OnePixPathFlavor = "posix" | "win32";

export function createOnePixUserDataLayout(
  homeRoot: string,
  flavor: OnePixPathFlavor,
): OnePixUserDataLayout;

export function createOnePixUserDataLayoutFromRoot(
  root: string,
  flavor: OnePixPathFlavor,
): OnePixUserDataLayout;
```

Use `node:path.posix` or `node:path.win32` selected only by `flavor`, require an absolute normalized input without NUL, require the root basename to be exactly `.onepix`, build literal descendants, verify containment, clone, and deep-freeze.

- [ ] **Step 4: Write and verify the bootstrap RED tests**

Use real temporary directories. Assert that bootstrap creates `config/backups`, `data/tasks`, `data/batches`, `data/agent`, and `cache/media`; allows a canonical parent reached through an operating-system home redirect; and rejects `.onepix` when it is a file, symlink, or identity-swapped directory. On POSIX, assert root/config/data/cache modes do not grant group or other permissions.

Run:

```bash
pnpm vitest run apps/desktop/test/onepix-user-data-bootstrap.test.ts
```

Expected: FAIL because `prepareOnePixUserDataLayout` does not exist.

- [ ] **Step 5: Implement secure bootstrap and verify GREEN**

```ts
export async function prepareOnePixUserDataLayout(
  homeRoot: string,
): Promise<OnePixUserDataLayout>;
```

Canonicalize the home directory first, append `.onepix` to that canonical home, create each managed directory with mode `0o700`, and revalidate `lstat`, `realpath`, device, and inode before returning. Reject a link/reparse point at the `.onepix` boundary while allowing a redirected parent home. Do not read or probe alternate-case roots.

Run:

```bash
pnpm vitest run apps/desktop/test/onepix-user-data-layout.test.ts apps/desktop/test/onepix-user-data-bootstrap.test.ts
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 6: Commit Task 1**

```bash
git add apps/desktop/src/shared/onepix-user-data-layout.ts apps/desktop/src/main/onepix-user-data-bootstrap.ts apps/desktop/test/onepix-user-data-layout.test.ts apps/desktop/test/onepix-user-data-bootstrap.test.ts
git commit -m "feat: define onePix user data root"
```

---

### Task 2: Harden atomic configuration initialization and backups

**Files:**
- Modify: `apps/desktop/src/main/credential-service.ts`
- Modify: `apps/desktop/src/main/atomic-file-adapter.ts`
- Modify: `apps/desktop/test/atomic-file-adapter.test.ts`
- Modify: direct `AtomicFileAdapter` test doubles reported by `pnpm typecheck`

**Interfaces:**
- Extends `AtomicFileAdapter` with exclusive initialization.
- Adds an optional non-secret previous-version target used only by settings and provider JSON.
- Preserves the existing `readAtomic` and `writeAtomic` consumers.

- [ ] **Step 1: Write failing real-filesystem tests**

```ts
const file = createAtomicFileAdapter(configRoot, "settings.json", {
  previous: { fileName: "settings.json.previous", root: backupsRoot },
});
await expect(file.writeNewAtomic(bytes("first"))).resolves.toBe(true);
await expect(file.writeNewAtomic(bytes("second"))).resolves.toBe(false);
expect(await text(file.readAtomic())).toBe("first");
await file.writeAtomic(bytes("second"));
expect(await text(file.readAtomic())).toBe("second");
expect(await readFile(join(backupsRoot, "settings.json.previous"), "utf8"))
  .toBe("first");
```

Also assert target symlink/hard-link rejection, a root identity replacement between validation and rename, a failed backup write leaving the original bytes unchanged, stale temporary cleanup limited to the adapter's own transaction file, and no previous-secret file for an adapter created without `previous`.

- [ ] **Step 2: Run the test and verify RED**

```bash
pnpm vitest run apps/desktop/test/atomic-file-adapter.test.ts
```

Expected: FAIL because `writeNewAtomic` and the `previous` option do not exist.

- [ ] **Step 3: Implement the narrow adapter contract**

```ts
export interface AtomicFileAdapter {
  readAtomic(): Promise<Uint8Array | undefined>;
  writeAtomic(value: Uint8Array): Promise<void>;
  writeNewAtomic(value: Uint8Array): Promise<boolean>;
}

export interface AtomicFileAdapterOptions {
  readonly previous?: {
    readonly fileName: string;
    readonly root: string;
  };
}
```

Snapshot validated bytes into a new `Uint8Array`, bind each operation to a normal root and target identity, write and sync a same-filesystem exclusive temporary file, use an exclusive same-filesystem link for first creation, write the previous valid target through its own atomic temporary file before replacement, rename only after every precondition succeeds, and sync directories where supported. Map all raw filesystem errors to `AtomicFileError` without paths.

- [ ] **Step 4: Update exact test doubles and verify GREEN**

Only add a behaviorally accurate `writeNewAtomic` to doubles that implement the real interface. Do not add production-only test cleanup methods.

Run:

```bash
pnpm vitest run apps/desktop/test/atomic-file-adapter.test.ts apps/desktop/test/settings-service.test.ts apps/desktop/test/provider-settings-service.test.ts apps/desktop/test/provider-credential-service.test.ts
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit Task 2**

```bash
git add apps/desktop/src/main/credential-service.ts apps/desktop/src/main/atomic-file-adapter.ts apps/desktop/test/atomic-file-adapter.test.ts apps/desktop/test
git commit -m "feat: harden onePix configuration commits"
```

Before committing, inspect the staged list and remove unrelated test files; only direct interface-conformance edits belong in this commit.

---

### Task 3: Remove legacy persistence and accept only current settings

**Files:**
- Delete: `apps/desktop/src/main/provider-settings-migration.ts`
- Delete: `apps/desktop/test/provider-settings-migration.test.ts`
- Modify: `apps/desktop/src/main/provider-settings-catalog.ts`
- Modify: `apps/desktop/src/main/provider-settings-service.ts`
- Modify: `apps/desktop/src/main/settings-service.ts`
- Modify: `apps/desktop/test/provider-settings-catalog.test.ts`
- Modify: `apps/desktop/test/provider-settings-service.test.ts`
- Modify: `apps/desktop/test/settings-service.test.ts`
- Create: `apps/desktop/test/no-legacy-settings-storage.test.ts`

**Interfaces:**
- `loadProviderSettingsCatalog(value)` returns only a strict current V4 body and never a `{ changed }` migration result.
- `PersistentProviderSettingsService.create` exclusively creates an absent V4 file and never rewrites a loaded file during startup.
- `PersistentSettingsService` no longer exposes `readLegacyProviderSettings`.

- [ ] **Step 1: Write strict-current RED tests**

Assert that V1/V2/V3 provider bodies, legacy `provider_url`, legacy API-key fields, and corrupt UTF-8 are rejected with zero `writeAtomic` calls and unchanged bytes. Assert that an absent provider file uses `writeNewAtomic`, rereads when another creator wins, and never overwrites the winner. Assert that a current V4 body is loaded byte-for-byte without a startup write.

Run:

```bash
pnpm vitest run apps/desktop/test/provider-settings-catalog.test.ts apps/desktop/test/provider-settings-service.test.ts apps/desktop/test/settings-service.test.ts apps/desktop/test/no-legacy-settings-storage.test.ts
```

Expected: FAIL because migration and legacy read paths still exist and missing files use unconditional `writeAtomic`.

- [ ] **Step 2: Implement strict current schemas and exclusive initialization**

Replace migration fallback with:

```ts
export function loadProviderSettingsCatalog(
  value: unknown,
  assertProfile: ProfileAuthority = assertProfileMatchesTemplate,
): ProviderConfigSnapshotBody {
  const body = providerConfigSnapshotBodySchema.parse(value);
  return deepFreeze({
    ...body,
    profiles: body.profiles.map(assertProfile),
  });
}
```

Make provider startup use `writeNewAtomic` for the literal empty V4 body. If it returns `false`, reread and strictly parse the winning file. Remove startup rewrite-on-load and `readLegacyProviderSettings`. Keep Renderer sanitization and current strict settings behavior.

- [ ] **Step 3: Delete legacy migration production and tests**

Remove the migration module and its broad compatibility suite. Replace it with runtime tests that instantiate current services over a temporary `config/` root while placing sentinel old files elsewhere; assert the sentinel files are never opened, changed, or deleted.

- [ ] **Step 4: Verify GREEN and boundary scans**

```bash
pnpm vitest run apps/desktop/test/provider-settings-catalog.test.ts apps/desktop/test/provider-settings-service.test.ts apps/desktop/test/settings-service.test.ts apps/desktop/test/no-legacy-settings-storage.test.ts
pnpm typecheck
rg -n "migrateLegacyProviderSettings|readLegacyProviderSettings|provider-settings-migration|provider-credentials\.bin" apps/desktop/src
```

Expected: tests and typecheck PASS; `rg` prints no production match.

- [ ] **Step 5: Commit Task 3**

```bash
git add apps/desktop/src/main apps/desktop/test/provider-settings-catalog.test.ts apps/desktop/test/provider-settings-service.test.ts apps/desktop/test/settings-service.test.ts apps/desktop/test/no-legacy-settings-storage.test.ts
git commit -m "refactor: remove legacy settings storage"
```

---

### Task 4: Wire Main and Utility to the shared layout

**Files:**
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `apps/desktop/src/main/electron-utility-child.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Modify: `apps/desktop/src/utility/provider/workflow-catalog.ts`
- Modify: `apps/desktop/test/electron-utility-child.test.ts`
- Modify: `apps/desktop/test/workflow-catalog-filesystem.test.ts`
- Create: `apps/desktop/test/onepix-storage-composition.test.ts`
- Modify: affected Main/Utility tests that construct exact path dependencies

**Interfaces:**
- Main calls `prepareOnePixUserDataLayout(app.getPath("home"))` once.
- Main stores settings/providers/credentials under `layout.configRoot`.
- Main and Utility store tasks/batches/Agent/workflow mappings under `layout.dataRoot` and media workspaces under `layout.cacheRoot`.
- Utility receives `layout.root`, validates it with `createOnePixUserDataLayoutFromRoot`, and performs no `onepix` path concatenation.

- [ ] **Step 1: Write the composition RED test**

Create separate temporary `home` and Electron `userData` directories. Compose real storage services with a prepared layout, write settings and one provider snapshot, create task/batch/agent/workflow/cache sentinels, and assert every resulting path is below `<home>/.onepix` while Electron `userData` remains unchanged. Delete Electron `userData`, recompose from the same home, and assert the authoritative bytes still load.

Run:

```bash
pnpm vitest run apps/desktop/test/onepix-storage-composition.test.ts
```

Expected: FAIL because production composition still consumes Electron `userData` and duplicated `onepix` descendants.

- [ ] **Step 2: Rewire Main configuration and durable paths**

Replace:

```ts
const userDataRoot = normalize(app.getPath("userData"));
```

with one prepared layout derived from `app.getPath("home")`. Create:

```ts
const settingsFile = createAtomicFileAdapter(layout.configRoot, "settings.json", {
  previous: { root: layout.backupsRoot, fileName: "settings.json.previous" },
});
const providersFile = createAtomicFileAdapter(layout.configRoot, "providers.json", {
  previous: { root: layout.backupsRoot, fileName: "providers.json.previous" },
});
const credentialFile = createAtomicFileAdapter(layout.configRoot, "credentials.bin");
```

Initialize missing ordinary settings with canonical `{}` through
`writeNewAtomic`. Construct only the current credential service. Use
`layout.tasksRoot` and `layout.agentRoot` in Main.

- [ ] **Step 3: Rewire Utility and workflow catalog**

Rename the child argument and validation from `userDataRoot` to `onePixRoot`.
In Utility:

```ts
const layout = createOnePixUserDataLayoutFromRoot(onePixRoot, pathFlavorFor(process.platform));
const { agentRoot, batchesRoot, mediaCacheRoot, tasksRoot, workflowMappingsFile } = layout;
```

Change workflow catalog options to consume the explicit `workflowMappingsFile`
or complete immutable layout rather than recomputing `onepix/workflow-mappings.json`.

- [ ] **Step 4: Verify no authoritative `userData` persistence remains**

```bash
pnpm vitest run apps/desktop/test/onepix-storage-composition.test.ts apps/desktop/test/electron-utility-child.test.ts apps/desktop/test/workflow-catalog-filesystem.test.ts apps/desktop/test/settings-service.test.ts apps/desktop/test/provider-settings-service.test.ts apps/desktop/test/provider-credential-service.test.ts
pnpm typecheck
rg -n "join\(userDataRoot|createAtomicFileAdapter\(userDataRoot|app\.getPath\(\"userData\"\)" apps/desktop/src/main apps/desktop/src/utility
```

Expected: tests/typecheck PASS; the scan has no authoritative persistence match. Electron window/framework code may still query `userData` only when it does not store onePix state.

- [ ] **Step 5: Commit Task 4**

```bash
git add apps/desktop/src/main apps/desktop/src/utility apps/desktop/src/shared apps/desktop/test
git commit -m "feat: store onePix state under user home"
```

Inspect the staged list before committing and exclude unrelated tests.

---

### Task 5: Add an explicit root-bounded cache clear operation

**Files:**
- Create: `apps/desktop/src/main/onepix-cache-service.ts`
- Create: `apps/desktop/test/onepix-cache-service.test.ts`
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `packages/contracts/test/ipc.test.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `apps/desktop/test/ipc-handlers.test.ts`
- Modify: `apps/desktop/src/preload/api.ts`
- Modify: `apps/desktop/test/preload-api.test.ts`
- Create: `apps/desktop/src/renderer/src/features/settings/CacheSettings.tsx`
- Create: `apps/desktop/test/cache-settings.test.tsx`
- Modify: `apps/desktop/src/renderer/src/features/settings/SettingsPanel.tsx`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`

**Interfaces:**
- Adds closed IPC channels `storage:cache-status` and `storage:cache-clear`.
- Exposes `window.onePix.storage.cacheStatus()` and `clearCache()` only.
- `OnePixCacheService` reports bounded counts and invokes a Main-owned native confirmation before deletion.

- [ ] **Step 1: Write the cache-service RED tests**

Assert literal status output for a small real cache tree, cancellation with zero deletion, confirmation deleting only entries below `cache/`, and fail-closed behavior for symlink, hard-link, identity swap, oversized inventory, `config/`, and `data/` targets. The break caught is any deletion boundary wider than the verified cache root.

Run:

```bash
pnpm vitest run apps/desktop/test/onepix-cache-service.test.ts
```

Expected: FAIL because the service does not exist.

- [ ] **Step 2: Implement the Main-owned bounded service**

```ts
export interface OnePixCacheStatus {
  readonly bytes: number;
  readonly entries: number;
}

export class OnePixCacheService {
  status(): Promise<OnePixCacheStatus>;
  clear(): Promise<{ readonly cleared: boolean; readonly removed: OnePixCacheStatus }>;
}
```

Bind construction to `layout.cacheRoot`, cap traversal nodes and total counted
bytes, reject links and identity changes, obtain confirmation through an injected
Main dialog adapter, and delete children rather than the cache root itself.

- [ ] **Step 3: Write IPC/preload RED tests and implement the narrow API**

Contract requests are strict empty objects; responses contain only bounded
counts and `cleared`. Reject excess keys and ensure raw paths never cross IPC.

Run:

```bash
pnpm vitest run packages/contracts/test/ipc.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts
```

Expected before implementation: FAIL on missing channels and API. After wiring
the real service through Main dependencies: PASS.

- [ ] **Step 4: Write Renderer RED tests and add the settings control**

Assert that Settings shows cache usage, requires the native confirmation flow,
updates usage after a successful clear, and displays a sanitized failure without
paths. Do not expose a directory picker or path label.

Run:

```bash
pnpm vitest run apps/desktop/test/cache-settings.test.tsx
```

Expected before implementation: FAIL because `CacheSettings` is absent. Add the
component, localized English/Chinese copy, and integration in `SettingsPanel`,
then rerun to PASS.

- [ ] **Step 5: Run affected tests and commit Task 5**

```bash
pnpm vitest run apps/desktop/test/onepix-cache-service.test.ts packages/contracts/test/ipc.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts apps/desktop/test/cache-settings.test.tsx apps/desktop/test/renderer-app.test.tsx
pnpm typecheck
git add packages/contracts apps/desktop/src/main apps/desktop/src/preload apps/desktop/src/renderer apps/desktop/test
git commit -m "feat: add protected onePix cache cleanup"
```

---

### Task 6: Seal installer policy and protected-tree lifecycle evidence

**Files:**
- Modify: `electron-builder.yml`
- Modify: `electron-builder.release.yml`
- Create: `scripts/quality/release-hardening/protected-user-data.mjs`
- Create: `scripts/quality/release-hardening/protected-user-data.d.mts`
- Create: `tests/contract/release-hardening-protected-user-data.test.ts`
- Modify: `scripts/quality/release-hardening/lifecycle-policy.mjs`
- Modify: `scripts/quality/release-hardening/lifecycle-policy.d.mts`
- Modify: `scripts/quality/release-hardening/lifecycle.mjs`
- Modify: `tests/contract/release-hardening-lifecycle-policy.test.ts`
- Modify: `tests/integration/release-hardening-lifecycle-current.test.ts`
- Modify: `scripts/run-release-hardening-production-scan.mjs`
- Modify: `tests/contract/release-hardening-production-scan.test.ts`
- Modify: `tests/contract/release-hardening-package-config.test.ts`
- Modify: `.github/workflows/desktop-build.yml` only if its existing OS matrix does not already execute the updated lifecycle command on macOS and Windows.

**Interfaces:**
- Produces a deterministic closed protected-tree manifest with relative path,
  kind, stable mode, size, and SHA-256.
- Replaces generic lifecycle `profileRoot` terminology with `onePixRoot`.
- Makes NSIS fixed-location, per-user, and non-deleting in both ordinary and
  release package configurations.

- [ ] **Step 1: Write installer-policy RED tests**

Assert effective base and release configurations have:

```yaml
nsis:
  oneClick: false
  perMachine: false
  allowToChangeInstallationDirectory: false
  deleteAppDataOnUninstall: false
```

Run:

```bash
pnpm vitest run tests/contract/release-hardening-package-config.test.ts tests/contract/package-config.test.ts
```

Expected: FAIL because the base config lacks the policy and release currently
allows changing the install directory.

- [ ] **Step 2: Update electron-builder configurations and verify GREEN**

Move the complete `nsis` block into `electron-builder.yml`, let the release
configuration inherit it, and keep release signing/targets unchanged. Rerun the
two contract files to PASS.

- [ ] **Step 3: Write protected-manifest RED tests**

Use a literal temporary tree containing config, encrypted fixture bytes, task
data, and cache. Assert deterministic sorting and literal SHA-256 values; reject
links, unsupported kinds, path escape, mutation during read, duplicate paths,
and oversized files/tree inventories. Assert `assertProtectedUserDataUnchanged`
rejects addition, removal, content change, kind change, and stable-mode change.

Run:

```bash
pnpm vitest run tests/contract/release-hardening-protected-user-data.test.ts
```

Expected: FAIL because the module does not exist.

- [ ] **Step 4: Implement the bounded protected-tree manifest**

```js
export async function snapshotProtectedUserData(root) {
  // Return Object.freeze({ entries, schema_version: 1 }).
}

export function assertProtectedUserDataUnchanged(before, after) {
  // Strictly parse both closed manifests and compare canonical entries.
}
```

Use handle-based bounded reads, no-follow semantics where supported, pre/post
identity validation, SHA-256, normalized `/` relative paths, and deterministic
lexical ordering. Never include absolute paths or file bytes in evidence.

- [ ] **Step 5: Integrate lifecycle phases and production scan**

Seed an isolated `<home>/.onepix` tree. Snapshot it before install and compare
after install, initialized no-mutation launch, upgrade, rollback, reinstall, and
uninstall. Update lifecycle reports so every phase records protected-root
preservation without exposing paths. Make the production scan reject a package
resource or installer hook that targets `.onepix`, reject
`allowToChangeInstallationDirectory: true`, and require
`deleteAppDataOnUninstall: false`.

- [ ] **Step 6: Verify release-hardening tests and workflow authority**

```bash
pnpm vitest run tests/contract/release-hardening-protected-user-data.test.ts tests/contract/release-hardening-lifecycle-policy.test.ts tests/contract/release-hardening-production-scan.test.ts tests/contract/release-hardening-package-config.test.ts tests/integration/release-hardening-lifecycle-current.test.ts
pnpm release-hardening:workflow:check
pnpm typecheck
```

Expected: PASS. If the workflow check proves the existing matrix already runs
the lifecycle on `macos-15-intel`, `macos-15`, and `windows-2025`, do not make a
gratuitous workflow edit.

- [ ] **Step 7: Commit Task 6**

```bash
git add electron-builder.yml electron-builder.release.yml scripts/quality/release-hardening tests/contract tests/integration .github/workflows/desktop-build.yml
git commit -m "fix: preserve onePix data across installation"
```

Stage `.github/workflows/desktop-build.yml` only if Task 6 changed it.

---

### Task 7: Prove Electron `userData` independence in the Desktop flow

**Files:**
- Create: `tests/e2e/fixtures/onepix-home-electron-main.cjs`
- Create: `tests/e2e/user-data-isolation.electron.spec.ts`
- Modify: `playwright.config.ts` only if the new file is not discovered by the existing configuration.

**Interfaces:**
- The test fixture sets Electron's `home` path before dynamically importing the real built Desktop Main; it does not add a production override.
- The E2E test launches with separate test home and Electron profile roots.

- [ ] **Step 1: Write the E2E RED**

The test must:

1. build and launch the real Desktop through the fixture;
2. save a locale setting and create/update a provider profile;
3. close the app and record the `.onepix` tree manifest;
4. delete only the Electron profile directory;
5. relaunch with the same home and a fresh Electron profile;
6. assert the locale/provider identities reload from `.onepix`;
7. assert the protected manifest is unchanged by restart;
8. assert no onePix settings/provider/credential file appears in Electron
   `userData`.

Run:

```bash
pnpm build
pnpm exec playwright test tests/e2e/user-data-isolation.electron.spec.ts --workers=1
```

Expected: FAIL before the Task 4 wiring because production still uses Electron
`userData`.

- [ ] **Step 2: Implement the test-only pre-import wrapper**

```js
const { app } = require("electron");
app.setPath("home", validatedExistingHomeRoot);
await import(pathToFileURL(productionMainPath).href);
```

Validate all fixture arguments as absolute normalized paths. Keep the wrapper
under `tests/e2e/fixtures`; do not add a production environment escape hatch.

- [ ] **Step 3: Verify GREEN and lifecycle isolation**

```bash
pnpm build
pnpm exec playwright test tests/e2e/user-data-isolation.electron.spec.ts --workers=1
```

Expected: PASS with zero external connections. If Chromium cannot override its
`home` path on a supported target, stop and revise the test dependency boundary
rather than adding a production configuration switch.

- [ ] **Step 4: Commit Task 7**

```bash
git add tests/e2e/fixtures/onepix-home-electron-main.cjs tests/e2e/user-data-isolation.electron.spec.ts playwright.config.ts
git commit -m "test: verify onePix user data isolation"
```

Stage `playwright.config.ts` only if changed.

---

### Task 8: Run complete gates, audit the scope, and close review findings

**Files:**
- Create: `.superpowers/sdd/2026-08-17-onepix-user-data-and-installer/task-8-report.md` as an ignored local process artifact only.
- Modify: only files required by a reproduced Critical or Important review finding, with a new RED test first.

**Interfaces:**
- Produces final evidence; it does not introduce a new runtime API.

- [ ] **Step 1: Run focused storage and installer gates**

```bash
pnpm vitest run apps/desktop/test/onepix-user-data-layout.test.ts apps/desktop/test/onepix-user-data-bootstrap.test.ts apps/desktop/test/atomic-file-adapter.test.ts apps/desktop/test/no-legacy-settings-storage.test.ts apps/desktop/test/onepix-storage-composition.test.ts apps/desktop/test/onepix-cache-service.test.ts apps/desktop/test/cache-settings.test.tsx tests/contract/release-hardening-protected-user-data.test.ts tests/contract/release-hardening-lifecycle-policy.test.ts tests/contract/release-hardening-production-scan.test.ts tests/contract/release-hardening-package-config.test.ts tests/integration/release-hardening-lifecycle-current.test.ts
```

Expected: PASS.

- [ ] **Step 2: Run repository-wide affected gates**

```bash
pnpm typecheck
pnpm test:provider-core
pnpm test:desktop-workflows:coverage
pnpm release-hardening:scan
pnpm quality:self-contained -- --enforce
pnpm build
pnpm exec playwright test tests/e2e/user-data-isolation.electron.spec.ts tests/e2e/provider-settings.electron.spec.ts --workers=1
git diff --check
```

Expected: PASS, except a separately proven pre-existing platform-media inventory
block may be reported without weakening any assertion. Any storage, installer,
provider, or path failure is in scope and must be fixed.

- [ ] **Step 3: Audit exact boundaries**

```bash
rg -n "migrateLegacyProviderSettings|readLegacyProviderSettings|provider-settings-migration|provider-credentials\.bin|join\(userDataRoot|createAtomicFileAdapter\(userDataRoot" apps/desktop/src
rg -n "\.onePix|\.ONEPIX" apps/desktop/src scripts electron-builder.yml electron-builder.release.yml
git diff --name-only -- package.json pnpm-lock.yaml pnpm-workspace.yaml
```

Expected: no production legacy path, alternate-case root, dependency, or
workspace-manifest change.

- [ ] **Step 4: Perform scoped review and fix only reproduced findings**

Review the complete diff against every acceptance criterion in the spec. For
each Critical or Important finding: write a focused failing test, run it to
observe the expected RED, make the smallest production correction, rerun GREEN,
then rerun the affected and final gates. Stop expanding Minor findings after
the required scope is safe.

- [ ] **Step 5: Write the ignored report and make the final scoped commit**

Record exact commands, counts, environment-only blockers, audit results, and
review verdict in the ignored report. Do not stage it. Stage only reviewed
source/test/config changes, verify `git diff --cached --check`, and commit any
post-review correction with:

```bash
git commit -m "fix: close onePix data isolation review gaps"
```

Skip this commit when no post-review changes remain. Verify `git status --short`
contains no tracked changes and `git show --check` passes for every task commit.
