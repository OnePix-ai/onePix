# M8 Release Hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the clean M7 desktop candidate into a deterministic, installable, updateable, recoverable release candidate with locally reproducible evidence and deferred protected signing for macOS x64/ARM64 and Windows x64.

**Architecture:** Add a pure `@onepix/release` policy package, keep `electron-updater` and installer authority in Electron Main, expose one closed update capability through Preload, and drive packaging, lifecycle, recovery, performance, and trusted evidence from candidate-bound scripts. Local development produces unsigned simulation evidence; one final protected workflow builds each distributable target once and reuses those bytes for verification and publication.

**Tech Stack:** TypeScript 7, Node.js 24, pnpm 11, Zod, Vitest, Playwright, Electron 43, electron-vite 5, electron-builder 26.15.3, electron-updater 6.8.9, CycloneDX 1.6 JSON, GitHub Actions, macOS codesign/notarytool/stapler, Windows Authenticode/NSIS.

## Global Constraints

- Work on `codex/m2-deterministic-core`; do not push or dispatch remote CI during Tasks 1-17.
- Begin every behavioral task with a failing focused test and record the expected failure before implementation.
- Keep `pnpm-workspace.yaml` `allowBuilds` exactly `electron`, `electron-winstaller`, and `esbuild`.
- Do not add legacy source implementation, updater authority, feed URLs, paths, credentials, generic IPC, or installer handles to Renderer or the production package.
- Do not add another user-facing `BrowserWindow`, modal, wizard, or nested settings card.
- Use immutable fixtures, loopback-only servers, synthetic credentials, and isolated profile roots. Never read the developer's real profile or keychain.
- Every evidence writer uses canonical JSON, atomic rename, candidate binding, and file mode `0600`.
- Preserve all M0-M7 gates. M8 local completion is `LOCAL_PASS / TRUSTED_DEFERRED`; trusted completion waits for the final consolidated workflow after M9.
- Commit after each task only when its focused checks pass. Do not combine unrelated cleanup.

---

## Task 1: Add The Pure Release Contract Package

**Files:**

- Create: `packages/release/package.json`
- Create: `packages/release/src/identity.ts`
- Create: `packages/release/src/artifact.ts`
- Create: `packages/release/src/budgets.ts`
- Create: `packages/release/src/evidence.ts`
- Create: `packages/release/src/index.ts`
- Create: `packages/release/test/identity.test.ts`
- Create: `packages/release/test/artifact.test.ts`
- Create: `packages/release/test/budgets.test.ts`
- Create: `packages/release/test/evidence.test.ts`
- Modify: `package.json`

- [ ] Write failing tests for exact SemVer/channel rules, lowercase 40-character SHA validation, canonical candidate identity, confined repository-relative artifact paths, sorted artifact entries, and local/trusted evidence states.
- [ ] Run `pnpm vitest run packages/release/test`; expect failure because `@onepix/release` does not exist.
- [ ] Add `@onepix/release` with only `zod` as a runtime dependency and root `workspace:*` linkage.
- [ ] Implement these public contracts:

```ts
export type ReleaseChannel = "rc" | "stable";

export interface ReleaseCandidateManifestV1 {
  readonly candidate_sha: string;
  readonly channel: ReleaseChannel;
  readonly created_at: string;
  readonly schema_version: 1;
  readonly version: string;
}

export interface ReleaseArtifactV1 {
  readonly bytes: number;
  readonly path: string;
  readonly sha256: string;
  readonly signature: SignatureObservationV1;
}

export interface ReleaseArtifactManifestV1 {
  readonly artifacts: readonly ReleaseArtifactV1[];
  readonly candidate_sha: string;
  readonly channel: ReleaseChannel;
  readonly inventory_sha256: string;
  readonly runtime_target: "darwin-x64" | "darwin-arm64" | "win32-x64";
  readonly schema_version: 1;
  readonly update_metadata_sha256: string;
  readonly version: string;
}
```

- [ ] Implement candidate identity as SHA-256 over canonical JSON containing only `schema_version`, `candidate_sha`, `channel`, and `version`; `created_at` must not change the digest.
- [ ] Implement pure budget evaluators for package bytes, paired p95 ratios, startup observations, and long-run deltas using integer bytes and monotonic milliseconds.
- [ ] Run `pnpm vitest run packages/release/test && pnpm typecheck`; expect all pass.
- [ ] Commit with `git commit -m "feat: add release policy contracts"`.

