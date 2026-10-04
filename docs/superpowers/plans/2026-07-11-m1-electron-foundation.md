# M1 Electron Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the secure, typed, supervised Electron foundation that starts onePix's Main, Preload, Renderer, and Utility processes and is ready for the deterministic M2 core.

**Architecture:** Electron Main owns windows, security policy, safeStorage, dialogs, protocols, IPC validation, and Utility supervision. A sandboxed React Renderer can reach only a method-level Preload API defined by `@onepix/contracts`; the Utility Process owns long-running work and reports health over a structured message protocol. All Electron imports remain in the desktop app, leaving shared contracts framework-neutral.

**Tech Stack:** Electron 43.1.0, electron-vite 5.0.0, Vite 7.3.6, React 19.2.7, TypeScript 7.0.2 strict mode, Zod 4.4.3, Vitest 4.1.10, Playwright 1.61.1, electron-builder 26.15.3, Testing Library React 16.3.2, happy-dom 20.10.6, lucide-react 1.24.0, pnpm 11.7.0.

## Global Constraints

- Product identity is exactly `onePix` / `一素`; npm scope is `@onepix`, app ID is `ai.onepix.desktop`, public protocol is `onepix://`, and internal protocols are `onepix-media://` and `onepix-resource://`.
- Released Electron code must not package or invoke legacy source implementation.
- Renderer windows use `contextIsolation: true`, `sandbox: true`, and `nodeIntegration: false`.
- Preload exposes no raw `ipcRenderer`, dynamic channel, generic filesystem method, provider secret, or Electron object.
- Every IPC request, response, error, and event is validated by a strict Zod schema from `@onepix/contracts`; Main validates sender identity before handling a request.
- Main does not execute pipelines, call providers, run FFmpeg, or perform synchronous large-file I/O.
- Utility failure never closes the main window; affected work is reported as `interrupted` for the M2 task coordinator.
- The first TypeScript reference boundary remains compatible with M0 manifest schema version 1.
- Initial package targets are macOS x64, macOS arm64, and Windows x64; M1 packages are unsigned.

---

### Task 1: Desktop Workspace and Reproducible Toolchain

**Files:**
- Modify: `package.json`
- Modify: `pnpm-lock.yaml`
- Create: `apps/desktop/package.json`
- Create: `apps/desktop/tsconfig.json`
- Create: `apps/desktop/electron.vite.config.ts`
- Create: `apps/desktop/src/renderer/index.html`
- Create: `tests/unit/toolchain-config.test.ts`

**Interfaces:**
- Consumes: root pnpm workspace and TypeScript strict configuration.
- Produces: `@onepix/desktop` scripts `dev`, `build`, `preview`, and `package`; electron-vite entries for `src/main/index.ts`, `src/preload/index.ts`, `src/utility/index.ts`, and `src/renderer/index.html`.

- [x] **Step 1: Write the failing toolchain configuration test**

Assert that the desktop package is private, declares `main: out/main/index.js`, pins React runtime dependencies, and exposes all four build entries. Parse JSON and import `electron.vite.config.ts`; do not assert configuration by text search.

```ts
expect(desktopPackage.dependencies).toMatchObject({ react: "19.2.7", "react-dom": "19.2.7" });
expect(Object.keys(config.main.build.rollupOptions.input)).toEqual(["index"]);
expect(Object.keys(config.preload.build.rollupOptions.input)).toEqual(["index"]);
```

- [x] **Step 2: Run the test and prove the desktop workspace is absent**

Run: `pnpm vitest run tests/unit/toolchain-config.test.ts`

Expected: FAIL because `apps/desktop/package.json` and the electron-vite configuration do not exist.

- [x] **Step 3: Install exact dependencies and add the four-entry configuration**

Run:

```bash
pnpm add -Dw electron@43.1.0 electron-vite@5.0.0 @vitejs/plugin-react@5.2.0 \
  @playwright/test@1.61.1 electron-builder@26.15.3 vite@7.3.6 \
  @types/react@19.2.17 @types/react-dom@19.2.3 \
  @testing-library/react@16.3.2 @testing-library/user-event@14.6.1 \
  happy-dom@20.10.6 yaml@2.9.0
pnpm --filter @onepix/desktop add react@19.2.7 react-dom@19.2.7 lucide-react@1.24.0 \
  @onepix/contracts@workspace:*
```

Configure `main`, `preload`, and `renderer` with separate electron-vite blocks. Configure Utility as a second Main Rollup input so its Node entry is emitted to `out/main/utility.js` without Renderer polyfills.

