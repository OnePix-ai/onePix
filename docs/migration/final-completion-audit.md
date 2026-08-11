# Migration Completion Audit

Status: **local migration PASS / self-contained release boundary PASS / trusted target evidence NOT_AVAILABLE**

This is the final requirement-by-requirement audit for source task
`019fe078-4053-7d01-9f44-0aa8e091a512`. It covers the 62-commit migration range
from `acfecc984ebc07d1af9a119875bbae1cda49523f` through candidate
`df1f88b09db8794b8cf4bbbf7f34b232312c6ecc`, based on local `main` at
`fff64f77969f960ebb13d1b99afa770e19bed71e`.

The tracked audit closure is a documentation-and-inventory-only descendant of
that runtime candidate. Its post-commit complete-suite rerun passed 329 files
with two skipped and 6,203 tests with nine skipped; it did not change packaged
application code or the candidate-bound M5E-M9 results below.

The locally applicable M0-M9 requirements are complete. The released
application is self-contained: it does not bundle or invoke Python and does not
need a sibling checkout. Signed/notarized and cross-platform publication
evidence is deliberately not claimed by this document.

## Audit environment and method

- Audit date: 2026-08-11, Asia/Shanghai.
- Host target: `darwin-x64`.
- Runtime: Node.js 25.9.0, pnpm 11.16.0, Electron 43.1.0, FFmpeg 8.0.1.
- Candidate state: committed and clean before every candidate-bound gate.
- Sibling source state before and after the audit: commit
  `671ea9f1484ea5f07faacdd48a0a7a203aa488dd`, branch
  `main...origin/main [ahead 2]`, empty working-tree diff.
- Network and paid-operation claims come only from the gates that explicitly
  instrument them. No local PASS is promoted to trusted CI evidence.

The final candidate passed the enforced migration inventory and source scan,
the frozen compatibility suite, the complete Vitest suite, TypeScript checks,
the desktop build, native package inspection and smoke, and the consolidated
M5E-M9 gates. The complete Vitest result was 329 passed files and two skipped
files, with 6,202 passed tests and nine skipped tests. Renderer layout tests
passed 14/14.

### Fresh command and evidence ledger

| Local/recorded time | Command | Result | Evidence path or repository contract |
| --- | --- | --- | --- |
| 2026-08-11 09:37:46 +08:00 | `CI=true pnpm m8:gate` | 12/12 phases LOCAL_PASS; trust deferred | `test-results/m8/df1f88b09db8794b8cf4bbbf7f34b232312c6ecc/local/gate.json` |
| 2026-08-11 09:43:42 +08:00 | `CI=true pnpm m9:gate` | 10/10 phases LOCAL_PASS | `test-results/m9/audit.json` |
| 2026-08-11 09:51:21 +08:00 | `CI=true pnpm test` | 329 files PASS, 2 skipped; 6,202 tests PASS, 9 skipped | Console result summarized in this audit |
| 2026-08-11 10:00:03 +08:00 | `CI=true pnpm m5e:gate` | 11/11 phases PASS | `test-results/m5e/df1f88b09db8794b8cf4bbbf7f34b232312c6ecc/local/gate.json` |
| 2026-08-11 10:14:44 +08:00 | `CI=true pnpm m6a:gate` | 12/12 phases PASS | `test-results/m6a/df1f88b09db8794b8cf4bbbf7f34b232312c6ecc/local/gate.json` |
| 2026-08-11 10:35:28 +08:00 | `CI=true pnpm m6b:gate` | 12/12 phases PASS | `test-results/m6b/df1f88b09db8794b8cf4bbbf7f34b232312c6ecc/local/gate.json` |
| 2026-08-11 10:56:25 +08:00 | `CI=true pnpm m6c:gate` | 12/12 phases PASS | `test-results/m6c/df1f88b09db8794b8cf4bbbf7f34b232312c6ecc/local/gate.json` |
| 2026-08-11 11:17:08 +08:00 | `CI=true pnpm m6d:gate` | 12/12 phases PASS | `test-results/m6d/df1f88b09db8794b8cf4bbbf7f34b232312c6ecc/local/gate.json` |
| 2026-08-11 11:45:33 +08:00 | `CI=true pnpm m7:gate` | 10/10 phases PASS | `test-results/m7/df1f88b09db8794b8cf4bbbf7f34b232312c6ecc/local/gate.json` |
| 2026-08-11 12:06:00 +08:00 | `CI=true pnpm migration:inventory` | `MIGRATION_INVENTORY_VALID milestones=10` | `docs/migration/completion-inventory.json` and this audit |
| 2026-08-11 12:06:01 +08:00 | `CI=true pnpm migration:scan -- --enforce` | `[]` | `tests/contract/migration-self-contained.test.ts` |
| 2026-08-11 12:06:09 +08:00 | `CI=true pnpm typecheck` | PASS | Compiler exit status captured by this audit |
| 2026-08-11 12:06:14 +08:00 | `CI=true pnpm test:compatibility` | 5 files / 46 tests PASS | Repository-owned frozen fixtures and contracts |
| 2026-08-11 12:06:19 +08:00 | `CI=true pnpm ffmpeg:verify -- --target darwin-x64` | FFmpeg 8.0.1 and required capabilities PASS | Reviewed development-cache manifest |