## Task 2: Seal Version, Channel, And Candidate Identity

**Files:**

- Create: `scripts/release/version.mjs`
- Create: `scripts/release/candidate.mjs`
- Create: `scripts/release/canonical-json.mjs`
- Create: `tests/contract/release-version.test.ts`
- Create: `tests/contract/release-candidate.test.ts`
- Modify: `package.json`
- Modify: `apps/desktop/package.json`

- [ ] Write failing contract tests for root/desktop version equality, `rc` prerelease syntax, stable versions without prerelease identifiers, exact `v<version>` tag binding, dirty-worktree rejection, and deterministic manifest bytes.
- [ ] Run `pnpm vitest run tests/contract/release-version.test.ts tests/contract/release-candidate.test.ts`; expect missing-script failures.
- [ ] Implement `pnpm release:version -- <version> <channel> --check|--write`. The write path must parse JSON, validate both files first, change only the two `version` fields, use temporary files plus rename, and refuse a dirty worktree.
- [ ] Implement `pnpm release:candidate -- --channel <channel> --output <path>` to require a clean committed HEAD, verify tag identity when `RELEASE_REQUIRE_TAG=1`, and write canonical mode-0600 JSON.
- [ ] Keep `0.1.0`/`stable` as the local default; do not synthesize versions from dates, branches, tags, or the network.
- [ ] Run the focused tests and `pnpm release:version -- 0.1.0 stable --check`.
- [ ] Commit with `git commit -m "feat: seal release candidate identity"`, then run `pnpm release:candidate -- --channel stable --output test-results/m8/candidate.json` against the clean committed HEAD.
- [ ] Verify `stat -f '%Lp' test-results/m8/candidate.json` prints `600`, validate it with `ReleaseCandidateManifestV1`, then remove only this generated ignored result through the script's cleanup path.

## Task 3: Generate Deterministic Supply-Chain And Notice Artifacts

**Files:**

- Create: `scripts/release/supply-chain.mjs`
- Create: `scripts/release/supply-chain-policy.mjs`
- Create: `resources/third-party/release/third-party.cdx.json`
- Create: `resources/third-party/release/THIRD_PARTY_NOTICES.md`
- Create: `tests/contract/m8-supply-chain.test.ts`
- Modify: `electron-builder.yml`
- Modify: `package.json`

- [ ] Write failing tests that inject duplicate package identities, missing SPDX licenses, missing lockfile integrity, mutable Git references, absent FFmpeg/ws/font evidence, and nondeterministic ordering.
- [ ] Run `pnpm vitest run tests/contract/m8-supply-chain.test.ts`; expect missing generator failures.
- [ ] Parse `pnpm-lock.yaml` with `yaml`, workspace manifests with JSON, and existing FFmpeg/ws/font/template provenance through structured APIs.
- [ ] Generate CycloneDX 1.6 JSON with stable component keys and ordering. Include workspace packages, production dependencies, Electron, FFmpeg, fonts, templates, and bundled ws runtime.
- [ ] Generate reviewed notices from the same normalized inventory; reject `UNKNOWN`, `NOASSERTION`, contradictory license declarations, mutable source refs, and binary inputs without reviewed provenance.
- [ ] Add `supply-chain:check` and `supply-chain:update`; update requires `--accept-reviewed-output`, while check regenerates in memory and byte-compares checked-in artifacts.
- [ ] Package the two release artifacts under `licenses/` without removing existing font, FFmpeg, or ws notices.
- [ ] Run `pnpm supply-chain:update -- --accept-reviewed-output`, inspect the diff, then run `pnpm supply-chain:check` twice and confirm zero diff.
- [ ] Run `pnpm vitest run tests/contract/m8-supply-chain.test.ts && pnpm typecheck`.
- [ ] Commit with `git commit -m "feat: seal release supply chain inventory"`.

## Task 4: Split Local And Protected Package Configuration

**Files:**

- Create: `electron-builder.release.yml`
- Create: `build/entitlements.mac.plist`
- Create: `scripts/release/package-policy.mjs`
- Create: `scripts/release/artifact-manifest.mjs`
- Create: `tests/contract/m8-package-config.test.ts`
- Create: `tests/contract/m8-artifact-manifest.test.ts`
- Modify: `apps/desktop/package.json`
- Modify: `package.json`
- Modify: `scripts/verify-package.mjs`
- Modify: `scripts/verify-package.runtime.mjs`

