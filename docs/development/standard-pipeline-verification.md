# Standard pipeline Local Verification

## Scope

Standard pipeline local verification covers the frozen TypeScript compatibility Golden,
Standard and Batch boundaries, generation and IPC contracts, the production
Standard pipeline and Utility services, real media, task activity projection,
playback and resource import, and the production Quick Create Electron path.

The released onePix application and its Standard pipeline gate do not invoke legacy source implementation or a
sibling checkout. Compatibility is bound to
`tests/fixtures/compatibility/golden/manifest.json`: its exact SHA-256,
`schema_version`, and scenario count are recorded with each canonical run. The
repository's top compatibility manifest hash-seals those Golden manifest bytes
and every indexed scenario before the identity is accepted.

## Commands

Run the focused deterministic suite:

```bash
pnpm test:standard-pipeline
```

This command uses the frozen path array in `scripts/run-standard-pipeline-tests.mjs`, invokes
the resolved pnpm JavaScript CLI through the native Node executable with
`shell: false`, and installs process-local denials for Node
HTTP/HTTPS, fetch, net, and DNS. Exact `localhost` lookup is resolved to the
fixed loopback address for the Vitest runtime. Explicit loopback HTTP/net and
local IPC are allowed for Playwright's Electron control plane; every
non-loopback hostname and network transport remains denied. The suite succeeds
only when the aggregate external-I/O audit count is zero and the preload has
reported readiness.

Run ownership-scoped coverage:

```bash
pnpm test:standard-pipeline:coverage
```

The thresholds are lines 90%, statements 90%, functions 90%, and branches 85%.
Coverage runs through the same fail-closed process denial and readiness audit.
Coverage owns the Standard/Batch application code, generation contracts,
the standard pipeline and runner extension, Utility Standard and frame render
services, task event projection, playback/resource import, and Quick Create.
Generated output, type-only indexes/interfaces, and modules that predate the
standard pipeline are not part of this metric.

Run one canonical local candidate:

```bash
pnpm test:standard-pipeline:canonical
```

Canonical execution requires a clean tracked worktree and binds every command
to the full commit returned by `git rev-parse HEAD`. It runs, in order:

1. `pnpm test:compatibility`;
2. the focused Standard pipeline suite;
3. Standard pipeline coverage;
4. real Standard media integration;
5. `tests/e2e/quick-create.electron.spec.ts` with
   `ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES=1`.

Every Node/Electron command has an independent denial audit. A missing preload,
an invalid audit record, or any external-I/O attempt fails the command.

During development only, an explicit dirty override is available:

```bash
pnpm test:standard-pipeline:canonical -- --allow-dirty
```

The override does not change the candidate or evidence lane and is not valid
for release evidence.

Run the strict repeat gate:

```bash
pnpm test:standard-pipeline:repeat
```

The repeat gate computes the actual frozen compatibility identity once,
captures one clean candidate, runs exactly 20 canonical
attempts sequentially, stops at the first failure, and rejects any candidate
change or compatibility-identity mismatch. Each attempt gets a fresh run nonce.
Repeat deletes any stale attempt record before launch, validates the fresh
timestamp and strict canonical schema, and recomputes all five command-log
hashes. It writes the schema-version-2 `repeat-summary.json`, including that
identity, only after exactly 20 ordered PASS records exist for the same commit
and frozen manifest.

## Evidence

Local evidence is written atomically under:

```text
test-results/standard-pipeline/<candidate>/local/
```

Canonical JSON records the exact candidate, platform and architecture,
Node/pnpm versions, and compatibility identity (`manifestSha256`,
`schemaVersion`, and `scenarioCount`), plus command start/end times, exit
statuses, and SHA-256 hashes for command logs. The canonical and repeat-attempt
record shape changed, so they use schema version 2 and reject stale version 1
Python-shaped historical evidence. Each canonical execution stores logs in
`runs/<run-id>/`, then rechecks candidate identity and clean tracked state
immediately before atomically publishing the final JSON. A new invocation
invalidates any prior same-candidate final record before it starts. Repeat
attempts use `attempt-01.json` through
`attempt-20.json`; their ordered summary is `repeat-summary.json`.

`test-results/` is ignored and must not be committed.

Local evidence is never trusted and never packaged. The current protected Release Hardening
workflow independently verifies candidate, provenance, platform, workflow, and
target evidence before publishing release artifacts; it does not contain an
`standard-pipeline-audit` job.