- [x] **Step 4: Verify strict compilation and configuration tests**

Run: `pnpm typecheck && pnpm vitest run tests/unit/toolchain-config.test.ts`

Expected: PASS with no TypeScript diagnostic and one passing configuration test file.

- [x] **Step 5: Commit Task 1**

```bash
git add package.json pnpm-lock.yaml apps/desktop tests/unit/toolchain-config.test.ts
git commit -m "build: add Electron desktop toolchain"
```

---

### Task 2: Versioned IPC and Utility Contracts

**Files:**
- Create: `packages/contracts/src/ipc.ts`
- Create: `packages/contracts/src/utility.ts`
- Modify: `packages/contracts/src/index.ts`
- Create: `packages/contracts/test/ipc.test.ts`
- Create: `tests/contract/ipc.contract.test.ts`

**Interfaces:**
- Consumes: Zod and the existing legacy-compatible `ProgressEvent` schema.
- Produces: `ipcChannels`, `ipcContract`, `IpcRequest<C>`, `IpcResponse<C>`, `UtilityCommand`, `UtilityEvent`, `utilityCommandSchema`, and `utilityEventSchema`.

- [x] **Step 1: Write failing strict-schema and channel-closure tests**

Cover these fixed channels:

```ts
export const ipcChannels = {
  dialogSelectFiles: "dialog:select-files",
  healthGet: "health:get",
  settingsGet: "settings:get",
  settingsUpdate: "settings:update",
  taskCancel: "task:cancel",
  taskResume: "task:resume",
  taskStart: "task:start",
  taskSubscribe: "task:subscribe",
} as const;
```

Assert unknown request keys fail, responses are discriminated as `{ ok: true, value } | { ok: false, error }`, task IDs are lower-case onePix IDs, and no contract key accepts an arbitrary channel string.

- [x] **Step 2: Run tests and confirm imports fail**

Run: `pnpm vitest run packages/contracts/test/ipc.test.ts tests/contract/ipc.contract.test.ts`

Expected: FAIL because IPC and Utility schemas are absent.

- [x] **Step 3: Implement schemas and inferred TypeScript types once**

Use a contract descriptor with `request`, `response`, and optional `event` schemas. Minimum task start input is a versioned envelope whose payload remains opaque until M2:

```ts
const taskStartRequestSchema = z.object({
  schema_version: z.literal(1),
  input: z.record(z.string(), z.json()),
}).strict();
```

Utility commands are `health.check`, `task.cancel`, `task.resume`, `task.start`, and `utility.shutdown`. Utility events are `health.ready`, `health.pong`, `task.event`, `task.interrupted`, and `utility.error`; every message has `schema_version: 1`, `request_id`, and an ISO timestamp.

- [x] **Step 4: Verify contract tests and package exports**

Run: `pnpm typecheck && pnpm vitest run packages/contracts/test/ipc.test.ts tests/contract/ipc.contract.test.ts`

Expected: PASS; malformed schemas and unknown channels remain rejected.

- [x] **Step 5: Commit Task 2**

```bash
git add packages/contracts tests/contract/ipc.contract.test.ts
git commit -m "feat: define typed desktop IPC contracts"
```

---

### Task 3: Structured Logging, Utility Runtime, and Crash Supervisor

**Files:**
- Create: `apps/desktop/src/shared/logging.ts`
- Create: `apps/desktop/src/utility/runtime.ts`
- Create: `apps/desktop/src/utility/index.ts`
- Create: `apps/desktop/src/main/utility-supervisor.ts`
- Create: `apps/desktop/test/logging.test.ts`
- Create: `apps/desktop/test/utility-runtime.test.ts`
- Create: `apps/desktop/test/utility-supervisor.test.ts`

**Interfaces:**
- Consumes: `UtilityCommand` and `UtilityEvent` schemas.
- Produces: `createLogger(sink, context)`, `createUtilityRuntime(port, clock)`, and `UtilitySupervisor` with `start()`, `request()`, `shutdown()`, `state`, and `subscribe()`.

- [x] **Step 1: Write failing runtime and supervision tests with fakes**

Test JSON log records with `timestamp`, `level`, `process`, `event`, and redacted `data`. Test `health.check -> health.pong`. Test that malformed parent messages produce `utility.error`. Use a fake child process to prove an unexpected exit sets state `crashed`, publishes one `task.interrupted` event per active request, schedules a bounded restart, and never calls a window-close callback.

- [x] **Step 2: Run tests and observe missing implementations**