- [ ] Write failing tests for unsigned local config, protected release config, exact three targets, hardened runtime, fixed `OnePix-ai/onePix` provider identity, confined artifact paths, deterministic artifact ordering, and package-size ceilings.
- [ ] Assert that local packaging rejects release signing variables and release packaging rejects absent protected credentials before electron-builder starts.
- [ ] Run the two focused tests; expect missing release config/policy failures.
- [ ] Keep `electron-builder.yml` unsigned with `mac.identity: null`. Make `electron-builder.release.yml` extend it and add only DMG/ZIP, NSIS/update metadata, hardened runtime, entitlements, fixed provider identity, and release hooks.
- [ ] Add exact scripts `package:release:mac:x64`, `package:release:mac:arm64`, and `package:release:win:x64`; each requires `RELEASE_CANDIDATE_MANIFEST`, `RELEASE_PROTECTED=1`, and the target's credential preflight.
- [ ] Build `ReleaseArtifactManifestV1` from files already present in the target release root; never invoke a build from the manifest writer.
- [ ] Replace the package verifier's hardcoded `0.1.0` with the validated sealed package/release identity and extend the closed Preload key check only when Task 6 adds `updates`.
- [ ] Enforce: app.asar 8 MiB, installed app 600 MiB, DMG/ZIP/NSIS 400 MiB, and update metadata 256 KiB.
- [ ] Run focused tests, `pnpm supply-chain:check`, and `pnpm package:current`; expect the unsigned current-host package and native smoke to pass.
- [ ] Commit with `git commit -m "feat: define protected release packaging"`.

## Task 5: Add Signing, Notarization, And Redacted Verification Adapters

**Files:**

- Create: `scripts/release/release-environment.mjs`
- Create: `scripts/release/verify-macos-signature.mjs`
- Create: `scripts/release/verify-windows-signature.ps1`
- Create: `scripts/release/verify-target.mjs`
- Create: `tests/contract/m8-signing-policy.test.ts`
- Create: `tests/contract/m8-release-environment.test.ts`
- Modify: `electron-builder.release.yml`
- Modify: `package.json`

- [ ] Write failing injection tests for missing credentials, wrong Team ID/subject/thumbprint, untrusted tool output, secret/path leakage, unsigned publication, wrong architecture, missing staple, and mismatched DMG/ZIP app identity.
- [ ] Run focused tests; expect missing adapters.
- [ ] Accept Apple API-key notarization only through `APPLE_API_KEY`, `APPLE_API_KEY_ID`, and `APPLE_API_ISSUER`; accept Windows signing through CI-only electron-builder certificate variables. Never print values.
- [ ] Normalize observations into public fields only: target, architecture, public certificate identity, Team ID or public thumbprint, hardened-runtime flag, entitlements digest, notarization/staple status, artifact digest, timestamp, and pass/fail.
- [ ] Execute platform tools with argv arrays, bounded timeouts, redacted environment, and exact exit-code checks. Unsupported current-host verification must report `TRUSTED_DEFERRED`, never pass.
- [ ] Verify macOS using `codesign`, `spctl`, and `stapler`; verify Windows using `Get-AuthenticodeSignature` and PE architecture.
- [ ] Run focused tests plus `pnpm release:environment -- --mode local`; confirm local mode rejects injected release credentials and emits no values.
- [ ] Commit with `git commit -m "feat: verify protected release signatures"`.

## Task 6: Define The Closed Update Contract And Preload Capability

**Files:**

- Create: `packages/contracts/src/update.ts`
- Create: `packages/contracts/test/update.test.ts`
- Create: `apps/desktop/src/preload/update-api.ts`
- Create: `apps/desktop/test/preload-update-api.test.ts`
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `packages/contracts/src/index.ts`
- Modify: `apps/desktop/src/preload/api.ts`
- Modify: `apps/desktop/src/preload/index.ts`
- Modify: `apps/desktop/src/preload/global.d.ts`
- Modify: `apps/desktop/src/preload/ipc-renderer-port.ts`
- Modify: `scripts/verify-package.runtime.mjs`

