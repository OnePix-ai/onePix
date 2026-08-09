# M8 Release Hardening Design

**Date:** 2026-08-04  
**Stage:** M8 of the Electron/TypeScript migration program  
**Status:** Approved under the standing recommendation-first migration direction

## 1. Purpose

M8 turns the locally verified M0-M7 desktop application into a reproducible,
installable, updateable, recoverable release candidate. It owns release
identity, supply-chain inventory, signing and notarization integration,
installer lifecycle, update safety, failure drills, performance evidence, and
the candidate-bound release matrix.

M7 candidate `7452adc607c737286b5a21fa635a11eb28b33a8d` is the accepted functional
input. M8 does not weaken or replace any M0-M7 compatibility, security,
packaging, Renderer-isolation, or evidence gate.

The implementation must be complete and locally verifiable without Apple or
Windows signing credentials. Real signing, notarization, installer lifecycle
on all targets, and public release publication occur only in the single final
protected three-platform GitHub Actions dispatch after M8, M9, and the final
local migration audit are complete.

## 2. Goals

M8 must deliver:

1. one immutable release identity bound to an exact Git candidate;
2. deterministic third-party and license inventories for every package;
3. macOS x64/ARM signing, hardened runtime, notarization, and stapling;
4. Windows x64 Authenticode signing and NSIS installation;
5. an update client that cannot expose native authority to Renderer;
6. install, upgrade, explicit rollback, uninstall, and data-retention drills;
7. Utility, Render, disk, network, update-interruption, and restart drills;
8. frozen legacy-baseline/current-TypeScript and FFmpeg performance evidence;
9. startup, memory, process, handle, and package-size budgets;
10. one local M8 gate and one deferred trusted release matrix;
11. one distributable remote candidate build per target, reused unchanged for verification,
    attestation, update metadata, and publication.

## 3. Non-Goals

M8 does not:

- introduce Agent planning, Memory, RAG, Skills execution, or approval UI;
- call paid Providers from local or ordinary pull-request validation;
- put signing keys, update feed credentials, URLs, paths, or installer control
  in Renderer;
- implement a custom installer, downloader, cryptographic primitive, or code
  signature format;
- silently downgrade an installed application;
- delete user data during uninstall or rollback;
- restore automatic per-change remote CI during migration development;
- publish a release from an uncommitted, dirty, forked, or mismatched
  candidate.

## 4. Design Choice

M8 uses a controlled release core with adapters for `electron-builder` and
`electron-updater`.

The release core owns schemas, state transitions, policy, evidence, and
verification. Mature platform tooling owns DMG, ZIP, NSIS, code signing,
notarization, and update transport. This gives local tests deterministic seams
without replacing platform security.

Rejected alternatives are:

- configuration-only release logic hidden in electron-builder YAML and CI;
- a bespoke installer or updater;
- a CI-first design that requires remote signing runs while local development
  is still changing.

## 5. Stage Decomposition

M8 is one milestone with five ordered sub-stages:

| Stage | Scope | Local exit |
| --- | --- | --- |
| M8A | release identity, versioning, inventory, package budgets | deterministic manifests and source scan pass |
| M8B | signing config, installer artifacts, platform verification adapters | unsigned local simulation and verifier contracts pass |
| M8C | update coordinator and inline Settings surface | fixture update lifecycle and Renderer boundary tests pass |
| M8D | recovery, lifecycle, performance, startup, and long-run drills | current-host reports satisfy all budgets |
| M8E | local gate, trusted evidence schema, and single final workflow | clean candidate reports `LOCAL_PASS / TRUSTED_DEFERRED` |

Each sub-stage receives a focused TDD task group and an intentional commit.
Only M8E runs the complete local M8 candidate gate. No sub-stage pushes or
dispatches GitHub Actions.

## 6. Release Identity

### 6.1 Version source

The root and desktop package versions must be identical valid SemVer. One
release command validates and updates both atomically; ordinary build commands
never infer a version from the date, branch, tag, or network.

The first M8 release line remains `0.1.x`. Supported channels are exactly:

- `rc`: prerelease candidates such as `0.1.0-rc.1`;
- `stable`: public versions without a prerelease suffix.

An `rc` installation never consumes `stable` metadata and a `stable`
installation never consumes `rc` metadata. Channel crossing requires an
explicit installer operation, not an in-app update.

### 6.2 Candidate manifest

`ReleaseCandidateManifestV1` is canonical JSON with exactly:

```ts
interface ReleaseCandidateManifestV1 {
  readonly candidate_sha: string;
  readonly channel: "rc" | "stable";
  readonly created_at: string;
  readonly schema_version: 1;
  readonly version: string;
}
```

`candidate_sha` is a lowercase 40-character Git SHA. `created_at` is supplied
by the evidence runner and excluded from artifact identity. The canonical
identity is SHA-256 of `schema_version`, `candidate_sha`, `channel`, and
`version`.

The release tag must be `v<version>` and must resolve exactly to
`candidate_sha`. Existing tags, releases, or assets with contradictory bytes
fail closed.

### 6.3 Artifact manifest

Every target emits `ReleaseArtifactManifestV1` containing the candidate,
channel, version, runtime target, architecture, ordered artifact paths, byte
sizes, SHA-256 digests, signature observations, package inventory digest, and
update-metadata digest. Paths are repository-relative and cannot escape the
release root.

The supported runtime targets remain exactly:

- `darwin-x64`;
- `darwin-arm64`;
- `win32-x64`.

No downstream job rebuilds a target. Verification, lifecycle tests,
attestation, and publication consume the exact artifact manifest and bytes
created by the target build job.

## 7. Package Configuration

### 7.1 Local and release configs

`electron-builder.yml` remains the unsigned local configuration. It keeps
`mac.identity: null`, `--publish never`, the current sealed file allowlist,
and current FFmpeg/template/license resources.

`electron-builder.release.yml` extends the local config and adds only release
concerns:

- macOS `dmg` and `zip` targets;
- Windows `nsis` target and update metadata;
- hardened runtime and reviewed entitlements;
- fixed GitHub provider identity `OnePix-ai/onePix`;
- channel-specific update metadata;
- signing/notarization hooks with no embedded credentials.

Release packaging rejects missing credentials before building a distributable
artifact. Local packaging rejects release credentials so an accidental local
environment cannot silently produce an untracked signed artifact.

### 7.2 macOS

The protected macOS jobs use Developer ID Application signing. Credentials are
supplied only by the protected GitHub environment using Apple API-key
notarization variables. The app, Electron helpers, native executable material,
FFmpeg, and ffprobe must resolve to the expected Team ID.

Required verification is:

1. architecture matches the runtime target;
2. `codesign --verify --deep --strict --verbose=4` passes;
3. hardened runtime and exact entitlements are present;
4. `spctl --assess --type execute` passes;
5. notarization succeeds;
6. the ticket is stapled;
7. `stapler validate` passes offline after the artifact is downloaded again;
8. DMG and ZIP contain the same app identity and app.asar digest.

No temporary keychain, API key, certificate bytes, profile path, or notarizer
response is uploaded. Evidence records only public certificate identity,
digests, timestamps, and pass/fail observations.

### 7.3 Windows

The protected Windows job uses a CI-supplied Authenticode certificate accepted
by electron-builder. The installer, installed onePix executable, FFmpeg, and
ffprobe must have a valid signature chaining to the configured public
certificate identity.

Required verification is:

1. PE architecture is x64;
2. `Get-AuthenticodeSignature` reports `Valid`;
3. the expected public subject and thumbprint match policy;
4. NSIS supports silent per-user install and uninstall;
5. installed package and source manifest digests agree;
6. SmartScreen reputation is not treated as a deterministic CI assertion.

Passwords, PFX bytes, private key locations, and environment values are never
included in logs or evidence.

## 8. Supply Chain And Legal Inventory

### 8.1 Inventory