Run: `pnpm vitest run apps/desktop/test/logging.test.ts apps/desktop/test/utility-runtime.test.ts apps/desktop/test/utility-supervisor.test.ts`

Expected: FAIL on missing modules.

- [x] **Step 3: Implement transport-neutral runtime and injected supervisor adapters**

Define narrow adapters so tests do not start Electron:

```ts
export interface UtilityPort {
  postMessage(message: UtilityEvent): void;
  onMessage(listener: (value: unknown) => void): () => void;
}

export interface UtilityChild {
  postMessage(message: UtilityCommand): void;
  onExit(listener: (code: number | null) => void): () => void;
  kill(): void;
}
```

Supervisor restart policy is one immediate restart followed by exponential delays capped at 30 seconds; five crashes in 60 seconds enter `failed` until an explicit `start()`.

- [x] **Step 4: Run tests and strict typecheck**

Run: `pnpm typecheck && pnpm vitest run apps/desktop/test/logging.test.ts apps/desktop/test/utility-runtime.test.ts apps/desktop/test/utility-supervisor.test.ts`

Expected: PASS; fake crash leaves the synthetic main window alive.

- [x] **Step 5: Commit Task 3**

```bash
git add apps/desktop/src/shared apps/desktop/src/utility apps/desktop/src/main/utility-supervisor.ts apps/desktop/test
git commit -m "feat: supervise the desktop utility process"
```

---

### Task 4: Main Security Policy and Platform Services

**Files:**
- Create: `apps/desktop/src/main/security-policy.ts`
- Create: `apps/desktop/src/main/create-main-window.ts`
- Create: `apps/desktop/src/main/sender-policy.ts`
- Create: `apps/desktop/src/main/credential-service.ts`
- Create: `apps/desktop/src/main/dialog-service.ts`
- Create: `apps/desktop/src/main/ipc-handlers.ts`
- Create: `apps/desktop/test/security-policy.test.ts`
- Create: `apps/desktop/test/sender-policy.test.ts`
- Create: `apps/desktop/test/credential-service.test.ts`

**Interfaces:**
- Consumes: fixed IPC contract descriptors and Electron adapters.
- Produces: `secureWebPreferences`, `installSessionPolicy(session)`, `isTrustedSender(frame, appOrigin)`, `CredentialService`, `DialogService`, and `registerIpcHandlers(dependencies)`.

- [x] **Step 1: Write failing security and platform-service tests**

Assert exactly:

```ts
expect(secureWebPreferences).toMatchObject({
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  webSecurity: true,
});
```

Reject `file:`, non-onePix navigation, popups, untrusted permission requests, wrong sender process/frame, path traversal, and calls before Utility health. Credential tests use injected `safeStorage` and atomic-file adapters; plaintext must never reach persisted bytes or logs. Dialog tests return only canonical paths selected by Electron.

- [x] **Step 2: Run tests and confirm security modules are absent**

Run: `pnpm vitest run apps/desktop/test/security-policy.test.ts apps/desktop/test/sender-policy.test.ts apps/desktop/test/credential-service.test.ts`

Expected: FAIL on missing modules.

- [x] **Step 3: Implement deny-by-default policies and validated handlers**

Use CSP:

```text
default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline';
img-src 'self' onepix-media: onepix-resource: data:; media-src 'self' onepix-media:;
connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'
```

IPC registration iterates `ipcContract`, validates request before dispatch, verifies sender, validates the response before returning, and maps exceptions to versioned error codes without leaking secrets or paths.

- [x] **Step 4: Verify security tests and all IPC contracts**

Run: `pnpm typecheck && pnpm vitest run apps/desktop/test tests/contract/ipc.contract.test.ts`

Expected: PASS with no Electron object exposed by a returned service value.

- [x] **Step 5: Commit Task 4**

```bash
git add apps/desktop/src/main apps/desktop/test
git commit -m "feat: enforce Electron main security policy"
```

---

### Task 5: Method-Level Preload API

**Files:**
- Create: `apps/desktop/src/preload/api.ts`
- Create: `apps/desktop/src/preload/index.ts`
- Create: `apps/desktop/src/preload/global.d.ts`
- Create: `apps/desktop/test/preload-api.test.ts`
- Modify: `tests/contract/ipc.contract.test.ts`

**Interfaces:**
- Consumes: `ipcChannels`, request/response types, and an injected `IpcRendererPort`.
- Produces: `createOnePixApi(port): OnePixApi` and `window.onePix` containing only `health`, `task`, `settings`, and `dialog` method groups.