- [ ] Write failing tests for the exact status union, six closed error codes, invalid progress/version payloads, sender-safe channels, singleton subscription cleanup, and exact five-method public surface.
- [ ] Run `pnpm vitest run packages/contracts/test/update.test.ts apps/desktop/test/preload-update-api.test.ts`; expect missing schema/API failures.
- [ ] Define `UpdateStatusV1` with states `idle`, `checking`, `not_available`, `available`, `downloading`, `ready`, `deferred`, and `error`; error codes are exactly `NETWORK`, `INTEGRITY`, `SIGNATURE`, `CHANNEL`, `STATE`, and `UNAVAILABLE`.
- [ ] Add IPC channels for `updates:get`, `updates:check`, `updates:download`, `updates:restart-and-install`, and `updates:status`; parse every request and response.
- [ ] Expose exactly:

```ts
interface UpdatesApi {
  get(): Promise<UpdateStatusV1>;
  check(): Promise<UpdateStatusV1>;
  download(): Promise<UpdateStatusV1>;
  restartAndInstall(): Promise<UpdateStatusV1>;
  subscribe(listener: (status: UpdateStatusV1) => void): () => void;
}
```

- [ ] Ensure only one update subscription per Renderer sender and release it on unsubscribe, navigation, or destruction. Do not expose URLs, paths, headers, response bodies, native errors, or generic send/invoke.
- [ ] Update the package verifier's expected API keys to add only `updates`.
- [ ] Run focused tests, `pnpm typecheck`, and the existing Preload/API boundary tests.
- [ ] Commit with `git commit -m "feat: expose closed desktop update capability"`.

## Task 7: Implement Workflow Activity Gating And Update Policy

**Files:**

- Create: `apps/desktop/src/main/workflow-activity-gate.ts`
- Create: `apps/desktop/src/main/update-coordinator.ts`
- Create: `apps/desktop/test/workflow-activity-gate.test.ts`
- Create: `apps/desktop/test/update-coordinator.test.ts`

- [ ] Write failing tests for active Standard/advanced tasks, active Batches, duplicate terminal events, activity recovery after Utility restart, idempotent check/download, channel mismatch, illegal state transitions, sanitized failures, and deferred install.
- [ ] Run the two focused tests; expect missing implementations.
- [ ] Define Main-only ports:

```ts
interface ActivityGate { isActive(): boolean }

interface UpdateAdapter {
  check(): Promise<AdapterUpdateObservation>;
  download(version: string): Promise<void>;
  install(): Promise<never>;
  subscribe(listener: (event: AdapterUpdateEvent) => void): () => void;
  dispose(): Promise<void>;
}
```

- [ ] Make `WorkflowActivityGate` subscribe to Utility task/Batch lifecycle independently of Renderer subscriptions and track identities until one terminal observation. Reset stale in-memory ownership when Utility restarts and reconcile persisted unfinished work before reporting inactive.
- [ ] Make `UpdateCoordinator` the single update state machine. Check/download are idempotent per generation; install requires `ready`, explicit invocation, matching channel/version, valid checksum/signature observation, and `activity.isActive() === false`.
- [ ] Map raw adapter errors to the six closed codes and private structured logs. Never include raw messages in Renderer state.
- [ ] Run focused tests plus Utility lifecycle/restart tests and `pnpm typecheck`.
- [ ] Commit with `git commit -m "feat: coordinate safe desktop updates"`.

## Task 8: Integrate electron-updater In Main Only

**Files:**

