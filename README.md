# onePix / 一素

> 沧海一粟，万象一素。

onePix is the Electron + React + TypeScript successor to Pixelle-Video. It combines typed Provider adapters and a deterministic media Pipeline with an Agent-native manager/worker execution layer.

## Status

The migration is complete and self-contained for all locally applicable onePix
requirements. The capability inventory, full compatibility and application suites,
native darwin-x64 package smoke, and consolidated local gates pass for the
audited candidate. See the [final completion audit](docs/migration/final-completion-audit.md)
for the requirement-by-requirement evidence. Cross-platform signing,
notarization and trusted attestations remain `NOT_AVAILABLE`; local success never
substitutes for missing trusted target evidence.

## Product Naming

- Product: `onePix`
- Chinese name: `一素`
- npm scope: `@onepix/*`
- Desktop application ID: `ai.onepix.desktop`

## Architecture

```text
React Renderer
  -> typed Preload IPC
  -> Electron Main
  -> Utility Process: deterministic pipelines, providers, persistence, FFmpeg
  -> sandboxed RenderWindow: template rendering
```

Agent planning, memory, retrieval, tools, and skills sit above the deterministic pipeline kernel and cannot bypass it.

## Development

- [Frozen compatibility baselines](docs/development/characterization.md)

Electron 43 installs its native binary explicitly rather than from a dependency
`postinstall` hook. Provision a clean checkout before running the gates:

```bash
pnpm install --frozen-lockfile
pnpm electron:install
pnpm native-fs-guard:build -- --host
pnpm ffmpeg:provision -- --target darwin-x64
pnpm check
pnpm test:deterministic-core
pnpm test:deterministic-core:coverage
pnpm test:media-resources
pnpm build
```

Use `darwin-arm64` on Apple Silicon and `win32-x64` on 64-bit Windows. Start the
current desktop workbench in development mode with `pnpm dev`.

The deterministic-core gate verifies all eight frozen compatibility-baseline
Golden fixtures by indexed SHA-256 before
parsing, enforces package import boundaries with the TypeScript compiler API, and
requires at least 90% Domain/Pipeline lines, statements, and functions with 85%
branches.

### Specialized pipeline gates

The four specialized pipelines retain frozen characterization evidence and
candidate-bound local gates under their capability names:

```bash
pnpm asset-pipeline:gate
pnpm digital-human-pipeline:gate
pnpm image-to-video-pipeline:gate
pnpm action-transfer-pipeline:gate
```

Each gate runs its semantic characterization and production-scan entrypoints;
the legacy source implementation is never loaded.

### Desktop workflow gates

The Renderer, History storage, History workbench, and Batch creation checks use
their capability entrypoints:

```bash
pnpm history-storage:gate
pnpm history-workbench:check
pnpm batch-creation:check
pnpm test:desktop-workflows:coverage
pnpm desktop-workflows:gate
```

The consolidated gate retains the existing local-only phase order, 70% line and
60% branch Renderer coverage floors, package smoke, and production scan. Its
candidate-bound evidence is written under `test-results/desktop-workflows/`.

### Provider core verification

The provider-core gate is offline and permits only exact `127.0.0.1` fixture
connections:

```bash
pnpm test:provider-core
pnpm test:provider-core:coverage
pnpm test:provider-core:canonical
pnpm test:provider-core:repeat
pnpm provider-core:audit
```

Provider core reports two separate evidence dimensions. `LOCAL_PASS` means the schema-2
canonical run, 20 fresh sequential attempts, package scan, candidate snapshot,
and repository toolchain policy all passed in the controlled local checkout.
It never implies trusted CI status. `TRUSTED_EVIDENCE_PASS` requires a distinct,
same-candidate GitHub Actions contract record and all three native package
records from the exact workflow `run_id` and `run_attempt`, with every wrapper,
summary, scan, and package subject verified through GitHub attestations.
Without those downloaded CI artifacts, a successful local audit reports
`LOCAL_PASS / TRUSTED_EVIDENCE_BLOCKED`.

The real Text Provider smoke is never part of a normal gate. It runs only when
`ONEPIX_LIVE_TEXT_PROVIDER=1` and `ONEPIX_LIVE_TEXT_ORIGIN`,
`ONEPIX_LIVE_TEXT_MODEL`, and `ONEPIX_LIVE_TEXT_API_KEY` are all set:

```bash
pnpm vitest run tests/smoke/providers.smoke.spec.ts
```

Its result contains only provider/model/adapter identity, PASS/FAIL phase,
token counts, and duration. It does not retain the prompt, output, key, or full
provider response. A skipped or incomplete smoke is not trusted audit evidence.

### Workflow provider candidate gate

The workflow-provider capability is locally complete only for the exact clean,
already committed candidate
that passes the consolidated gate in one controlled checkout:

```bash
pnpm workflow-providers:gate
```

The gate owns one fresh generation claim and runs the retained component
commands represented by `pnpm check`, `pnpm test:workflow-providers`,
`pnpm --filter @onepix/desktop build`, and `pnpm package:current`. Running a
component or `pnpm workflow-providers:audit` alone cannot promote pre-package
evidence to `LOCAL_PASS`.

`pnpm test:workflow-providers` verifies the reviewed 29-workflow inventory, focused contracts,
Electron settings flow, at least 85% workflow-provider line coverage and 80%
branch coverage, and exactly 20 offline submit/collect/cancel/ambiguous-submit
attempts with zero external provider connections. The consolidated gate resets
and binds its ignored evidence to `test-results/workflow-providers/<candidate>/local`, the
generation claim, and the exact safe snapshot; stale, extra, symlinked, dirty,
or different-HEAD evidence is invalid. The bounded full-regression phase is
recorded without a network-count claim because it includes contracts that
exercise child-process and network-guard behavior; the guarded workflow-provider
phases carry the zero-external-connection evidence. `LOCAL_PASS` is local
evidence only and is written only after package verification and native smoke.
Cross-platform GitHub Actions and trusted CI evidence remain deferred, and the provider platform
remains incomplete until provider verification and deferred trusted evidence pass.

### Direct-media provider candidate gate

The direct-media provider capability consolidates the seven direct Vision, Image, and Video provider mappings
into one clean-candidate local gate:

```bash
pnpm direct-media-providers:gate
pnpm direct-media-providers:audit
```

The gate records eleven candidate-bound phases under
`test-results/direct-media-providers/<candidate>/local`: full check, frozen provider compatibility,
provider contracts, focused integration tests, coverage,
20 async lifecycle repeats, Electron settings E2E, desktop build, package
verification, native smoke, and production scan. Evidence is valid only for a
clean committed `HEAD`, one safe snapshot and generation, exact phase/output
hashes, and a maximum age of 24 hours. The gate requires at least 85% direct-provider
lines and 80% branches and rejects legacy runtime material, vendor SDK imports,
test grants/fixtures, credentials, signed URLs, and sibling-repository paths
from production output.

`LOCAL_PASS / DEFERRED_NOT_RUN` is intentionally local-only. The direct-media provider gate never
pushes, dispatches a workflow, or claims trusted CI; cross-platform GitHub
Actions remain deferred until the consolidated migration candidate is ready.

### Speech-provider runtime candidate gate

The speech-provider capability binds Edge and reviewed ComfyUI Speech to immutable task Provider leases
and seals the complete offline desktop path behind one clean-candidate gate:

```bash
pnpm speech-providers:gate
pnpm speech-providers:audit
```

The gate records ten exact phases under `test-results/speech-providers/<candidate>/local`:
full check, Speech contracts, focused runtime tests, coverage, 20 repeats,
Provider settings plus Quick Create E2E, desktop build, package verification,
native smoke, and production scan. Coverage must reach at least 80% branches
and 85% functions, lines, and statements. Every repeat records zero external
connections, zero paid operations, and the exact safe-result digest.

Evidence is bound to one committed `HEAD`, safe snapshot, generation, phase
order, output SHA-256, and 24-hour freshness. The package gate also verifies
the reviewed `ws@8.21.0` source/license material and rejects an unbundled `ws`
runtime import. `LOCAL_PASS / DEFERRED_NOT_RUN` remains local-only: the speech-provider gate never
pushes or dispatches GitHub Actions, and the provider platform remains incomplete until provider verification and
deferred trusted evidence pass.

### Provider verification release-candidate evidence gate

Provider verification consolidates the offline Provider matrix and release boundary into one
clean-candidate local gate:

```bash
pnpm provider-verification:gate
pnpm provider-verification:audit
```