Paths under `test-results/` in this table are ignored, reproducible capture
locations, not tracked deliverables. They existed for the audit and were
removed with the other process artifacts after the post-commit verification;
rerunning the corresponding clean-candidate gate recreates them.

Sandbox-denied loopback tests were rerun unchanged outside the sandbox. A
single non-reproducible child-process WebAssembly compilation error in the first
M7 run was isolated twice successfully and the complete unchanged M7 candidate
then passed. Neither event caused a source or fixture relaxation.

## M0 compatibility baseline

Local status: **PASS**.

The repository owns frozen compatibility inputs, digests, projections and the
semantic comparator. `pnpm test:compatibility` passed five files and 46 tests.
The M2 golden and semantic-comparator contracts verify the reviewed baseline
without executing the legacy implementation.

## M1 Electron foundation

Local status: **PASS**.

The Electron main, preload, Renderer and Utility boundaries are repository
owned and packageable. Security-policy contracts, strict preload surface
checks, production-source scanners, a fresh desktop build, app.asar inspection,
and native unpacked-app smoke all passed. The Renderer has no direct Node,
credential, unrestricted IPC, FFmpeg or filesystem authority.

## M2 deterministic kernel

Local status: **PASS**.

Domain, application, pipeline and persistence packages remain independent of
Electron, React and provider SDKs. The M2 contract passed all eight frozen
golden fixtures, exact SHA-256 bindings, import-boundary checks and the required
coverage thresholds.

## M3 media template rendering

Local status: **PASS**.

`pnpm test:m3` passed 25 files, 892 tests and five expected skips; its focused
coverage run passed 356 tests with 90.64% statements, 85.63% branches, 95.09%
functions and 91.20% lines. FFmpeg fixture verification and all 31 compiled
template bundles passed.

## M4 standard pipeline

Local status: **PASS**.

The standard deterministic pipeline passed 27 files and 865 tests. Its external
I/O audit reported zero unexpected operations, and the network-denial contract
covered 32 ready processes.

## M5 provider adapters and speech runtime

Local status: **PASS**.

The consolidated M5E candidate gate passed all 11 phases from
`2026-08-11T02:00:03.230Z` through `2026-08-11T02:12:44.136Z`. It covered the
offline Provider matrix, settings flows, speech registration, package policy,
20-repeat stability, desktop build, app.asar verification and native smoke.
Its coverage run passed 964 tests with 85.07% statements, 80.70% branches,
93.21% functions and 89.53% lines. Live paid-provider execution remains outside
the normal gate and is not claimed here.

## M6 specialized pipelines

Local status: **PASS**.

The asset-based, digital-human, image-to-video and action-transfer candidate
gates each passed all 12 phases on the same commit. Their evidence windows were:

- M6A: `2026-08-11T02:14:44.937Z` to `02:35:28.126Z`.
- M6B: `2026-08-11T02:35:28.843Z` to `02:56:24.654Z`.
- M6C: `2026-08-11T02:56:25.362Z` to `03:17:07.658Z`.
- M6D: `2026-08-11T03:17:08.372Z` to `03:38:02.699Z`.

Every gate included the complete 6,202-test suite, characterization, frozen
media/templates, desktop build, real Electron visual checks for 31 templates,
18/18 Electron E2E tests, native package smoke and production scanning.

## M7 history batch and localization

Local status: **PASS**.