- Create: `apps/desktop/src/main/electron-update-adapter.ts`
- Create: `apps/desktop/src/main/disabled-update-adapter.ts`
- Create: `apps/desktop/test/electron-update-adapter.test.ts`
- Create: `apps/desktop/test/update-ipc.test.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `apps/desktop/electron.vite.config.ts`
- Modify: `apps/desktop/package.json`
- Modify: `pnpm-lock.yaml`

- [ ] Add failing tests proving `electron-updater` is imported only by the Main adapter, disabled/dev/fixture modes perform zero network, sender/frame validation applies to every update method, and teardown removes listeners.
- [ ] Run focused tests; expect missing adapter/handlers.
- [ ] Add exact production dependency `electron-updater: 6.8.9`. Keep the existing native build allowlist unchanged and configure electron-vite so Main resolves the package without bundling it into Renderer or Preload.
- [ ] Configure `autoUpdater` with automatic download/install disabled. Use the fixed package provider identity and sealed channel; do not accept a Renderer-controlled feed URL.
- [ ] Select `DisabledUpdateAdapter` when `app.isPackaged` is false, package signature policy is unsigned, or fixture mode explicitly requests it. It must return `UNAVAILABLE` without touching the network.
- [ ] Register the four invoke handlers and one status subscription in the existing `HandlerRegistration`; preserve trusted sender/frame validation and lifecycle cleanup.
- [ ] Start the non-blocking initial check only after Utility readiness and trusted Renderer mount. Add coordinator/adapter cleanup to Main ownership shutdown.
- [ ] Run focused tests, `pnpm typecheck`, `pnpm build`, and `pnpm package:current`.
- [ ] Commit with `git commit -m "feat: integrate main-process update adapter"`.

## Task 9: Add The Inline Bilingual Update Surface

**Files:**

- Create: `apps/desktop/src/renderer/src/features/settings/UpdateStatus.tsx`
- Create: `apps/desktop/src/renderer/test/update-status.test.tsx`
- Modify: `apps/desktop/src/renderer/src/features/settings/SettingsPanel.tsx`
- Modify: `apps/desktop/src/renderer/src/localization/catalog.ts`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Modify: `apps/desktop/src/renderer/test/renderer-localization.test.tsx`
- Modify: `apps/desktop/src/renderer/test/localization.test.ts`

- [ ] Write failing component tests for all eight states, progress clamping/display, one primary action, Retry, active-task deferral, subscription cleanup, English/Chinese parity, and absence of modal/window behavior.
- [ ] Run focused Renderer tests; expect missing component/catalog keys.
- [ ] Add one unframed compact section to the existing Settings band. Show current version, one short status sentence, optional progress, and at most one primary action plus Retry.
- [ ] Use existing icon library refresh/download/restart icons with accessible labels and tooltips; use existing design tokens and stable dimensions. Do not create a card inside Settings or visible instructional copy.
- [ ] Keep English and Simplified Chinese catalogs exactly paired. Render `UNAVAILABLE` honestly for development/unsigned packages.
- [ ] Run focused tests, Renderer localization/layout suites, and `pnpm test:m7:coverage`; keep M7 coverage thresholds green.
- [ ] Commit with `git commit -m "feat: add inline desktop update status"`.

## Task 10: Build A Loopback HTTPS Update Fixture And Electron Flow

**Files:**

- Create: `tests/support/update-fixture-server.ts`
- Create: `tests/fixtures/update/fixture-manifest.json`
- Create: `tests/integration/update-fixture.test.ts`
- Create: `tests/e2e/update-settings.electron.spec.ts`
- Modify: `tests/support/electron-fixture-launch.ts`
- Modify: `playwright.config.ts`

- [ ] Write failing integration tests for complete, ranged, delayed, truncated, corrupt, redirected, disconnected, retry, and partial-byte cleanup behavior.
- [ ] Write failing Electron tests for check/download/retry/ready, restart deferral during an active workflow, localized state, and zero leaked URL/path/credential values.
- [ ] Run the focused integration and Electron tests; expect missing fixture mode/server failures.
- [ ] Bind HTTPS only to `127.0.0.1` on an ephemeral port. Generate a short-lived synthetic TLS key/certificate inside the isolated fixture directory, trust it only in the fixture client, and destroy it during cleanup; do not check a private key into source. Reject non-loopback Host headers, external redirects, unknown routes, and outbound connections.
- [ ] Keep fixture transport behind the Main adapter port; production config must be unable to select a fixture URL. Model update bytes as immutable synthetic payloads with known digest/signature observations.
- [ ] On truncation/corruption/disconnect, quarantine or delete partial bytes, preserve installed-version state, emit a bounded retryable status, and allow the next clean download.
- [ ] Ensure fixture server, Electron, Utility, Render, and helper processes are always closed in `finally` blocks.
- [ ] Run focused tests twice to catch ownership leaks.
- [ ] Commit with `git commit -m "test: cover desktop update interruption flows"`.

## Task 11: Add Installer Lifecycle, Rollback, And Retention Harnesses

**Files:**

- Create: `scripts/m8/lifecycle.mjs`
- Create: `scripts/m8/lifecycle-policy.mjs`
- Create: `tests/contract/m8-lifecycle-policy.test.ts`
- Create: `tests/integration/m8-lifecycle-current.test.ts`
- Create: `tests/fixtures/m8/retention-v1.json`
- Modify: `package.json`

- [ ] Write failing tests for isolated user-data roots, N to N+1 upgrade, explicit reinstall rollback, uninstall binary removal, data retention, first-release bootstrap restrictions, and cleanup after interruption.
- [ ] Run focused tests; expect missing lifecycle harness.
- [ ] Implement a platform adapter with argv arrays for macOS DMG/ZIP app install and Windows silent per-user NSIS install/uninstall. Every operation must use an isolated temporary install/profile root and bounded process ownership.
- [ ] Create the retention fixture only through public application/Preload APIs and verify settings, Provider metadata, credential references, tasks, history, templates, and imported resources without reading real credentials.
- [ ] Permit `0.0.0-m8-bootstrap.1` only when no prior same-channel signed release exists. Mark it non-distributable, exclude it from artifact manifests/attestations/uploads, and destroy it after the lifecycle report.
- [ ] On the current unsigned host, `pnpm m8:lifecycle:current` must exercise package install/launch/retention/uninstall simulation and report trusted signing steps as deferred, not passed.
- [ ] Run focused tests and `pnpm m8:lifecycle:current`; verify no application process, mounted image, installer process, or fixture profile remains.
- [ ] Commit with `git commit -m "test: verify installer lifecycle and retention"`.

## Task 12: Compose Release-Level Recovery Drills

**Files:**

- Create: `scripts/m8/recovery-drills.mjs`
- Create: `scripts/m8/recovery-report.mjs`
- Create: `tests/integration/m8-recovery-drills.test.ts`
- Create: `tests/contract/m8-recovery-report.test.ts`
- Modify: `package.json`

- [ ] Write failing tests for Utility exit, Render worker exit, ENOSPC/EIO, Provider fixture disconnect, post-checkpoint app exit, update corruption/truncation, installer interruption, and shutdown during quarantine cleanup.
- [ ] Run focused tests; expect missing drill runner/report schema.
- [ ] Reuse existing M5/M6 crash, checkpoint, process-tree, and bounded-process seams. Do not add production-only test backdoors or duplicate recovery logic.
- [ ] Require each scenario to prove: Renderer survives when expected, exactly one interrupted terminal observation, explicit resume works, committed data remains readable, no duplicate paid-operation identity, no external network, no paid operation, no Renderer secret/path, and no orphan process.
- [ ] Serialize canonical raw observations and a summary bound to candidate SHA and fixture digests. A missing scenario, cleanup failure, or unsupported required local scenario fails the report.
- [ ] Run `pnpm m8:recovery` twice, then the focused tests and existing related M5/M6 recovery tests.
- [ ] Commit with `git commit -m "test: add release recovery drills"`.

## Task 13: Add Frozen Legacy-Baseline/TypeScript And FFmpeg Performance Evidence

**Files:**

- Create: `scripts/m8/paired-performance.mjs`
- Create: `scripts/m8/performance-report.mjs`
- Create: `tests/contract/m8-performance-protocol.test.ts`
- Create: `tests/integration/m8-paired-performance.test.ts`
- Modify: `package.json`

- [ ] Write failing tests for five warmups, thirty measured pairs, alternating pair order, monotonic timings, immutable fixture/runtime identity, missing samples, raw-sample retention, percentile calculation, and p95 ratio gates.
- [ ] Run focused tests; expect missing harness/report.
- [ ] Reuse pinned legacy source implementation referee commit `848b054e4fae40dabc62ec58e960b573e83793ac`, `removed legacy source-root setting`, M4 canonical fixtures, M6 characterization adapters, and the exact verified FFmpeg runtime.
- [ ] Run legacy source implementation and TypeScript on the same host/input/runtime. Prohibit network and paid Providers; do not discard slow valid samples or alter semantics/media quality.
- [ ] Report raw duration, p50, p95, median absolute deviation, order, runtime identity, CPU, OS, candidate, and fixture digest.
- [ ] Gate offline Pipeline p95 ratio at `<= 1.15` and FFmpeg path p95 ratio at `<= 1.10`.
- [ ] Run `pnpm m8:performance`; if a threshold fails, profile the measured path and optimize without changing output contracts, then repeat the complete protocol.
- [ ] Commit with `git commit -m "test: add paired migration performance evidence"`.

## Task 14: Measure Startup And Long-Run Stability

**Files:**

- Create: `scripts/m8/startup.mjs`
- Create: `scripts/m8/long-run.mjs`
- Create: `scripts/m8/process-metrics.mjs`
- Create: `tests/contract/m8-startup-policy.test.ts`
- Create: `tests/contract/m8-long-run-policy.test.ts`
- Create: `tests/integration/m8-long-run.test.ts`
- Modify: `package.json`

- [ ] Write failing tests for ten cold/ten warm launches, readiness endpoint definition, p95/max budgets, five warmups, thirty serial tasks, every advanced Pipeline, ten cancel/resume cycles, three Utility crash/restarts, RSS/handle deltas, and process cleanup.
- [ ] Run focused tests; expect missing runners/policies.
- [ ] Define startup completion as trusted Renderer mount plus closed Preload health, Utility readiness, and production template catalog validation. Gate cold/warm p95 at 15 seconds and every launch at 20 seconds.
- [ ] Measure the owned Utility PID using platform process APIs: `lsof` plus process metrics on macOS and `Get-Process` on Windows. Do not expose metrics to Renderer or use Node private active-handle APIs.
- [ ] Gate zero unexpected task failures, zero orphan processes, active handles `<= baseline + 16`, and Utility RSS growth both `<= 128 MiB` and `<= 25%`.
- [ ] Validate event/checkpoint/artifact/history stores after the run and prove zero external network/paid operations.
- [ ] Run `pnpm m8:startup && pnpm m8:stability`; investigate any nondeterminism before accepting results.
- [ ] Commit with `git commit -m "test: enforce desktop release stability budgets"`.

## Task 15: Define Trusted Evidence And Consolidate The Final Workflow

**Files:**

- Create: `scripts/m8/trusted-evidence.mjs`
- Create: `scripts/m8/aggregate-audit.mjs`
- Create: `tests/contract/m8-trusted-evidence.test.ts`
- Create: `tests/contract/m8-workflow.test.ts`
- Modify: `.github/workflows/desktop-build.yml`
- Modify: `package.json`

- [ ] Write failing tests for missing/stale/extra target records, SHA/version/channel mismatch, artifact digest mismatch, absent attestation subject, rebuild-after-verification, publication from new bytes, fork/non-main dispatch, missing environment approval, and secret-bearing evidence.
- [ ] Run focused tests; expect evidence/workflow policy failures.
- [ ] Define one target record per `darwin-x64`, `darwin-arm64`, and `win32-x64`, plus one aggregate record. Bind release identity, artifact manifest, signature/notarization, lifecycle, update, startup/performance/stability, inventory, GitHub job identity, and attestation subjects.
- [ ] Reshape the protected manual workflow into: local/audit lane; one three-target package matrix; optional explicitly approved real-media lane; aggregate trusted audit; publication.
- [ ] Make each matrix target build distributable candidate bytes exactly once. Downstream verification, lifecycle, update metadata, attestation, and publication must download and reuse the same manifest-bound artifacts.
- [ ] Require exact candidate SHA/version/channel, protected signing approval, non-fork main identity, matching `v<version>` tag, and environment approval. Keep paid real-media smoke separately and explicitly approved.
- [ ] Do not dispatch the workflow. Validate YAML structurally and run workflow injection tests locally.
- [ ] Commit with `git commit -m "ci: consolidate protected desktop release"`.

## Task 16: Add The M8 Production Scan, Gate, Audit, And Operations Docs

**Files:**

- Create: `scripts/m8/check.mjs`
- Create: `scripts/run-m8-production-scan.mjs`
- Create: `scripts/run-m8-gate.mjs`
- Create: `scripts/m8-audit.mjs`
- Create: `tests/contract/m8-production-scan.test.ts`
- Create: `tests/contract/m8-gate-runner.test.ts`
- Create: `docs/release/release-candidate.md`
- Create: `docs/release/signing-and-notarization.md`
- Create: `docs/release/lifecycle-and-rollback.md`
- Create: `docs/release/update-channels.md`
- Create: `docs/release/recovery-and-performance.md`
- Modify: `README.md`
- Modify: `package.json`

- [ ] Write one failing injection test for every Section 15 design rule and gate-runner tests for dirty HEAD, non-40-character SHA, phase omission/reorder, stale evidence, permissive file mode, partial writes, process leaks, and false success markers.
- [ ] Run focused tests; expect missing scanner/gate failures.
- [ ] Reuse M7 package/source policies and additionally reject updater imports outside Main release modules, dynamic/Renderer feed authority, release secrets in Renderer/Preload, private signing material, unsigned protected publication, extra update methods, second user BrowserWindow/update modal, uninstall data deletion, mutable binary sources, legacy source implementation production runtime, post-verification rebuild, and allowlist expansion.
- [ ] Implement exactly these local phases in order: `formatting`, `typecheck`, `release-contracts`, `supply-chain`, `update-fixture`, `recovery-drills`, `paired-performance`, `long-run-stability`, `build`, `package-current`, `lifecycle-current`, `production-scan`. Because the repository has no formatter dependency, `formatting` means `git diff --check` plus byte-for-byte checks of every generated manifest/catalog; it must not install or silently rewrite source.
- [ ] Require a clean committed HEAD and atomically write `test-results/m8/<sha>/local/gate.json` mode `0600`. Print only `M8_GATE_LOCAL_PASS phases=12` after every phase and cleanup check passes.
- [ ] Make `pnpm m8:audit` report `LOCAL_PASS / TRUSTED_DEFERRED` when local evidence is complete and trusted target evidence is absent.
- [ ] Document release preparation, protected secret names without values, signing checks, install/upgrade/rollback/uninstall retention, channel promotion/withdrawal, notices/source offer, drill interpretation, cleanup, and evidence retention. Keep ordinary README instructions honest about unsigned local packages.
- [ ] Run focused tests, all scanner injections, Markdown link/path checks, and `pnpm m8:audit`; before the full gate, expect `LOCAL_INCOMPLETE` rather than a trusted claim.
- [ ] Commit with `git commit -m "feat: add m8 release hardening gate"`.

## Task 17: Verify One Clean Local M8 Candidate

**Files:**

- Generated: `test-results/m8/<candidate>/local/gate.json`
- Modify only if evidence exposes a defect: the smallest owning source/test file from Tasks 1-16

- [ ] Confirm `git status --short` is empty and capture `git rev-parse HEAD` as the candidate. Do not amend or change HEAD while the gate runs.
- [ ] Run focused contract suites first: `pnpm vitest run packages/release/test tests/contract/m8-*.test.ts apps/desktop/test/*update*.test.ts`.
- [ ] Run `pnpm check`, `pnpm test:renderer-layout`, and all existing M3-M7 audits/scans required by the M8 gate.
- [ ] Run `pnpm m8:gate` once on the clean candidate. Do not start GitHub Actions.
- [ ] Confirm the final output contains exactly `M8_GATE_LOCAL_PASS phases=12` and no phase is skipped.
- [ ] Parse the evidence with the release schema and verify candidate equality, twelve ordered PASS phases, `LOCAL_PASS`, `TRUSTED_DEFERRED`, mode `0600`, canonical JSON, and atomic final path.
- [ ] Use process-tree checks to prove no onePix, Electron, Utility, Render, FFmpeg, Playwright, Vite, fixture server, mounted DMG, or installer process remains.
- [ ] Run `git status --short`; it must be empty because generated evidence is ignored. If a defect is found, add a failing regression test, implement the narrow fix, commit it, and restart this task from the new clean HEAD.
- [ ] Record M8 local completion in the generated gate evidence and task report without changing tracked files after the gate. Do not create a post-gate ledger commit that would invalidate candidate binding.
- [ ] Proceed directly to the approved M9 Agent-assisted Creation design and implementation plan. M9 changes HEAD, so the final local migration audit must rerun the complete M8 gate against the final post-M9 candidate before the one protected three-platform workflow.

## Final M8 Exit Conditions

- [ ] Every Task 1-17 step is accounted for by its focused commit or by the candidate-bound M8 gate evidence; checklist tracking must not dirty the post-gate candidate.
- [ ] Root and desktop versions, release identity, package manifests, inventory, updater metadata, and local evidence agree on one candidate.
- [ ] Local unsigned packaging and all deterministic release simulations pass without credentials or external network.
- [ ] The UI remains one compact Codex-like workflow with the update surface inline in Settings.
- [ ] No updater/native authority crosses Main/Preload boundaries.
- [ ] The worktree is clean and local audit states exactly `LOCAL_PASS / TRUSTED_DEFERRED`.
- [ ] No remote workflow has been dispatched; trusted target completion remains explicitly deferred to the one final post-M9 run.