- [x] **Step 1: Write failing API-shape and unsubscribe tests**

Assert exact top-level keys, exact method-to-channel mapping, schema validation before invoke, response validation after invoke, and subscription cleanup. Assert `window.onePix` has no `invoke`, `send`, `on`, `ipcRenderer`, `fs`, `shell`, or generic path method.

- [x] **Step 2: Run tests and confirm Preload is absent**

Run: `pnpm vitest run apps/desktop/test/preload-api.test.ts tests/contract/ipc.contract.test.ts`

Expected: FAIL on missing Preload module.

- [x] **Step 3: Implement API factory and contextBridge entry**

`index.ts` performs only:

```ts
contextBridge.exposeInMainWorld("onePix", createOnePixApi(electronIpcPort));
```

The adapter wraps `ipcRenderer.invoke` and event listeners privately. Subscription methods return an idempotent `() => void` and never expose Electron events to Renderer callbacks.

- [x] **Step 4: Run tests and strict typecheck**

Run: `pnpm typecheck && pnpm vitest run apps/desktop/test/preload-api.test.ts tests/contract/ipc.contract.test.ts`

Expected: PASS; global declaration matches the API factory return type.

- [x] **Step 5: Commit Task 5**

```bash
git add apps/desktop/src/preload apps/desktop/test/preload-api.test.ts tests/contract/ipc.contract.test.ts
git commit -m "feat: expose the onePix preload API"
```

---

### Task 6: Functional Renderer Workbench

**Files:**
- Create: `apps/desktop/src/renderer/src/main.tsx`
- Create: `apps/desktop/src/renderer/src/App.tsx`
- Create: `apps/desktop/src/renderer/src/app.css`
- Create: `apps/desktop/src/renderer/src/features/system/SystemStatus.tsx`
- Create: `apps/desktop/src/renderer/src/features/tasks/TaskWorkspace.tsx`
- Create: `apps/desktop/src/renderer/src/features/settings/SettingsPanel.tsx`
- Create: `apps/desktop/test/renderer-app.test.tsx`

**Interfaces:**
- Consumes: `window.onePix` only.
- Produces: the first-screen onePix workbench with Utility status, task activity, file selection, and credential/settings controls.

- [x] **Step 1: Write failing Renderer behavior tests**

Test loading/ready/failed Utility states, start/cancel button enablement, task-event rendering, settings save errors, selected-file display, and removal of subscriptions on unmount. Fail the test if `globalThis.process`, `require`, or Electron APIs are read.

- [x] **Step 2: Run tests and confirm React workbench is absent**

Run: `pnpm vitest run apps/desktop/test/renderer-app.test.tsx`

Expected: FAIL on missing Renderer entry and components.

- [x] **Step 3: Implement the compact operational UI**

Use a restrained neutral palette with distinct green health, blue action, amber warning, and red error states. Use lucide icons for navigation, settings, file selection, cancel, retry, and status; icon-only controls have tooltips. Use full-width unframed workspace bands, cards only for repeated tasks, maximum 8px radius, stable control dimensions, no gradients, no decorative blobs, no marketing hero, and no feature-instruction copy.

- [x] **Step 4: Verify Renderer tests, responsive layout, and text containment**

Run: `pnpm typecheck && pnpm vitest run apps/desktop/test/renderer-app.test.tsx`

Expected: PASS at compact and wide test viewports with no overflow assertions.

- [x] **Step 5: Commit Task 6**

```bash
git add apps/desktop/src/renderer apps/desktop/test/renderer-app.test.tsx
git commit -m "feat: add the onePix desktop workbench"
```

---

### Task 7: Four-Process Wiring and Electron E2E

**Files:**
- Create: `apps/desktop/src/main/index.ts`
- Create: `apps/desktop/src/main/electron-utility-child.ts`
- Create: `apps/desktop/src/main/protocols.ts`
- Create: `playwright.config.ts`
- Create: `tests/e2e/app-launch.electron.spec.ts`
- Modify: `package.json`
- Modify: `apps/desktop/package.json`

**Interfaces:**
- Consumes: Main security/services, Preload bundle, Renderer bundle, Utility runtime, and Electron's `utilityProcess.fork`.
- Produces: a launchable onePix desktop app and an E2E fixture that returns `ElectronApplication` plus the primary `Page`.

- [x] **Step 1: Write failing launch, sandbox, and crash-survival E2E tests**

Launch built Electron with an isolated user-data directory. Assert title and product identity, `window.onePix` exists, `process` and `require` are undefined, CSP is present, Utility reaches healthy, navigation to `https://fixture.invalid` is blocked, and a test-mode Utility crash changes status to interrupted/restarting while the same main window remains open.