A successful final local run reports `LOCAL_PASS` while trusted artifacts are
still absent as `TRUSTED_EVIDENCE_BLOCKED`; local success is never trusted
completion. The final manually dispatched release workflow must bind the same
candidate to the package targets `darwin-x64`, `darwin-arm64`, and
`win32-x64`, plus one separately budget-approved DashScope media smoke. Its
repository secret is named `DASHSCOPE_API_KEY` and is never accepted through
source, command arguments, logs, or chat.

The media lane retains only redacted, attested JSON evidence. The policy marker
`NO_GENERATED_MEDIA_RETAINED` means generated video, decoded output, prompt,
Provider response, signed URL, request identifiers, and credentials are removed
before artifact upload. The protected `desktop-build.yml` workflow remains the
authoritative current operating and attestation contract.

## Packaging

Ordinary local desktop packages are unsigned and are never publication
candidates. The current-host package gate uses the native architecture. Signed
macOS x64, macOS arm64, and Windows x64 distributables are reserved for the
protected release workflow and are built once per target.

```bash
pnpm package:current
node scripts/verify-package.mjs release
node scripts/verify-package.mjs --smoke release
```

## Developer Verification

For ordinary onePix development work, run the task verifier once after the
final code change:

```bash
pnpm verify:task
```

It selects proportionate checks from the changed paths and writes
development-only feedback. See [Development verification](docs/development/verification.md)
for the Focused, Task, Integration, and Candidate levels, options, escalation,
and reporting rules.

## Release Hardening Release Operations

Run the complete Release Hardening gate only from a clean committed candidate:

```bash
pnpm release-hardening:gate
pnpm release-hardening:audit
```

The expected local audit state before the final protected workflow is
`LOCAL_PASS / TRUSTED_DEFERRED`. Remote publication remains deferred until Agent Creation
and the final post-Agent-Creation local gate are complete. The gate includes a canonical
candidate-bound `update-fixture.json`; protected target collection additionally
requires byte-bound `target-verification.json` plus protected lifecycle,
startup, performance, and stability reports before attestation.

- [Release candidate runbook](docs/release/release-candidate.md)
- [Signing and notarization](docs/release/signing-and-notarization.md)
- [Lifecycle and rollback](docs/release/lifecycle-and-rollback.md)
- [Update channels](docs/release/update-channels.md)
- [Recovery and performance evidence](docs/release/recovery-and-performance.md)

## Agent-Assisted Creation

Manual one-click creation and Agent creation use the same work documents,
resource owners and deterministic Pipeline. Agent offers three policies:
direct completion without mandatory reviews, approval of an exact saved plan
followed by continuous execution, and interactive creation with the selected
stage review policy. Current forms, conversation, previews and settings remain
the entry surfaces. See [Agent creation and resources](docs/agent-planning.md)
for authority, files, research, recovery and CLI boundaries.

Styles describe presentation, Knowledge supplies source evidence, Memory holds
stable preferences, and Skills describe bounded methods. Their versioned
catalogs and validation/publication lifecycles are shared by settings and
authorized Agent conversation; there is no fixed catalog count. Custom Skills
require execution/judgement evidence before publication. System resources stay
read-only, and updates to current defaults do not rewrite historical work pins.
Authorized ordinary resource/file/research conversations can preserve a waiting
review or completed video without automatically generating another video.

Desktop Utility and the delivered CLI instantiate the shared
`@onepix/node-engine` host. Durable versioned intents bind the original message,
work, model decision, operation and receipt to finite cumulative authority.
UNKNOWN operations retain their original allowance and are lookup-only on
recovery. Registered research/import owners can collect permitted source
content into task resources; models receive no unrestricted filesystem,
browser, Provider-secret or media-kernel access.

Validate a current command request without effects, or inspect paginated
capabilities through an explicitly configured local host:

```bash
pnpm agent:cli validate create path/to/create-request.json
pnpm agent:cli --host path/to/installation.json capabilities
```

Run the consolidated Release Hardening/Agent Creation local candidate gate from a clean commit:

```bash
pnpm agent-creation:gate
```

The gate runs typecheck, deterministic-core boundaries, the Release Hardening gate, agent-skill checks,
six-mode evaluation, the Agent Creation production scan, the Agent Electron E2E, local
packaging, supply-chain checks, and the candidate-bound audit. Do not
dispatch GitHub Actions from this command. See
[Agent Creation Local Verification](docs/release/agent-creation-local-verification.md) for the exact
sequence and protected-CI policy.