M8 generates a deterministic CycloneDX 1.6 JSON inventory from the frozen
pnpm lockfile, workspace package manifests, Electron version, FFmpeg source
manifest, fonts, templates, and bundled ws runtime. It uses structured YAML and
JSON parsers and rejects duplicate package identities, unknown integrity,
missing license data, mutable source references, and unreviewed binary input.

The packaged resources include:

- `licenses/THIRD_PARTY_NOTICES.md`;
- `licenses/third-party.cdx.json`;
- the existing font licenses;
- FFmpeg GPL, notice, source, and build evidence;
- ws license, notice, and source evidence.

Generated inventory bytes are checked into reviewed source only through an
explicit update command. The ordinary check command compares generated bytes
and fails on drift.

### 8.2 License policy

The policy records SPDX identifiers and fails on missing, unknown, or
contradictory licenses. GPL FFmpeg remains an independently executable
resource with its complete reviewed source offer and build provenance. M8 does
not combine FFmpeg code into application JavaScript.

### 8.3 Size budgets

Budgets include all packaged resources:

| Subject | Budget |
| --- | ---: |
| app.asar | 8 MiB |
| installed macOS app | 600 MiB |
| macOS DMG | 400 MiB |
| macOS ZIP | 400 MiB |
| installed Windows app | 600 MiB |
| Windows NSIS installer | 400 MiB |
| update metadata per channel/target | 256 KiB |

The current macOS x64 local baseline is approximately 513 MiB installed,
5 MiB app.asar, and 193 MiB FFmpeg resources. Budgets are ceilings, not targets;
every report also records exact bytes so future regressions remain visible.

## 9. Update Architecture

### 9.1 Boundary

Only Main imports `electron-updater`. It is hidden behind `UpdateAdapter` so
policy and state transitions are testable without networking or platform
installers.

`electron-updater` is an exact-version production dependency compatible with
the pinned electron-builder release. Adding it cannot change the workspace
`allowBuilds` set.

`UpdateCoordinator` depends on:

- `UpdateAdapter`;
- immutable app version and channel;
- a fixed compile-time feed identity;
- `ActivityGate`, which reports whether any workflow is active;
- a monotonic clock and structured logger.

Renderer and Preload never receive feed URLs, redirects, downloaded paths,
native installer handles, response bodies, credentials, signatures, or generic
IPC access.

### 9.2 Closed status schema

The Renderer-visible union contains only:

```ts
type UpdateStatusV1 =
  | { schema_version: 1; state: "idle"; current_version: string }
  | { schema_version: 1; state: "checking"; current_version: string }
  | { schema_version: 1; state: "not_available"; current_version: string }
  | { schema_version: 1; state: "available"; current_version: string; version: string }
  | { schema_version: 1; state: "downloading"; current_version: string; version: string; percent: number }
  | { schema_version: 1; state: "ready"; current_version: string; version: string }
  | { schema_version: 1; state: "deferred"; current_version: string; version: string; reason: "active_tasks" }
  | { schema_version: 1; state: "error"; current_version: string; code: UpdateErrorCode; retryable: boolean };
```

`UpdateErrorCode` is limited to `NETWORK`, `INTEGRITY`, `SIGNATURE`,
`CHANNEL`, `STATE`, and `UNAVAILABLE`. Raw errors are private logs and are
sanitized through the existing error boundary.

### 9.3 Preload surface

Preload exposes exactly five update methods:

- `get()`;
- `check()`;
- `download()`;
- `restartAndInstall()`;
- `subscribe(listener)`.

All requests are sender/frame validated. Check and download are idempotent per
generation. Only one subscription exists per Renderer sender. Navigation,
destruction, or unsubscribe releases ownership.

### 9.4 Policy

- The app performs one non-blocking check only after Utility and the trusted
  Renderer are ready.
- Download is user-initiated; no paid Provider or workflow is involved.
- Install is always user-initiated.
- `restartAndInstall()` is rejected while any task or Batch is active.
- A downloaded update may be installed on a later explicit request.
- Version and channel are validated before adapter calls.
- Package checksum and platform code signature are both required.
- A check, download, or install failure never modifies the current installed
  application.