- [x] **Step 2: Build and run E2E to prove entries are not wired**

Run: `pnpm build && pnpm playwright test tests/e2e/app-launch.electron.spec.ts`

Expected: FAIL because the Electron main entry does not exist.

- [x] **Step 3: Wire lifecycle, custom protocols, and Utility fork**

Register privileged `onepix-media` and `onepix-resource` schemes before app ready. Restrict protocol resolution to injected canonical roots and reject traversal. Start Utility after `app.whenReady()`, wait for `health.ready`, then register IPC and show the window. On `before-quit`, unsubscribe handlers and request graceful Utility shutdown before a bounded kill timeout.

- [x] **Step 4: Run E2E, contract tests, and canvas-free visual screenshots**

Run:

```bash
pnpm build
pnpm playwright test tests/e2e/app-launch.electron.spec.ts
pnpm vitest run tests/contract/ipc.contract.test.ts apps/desktop/test
```

Expected: PASS; screenshots at 1280x800 and 390x844 show no overlap, clipping, or blank workbench.

- [x] **Step 5: Commit Task 7**

```bash
git add apps/desktop/src/main playwright.config.ts tests/e2e package.json apps/desktop/package.json
git commit -m "feat: launch the supervised Electron desktop"
```

---

### Task 8: Packaging Matrix and M1 Gate

**Files:**
- Create: `electron-builder.yml`
- Create: `scripts/verify-package.mjs`
- Create: `.github/workflows/desktop-build.yml`
- Create: `tests/contract/package-config.test.ts`
- Modify: `package.json`
- Modify: `README.md`

**Interfaces:**
- Consumes: built desktop outputs and exact product identity.
- Produces: unsigned macOS x64, macOS arm64, and Windows x64 package scripts; CI artifacts; package inspection and launch-smoke evidence.

- [x] **Step 1: Write failing package identity and target tests**

Parse `electron-builder.yml` and assert app ID, product name, `asar: true`, no legacy source implementation paths, explicit mac `x64/arm64`, explicit Windows `x64`, and inclusion of only Electron build output plus required resources. Test `verify-package.mjs` against a fixture tree containing a forbidden `.py` file and expect failure.

- [x] **Step 2: Run tests and confirm packaging configuration is absent**

Run: `pnpm vitest run tests/contract/package-config.test.ts`

Expected: FAIL because builder config and verifier do not exist.

- [x] **Step 3: Implement builder configuration, package verifier, and CI matrix**

Before choosing GitHub runner labels, verify current labels against official GitHub-hosted runner documentation. The matrix must execute native launch smoke for macOS x64, macOS arm64, and Windows x64 rather than treating cross-packaging alone as startup evidence. Each job installs with `pnpm install --frozen-lockfile`, runs `pnpm check`, builds, packages one target, runs the package verifier, launches the unpacked app, and uploads logs plus artifacts.

- [x] **Step 4: Run the locally available M1 gate**

Run:

```bash
pnpm check
pnpm build
pnpm playwright test tests/e2e/app-launch.electron.spec.ts
pnpm package:current
node scripts/verify-package.mjs release
git status --short
```

Expected: all commands exit 0; the current-architecture app launches, Renderer has no Node global, Utility crash does not close the window, IPC contracts pass, package contains no legacy source implementation, and no runtime output is untracked.

- [x] **Step 5: Commit Task 8**

```bash
git add electron-builder.yml scripts/verify-package.mjs .github/workflows/desktop-build.yml tests/contract/package-config.test.ts package.json README.md
git commit -m "build: package the onePix desktop foundation"
```

---

## M1 Completion Audit

- [x] Main, Preload, Renderer, and Utility entries build and start.
- [x] `contextIsolation`, sandboxing, Node isolation, CSP, navigation, permission, sender, protocol, and path policies have unit and E2E evidence.
- [x] All IPC and Utility messages use strict versioned schemas and fixed channels.
- [x] `safeStorage` persists no plaintext credential.
- [x] Utility crash supervision keeps the primary window alive and emits interrupted state.
- [x] Structured logs contain process context and no secrets.
- [x] Current-architecture package passes local launch smoke.
- [ ] CI provides native launch and package evidence for macOS x64, macOS arm64, and Windows x64.
- [ ] Packaged artifacts contain no legacy-source runtime, source, or invocation.
- [x] `pnpm check`, Electron E2E, package contract tests, and package verifier pass from a clean checkout.