The unchanged rerun of the M7 gate passed all ten phases from
`2026-08-11T03:45:33.233Z` through `03:55:10.850Z`. It covered history,
batch-create and localization compatibility, three focused E2E flows, 14/14
layout tests, package smoke and production scanning. Renderer coverage passed
119 tests with 75.03% statements, 66.84% branches, 76.26% functions and 77.34%
lines.

## M8 release hardening

Local status: **PASS**. Trusted target status: **NOT_AVAILABLE**.

The M8 gate passed all 12 phases for the exact candidate. It compiled 31
template bundles containing 186 logical files and 47 unique blobs, verified 29
workflows and 238 supply-chain components, built all Electron targets, inspected
the app.asar archive, completed native smoke, and passed update, recovery,
lifecycle and production-source checks.

The retained performance evidence used 30 measured runs after five warmups,
with zero network and paid operations. Offline median/p95 ratios were
0.816274/0.812894 against limits of 1.15; FFmpeg median/p95 ratios were
0.982716/0.969684 against limits of 1.10. Stability completed 30 tasks with
active-handle delta zero and RSS growth 872,448 bytes. Startup cold and warm p95
were 5,275 ms and 5,463 ms.

The historical duplicate workflow `run` key in FFmpeg provisioning was removed.
The workflow contract now rejects duplicate YAML keys while preserving the
reviewed target matrix, signing boundary and attestations.

## M9 agent assisted creation

Local status: **PASS**. Trusted target status: **NOT_AVAILABLE**.

The M9 gate passed all ten ordered phases. The evaluation contained six valid
and seven adversarial scenarios; every required quality and security metric was
1.0. The production scan reported no violations. The gate verified exact,
candidate-bound M8, package and supply-chain evidence before publishing its
local audit. The final package record named the darwin-x64 app.asar with
inventory SHA-256
`54f961db622282485dc32cfe680702c5bf942b7830af12a252aeab38548d95c9`
and package SHA-256
`27338410204c198777eba563ce166a3c037833ada98d02ee4ae45f5bb37cbd7d`.

Agent planning, memory, retrieval, tools and skills remain above the
deterministic kernel. Contracts and scanners prevent them from bypassing the
pipeline, leaking provider authority to the Renderer, or reintroducing a Python
runtime.

## External dependency replacement audit

| Retired dependency | Repository-owned replacement and proof |
| --- | --- |
| Sibling checkout, symlink or environment path at runtime | Frozen fixtures, exact digests, coverage map and enforced migration scan |
| Python interpreter, executable source and `.py` runners | TypeScript runtime and scenario runners; no tracked `.py` files; package semantic scanner rejects real Python process invocations and runtime artifacts |
| Live legacy Provider execution | Frozen Provider compatibility records and offline fixture servers |
| Direct legacy workflow/template import | Reviewed repository manifests, deterministic compilers and immutable bundles |
| Live legacy performance comparison | Reviewed baseline data and deterministic local performance runner |
| Legacy runtime material in the packaged app | app.asar policy verifier, native smoke and production-source scan |

`pnpm migration:scan -- --enforce` returns `[]`. Tracked executable Python and
retired SDD artifacts are absent. The single historical product-name reference
in README is explanatory prose, not an operational dependency. Compatibility
tests no longer require the sibling checkout.

## Process and worktree cleanup

Before the final gates, ignored and recreatable `coverage/`, `test-results/`,
`release/`, `apps/desktop/out/` and the stale FFmpeg provision archive were
removed. The verified darwin-x64 FFmpeg cache and dependency installation were
retained. Gates then recreated only the outputs needed for this audit.

Old migration worktrees were removed and pruned. The only registered worktrees
are local `main` and this active migration worktree. Retired local migration
branches are ancestors of this candidate and add no commits. No remote branch
or sibling checkout was modified. After the post-commit full-suite rerun, the
regenerated `test-results/` residue and the active SDD process workspace were
removed again. The active Git worktree remains only because branch integration
is a separate user decision. Dependency installs and the verified FFmpeg cache
remain available for development and gate reproduction.

## Explicitly unavailable evidence

The following are not locally available and are not treated as failures or as
PASS:

- a signed and notarized macOS release;
- native `darwin-arm64` and `win32-x64` execution on their target hosts;
- GitHub trusted attestations tied to the exact candidate and workflow run;
- live paid-provider smoke evidence.

Those are protected publication checks, not missing migration implementation.
They must remain `NOT_AVAILABLE` until produced by the reviewed trusted-target
workflow. This audit therefore concludes local migration completion and
self-containment without overstating release trust.