- Updates are disabled in development, fixture, and unsigned local packages;
  the UI reports `UNAVAILABLE` without network access.

### 9.5 UI

The existing Settings band gains one compact `UpdateStatus` section. It uses
the existing document and design tokens, with no new BrowserWindow, nested
card, wizard, or modal.

The surface shows current version, one short state sentence, progress when
downloading, and at most one primary action plus Retry. Familiar refresh,
download, and restart icons are used with tooltips. Active-task deferral is an
inline status, not an interruption dialog. English and Simplified Chinese
catalogs remain exactly paired.

## 10. Installer Lifecycle And Rollback

### 10.1 Data contract

User data remains outside the application bundle under the existing Electron
user-data root. Installer scripts cannot delete it. Upgrade and rollback must
preserve settings, Provider profile metadata, credential references, tasks,
history, templates, and imported resources.

Tests use an isolated profile root and synthetic credentials; they never read
the runner's real profile or keychain.

### 10.2 Lifecycle sequence

For an ordinary release, N is the immediately preceding signed release from
the same channel. The first signed M8 release has no such predecessor, so its
target job may build one non-distributable `0.0.0-m8-bootstrap.1` lifecycle
fixture from the same candidate and sign it with the same protected identity.
That fixture is never attested as a release subject, uploaded, published, or
accepted by update metadata, and is destroyed after the lifecycle report. This
is the only bootstrap exception; every later release must download and verify
the actual preceding signed release.

Each trusted target runs:

1. clean install version N;
2. first launch and packaged health probe;
3. create a versioned retention fixture through public app APIs;
4. close and upgrade to N+1;
5. verify launch, schema migration, and fixture retention;
6. close and explicitly reinstall the previously signed N artifact;
7. verify the previous version starts and reads backward-compatible fixture
   data without rewriting it;
8. uninstall the application;
9. verify application binaries are removed and user data remains;
10. reinstall N+1 and verify retained data remains readable.

Rollback is therefore an explicit signed-installer operation. The in-app
updater never silently downgrades and never accepts an older feed version.

### 10.3 Update interruption

A local HTTPS fixture models complete, ranged, delayed, truncated, corrupt,
redirected, and disconnected update responses. Interruption must leave version
N launchable, remove or quarantine untrusted partial bytes, emit a bounded
retryable status, and permit a later clean download. The fixture cannot bind a
non-loopback interface or contact an external host.

## 11. Recovery Drills

M8 composes existing failure seams into release-level scenarios instead of
duplicating lower-level recovery logic.

The required matrix is:

| Failure | Required result |
| --- | --- |
| Utility exits during active Standard/advanced task | UI remains alive, task becomes interrupted once, Utility restarts, explicit resume works |
| Render worker exits mid-render | pool rejects only owned render, replaces worker, later render succeeds |
| disk write returns ENOSPC/EIO | no partial canonical file, bounded diagnostic, prior committed data remains readable |
| Provider fixture disconnects before terminal observation | no duplicate paid-operation identity, recovery uses persisted observation/snapshot |
| app exits after checkpoint | next launch marks unfinished work interrupted and resumes only with exact snapshot/capability |
| update download truncates or corrupts | installed app is unchanged and retry succeeds |
| installer is interrupted | previous signed version remains launchable or the platform installer reports a failed transaction |
| shutdown occurs during cleanup | private quarantine is reconciled on next startup |

Every drill records zero external connections, zero paid operations, no native
path or secret in Renderer-visible diagnostics, and no orphan child process.

## 12. Performance And Stability

### 12.1 Paired performance method

Performance comparisons run legacy source implementation and TypeScript on the same host, with the
same immutable fixture input and FFmpeg runtime. The harness performs five
warmups and thirty measured pairs. Pair order alternates to reduce thermal and
cache bias. Network and paid Providers are prohibited.

Reports contain raw monotonic durations, p50, p95, median absolute deviation,
runtime identity, CPU architecture, OS, candidate, and fixture digest. They do
not discard valid slow samples. A failed or missing sample fails the report.

Required ratios are:

- offline TypeScript Pipeline p95 / legacy source implementation Pipeline p95 `<= 1.15`;
- TypeScript FFmpeg path p95 / legacy source implementation FFmpeg path p95 `<= 1.10`.

The legacy source implementation referee remains read-only and pinned. M8 does not optimize by
changing output semantics, fixture scope, media quality, or validation work.

### 12.2 Startup

Each packaged target records ten cold launches with a fresh profile and ten
warm launches with a retained profile. Time starts at process creation and ends
only after trusted Renderer mount, closed Preload API health, Utility readiness,
and production template catalog validation.

Both cold and warm p95 must be `<= 15_000 ms`; every launch must be
`<= 20_000 ms`.

### 12.3 Long-run stability

The current-host local drill executes thirty serial offline tasks after five
warmups, including Standard and every advanced Pipeline. It then runs ten
cancel/resume cycles and three Utility crash/restart cycles.

Required results are:

- zero unexpected task failures;
- zero orphan Electron, Utility, Render, FFmpeg, or fixture processes;
- final active handle count no more than sixteen above post-warmup count;
- Utility RSS growth no more than 128 MiB and no more than 25 percent from the
  post-warmup baseline;
- event, checkpoint, artifact, and history stores remain valid;
- no external network or paid operation.

Target CI records the same metrics. Absolute RSS and handle values are
reported but only the relative budgets gate the result. The harness measures
the owned Utility PID through platform process APIs (`lsof`/process metrics on
macOS and `Get-Process` on Windows); it does not expose process metrics to
Renderer or rely on Node private active-handle APIs.

## 13. Evidence Model

### 13.1 Local evidence

`pnpm m8:gate` accepts only a clean committed 40-character `HEAD` and writes
atomically with mode `0600` to:

```text
test-results/m8/<candidate>/local/gate.json
```

The local gate phases are exactly:

1. formatting;
2. typecheck;
3. release-contracts;
4. supply-chain;
5. update-fixture;
6. recovery-drills;
7. paired-performance;
8. long-run-stability;
9. build;
10. package-current;
11. lifecycle-current;
12. production-scan.

The success marker is exactly `M8_GATE_LOCAL_PASS phases=12`. The audit status
after local completion is `LOCAL_PASS / TRUSTED_DEFERRED`, never a trusted or
GA claim.

### 13.2 Trusted evidence

The final workflow creates one record for each runtime target and one aggregate
audit. Every target record binds:

- final candidate SHA;
- release identity;
- artifact manifest and digest;
- code-signature and notarization observations;
- installer lifecycle report;
- update report;
- startup/performance/stability report;
- supply-chain inventory digest;
- GitHub job identity and attestation subjects.

The aggregate trusted audit requires all three target records, the complete
local M8 gate for the same final candidate, all prior required migration
evidence, and successful GitHub attestations. Missing, stale, extra,
contradictory, unverified, or differently bound evidence fails closed.

## 14. Final Workflow

Migration development performs no push or workflow dispatch. At the final
checkpoint, one protected manual workflow dispatch receives:

- exact candidate SHA;
- exact version and channel;
- explicit approval for signing/distribution;
- the existing explicit approval for any paid release-candidate media smoke.

It rejects non-main candidates, dirty tag identity, forks, mismatched inputs,
and absent environment approval.

The workflow has:

1. one local/audit lane;
2. one three-target package matrix;
3. one optional approved real-media lane;
4. one aggregate trusted audit;
5. one publication job that downloads the already verified artifacts.

The target matrix builds each distributable candidate target exactly once.
The first-release lifecycle bootstrap fixture defined in Section 10.2 is a
non-distributable test input, not a second candidate artifact. Publication
never rebuilds. Release assets, update metadata, manifests, and attestations
therefore refer to the same bytes. Artifact retention is bounded; generated
media and secrets are never uploaded.

The existing workflow's repeated package/rebuild paths are consolidated behind
reusable bootstrap and one target artifact contract. The final migration run
is the only remote run started by M8 development.

## 15. Production Scan

The M8 production scan reuses M7 and package policies and additionally rejects:

- updater imports outside Main release modules;
- dynamic or Renderer-controlled feed URLs;
- release credentials or secret environment names in Renderer/Preload;
- signing keys, certificates, passwords, or private paths in source/package;
- unsigned release configuration in a protected publication lane;
- update methods beyond the exact five-method Preload surface;
- a second user-facing BrowserWindow or update modal window;
- uninstall policy that deletes user data;
- mutable branch/latest download sources or unpinned binary inputs; generated
  electron-updater channel metadata filenames are allowed only inside the
  verified release artifact set;
- legacy source implementation in production package or release runtime;
- package publication that rebuilds after artifact verification;
- any expansion of `allowBuilds` beyond `electron`,
  `electron-winstaller`, and `esbuild`.

Injection tests prove every rule fails independently.

## 16. Error Handling

- Release/version/schema errors fail before packaging.
- Signing and notarization failures destroy unpublished release staging bytes
  and retain only sanitized evidence.
- Package verification is performed before install or upload.
- Update transport errors are retryable only when integrity and channel remain
  valid.
- Integrity, signature, channel, and state errors are never auto-retried.
- Installer lifecycle failures retain an isolated diagnostic workspace but do
  not upload profiles or credentials.
- Performance and stability budget failures preserve raw numeric reports and
  fail the candidate.
- Cleanup failure is a gate failure; the runner may not report pass while an
  owned child or mount remains.

## 17. Test Strategy

### Unit

- SemVer/channel/candidate schemas;
- canonical manifest hashing;
- update state machine and activity deferral;
- size, performance, startup, and stability budget calculations;
- sanitized update errors;
- deterministic inventory ordering.

### Contract

- local/release electron-builder config split;
- exact update IPC and Preload methods;
- fixed feed identity and no Renderer authority;
- release artifact schema and path confinement;
- license/SBOM completeness;
- signing command argv and environment redaction;
- local/trusted evidence schemas;
- workflow single-build and publication reuse;
- every production-scan injection.

### Integration

- local HTTPS update fixture success/failure matrix;
- package verifier over generated archives;
- disk and process failure recovery;
- frozen legacy-baseline/current-TypeScript benchmark protocol;
- long-run process/resource accounting.

### Electron E2E

- bilingual inline update states in the existing Settings band;
- check/download/retry/ready flow with fixture adapter;
- active task defers restart-and-install;
- Utility and Render crash keep Renderer alive;
- no nested window, path, URL, credential, or generic IPC exposure.

### Trusted target tests

- macOS x64/ARM signatures, notarization, staple, DMG/ZIP identity, lifecycle;
- Windows x64 signatures, NSIS lifecycle, data retention;
- target startup, update, package size, and process cleanup;
- exact artifact attestation and release upload.

## 18. Documentation

M8 adds concise operational documents for:

- release-candidate preparation;
- protected secret names and rotation without secret values;
- signing and notarization verification;
- install/upgrade/rollback/uninstall behavior;
- update channel promotion and emergency withdrawal;
- third-party notices and FFmpeg source offer;
- recovery drill interpretation;
- performance report interpretation;
- release failure cleanup and evidence retention.

The user-facing README continues to show ordinary local development and
unsigned packaging. It must not imply that a local package is signed, trusted,
notarized, or publicly released.

## 19. Completion Criteria

M8 implementation is locally complete when one clean committed candidate:

1. passes all twelve local gate phases;
2. emits mode-0600 candidate-bound `LOCAL_PASS` evidence;
3. reports trusted status only as `TRUSTED_DEFERRED`;
4. leaves a clean worktree and no owned process, mount, server, or installer;
5. has no missing M8 design or implementation-plan task.

M8 trusted completion occurs only in the final consolidated workflow when all
three signed target records and the aggregate audit pass for the same final
candidate. Until then the overall migration remains in progress.

M9 Agent-assisted Creation, the final local program audit, and the one final
three-platform trusted run remain after local M8 implementation. M8 introduces
no Agent framework and preserves deterministic operation when Agent features
are absent.
