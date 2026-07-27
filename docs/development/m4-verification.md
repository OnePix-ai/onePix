# M4 Local Verification

## Scope

M4 local verification covers the reviewed Python/TypeScript semantic Golden,
Standard and Batch boundaries, generation and IPC contracts, the production
Standard pipeline and Utility services, real media, task activity projection,
playback and resource import, and the production Quick Create Electron path.

The Python behavioral referee is pinned to commit
`848b054e4fae40dabc62ec58e960b573e83793ac` with manifest implementation
`python-0.3.0`. The local gate verifies the snapshot contents against that Git
tree before running characterization. Python remains test-only and is not
included in the onePix application.

## Commands

Run the focused deterministic suite:

```bash
pnpm test:m4
```

This command uses the frozen path array in `scripts/run-m4-tests.mjs`, invokes
Vitest with `shell: false`, and installs process-local denials for Node
HTTP/HTTPS, fetch, net, and DNS. Exact `localhost` lookup is resolved to the
fixed loopback address for the Vitest runtime; every external hostname and
network transport remains denied. The suite succeeds only when the aggregate
external-I/O audit count is zero.

Run ownership-scoped coverage:

```bash
pnpm test:m4:coverage
```

The thresholds are lines 90%, statements 90%, functions 90%, and branches 85%.
Coverage owns the M4 Standard/Batch application code, generation contracts,
Standard pipeline and runner extension, Utility Standard and frame render
services, task event projection, playback/resource import, and Quick Create.
Generated output, type-only indexes/interfaces, and pre-M4 modules are not part
of this metric.

Run one canonical local candidate:

```bash
pnpm test:m4:canonical
```

Canonical execution requires a clean tracked worktree and binds every command
to the full commit returned by `git rev-parse HEAD`. It runs, in order:

1. pinned Python characterization;
2. Python Ruff;
3. the focused M4 suite;
4. M4 coverage;
5. real Standard media integration;
6. `tests/e2e/quick-create.electron.spec.ts` with
   `ONEPIX_M4_FIXTURE_CAPABILITIES=1`.

During development only, an explicit dirty override is available:

```bash
pnpm test:m4:canonical -- --allow-dirty
```

The override does not change the candidate or evidence lane and is not valid
for release evidence.

Run the strict repeat gate:

```bash
pnpm test:m4:repeat
```

The repeat gate captures one clean candidate, runs exactly 20 canonical
attempts sequentially, stops at the first failure, and rejects any candidate
change. It writes `repeat-summary.json` only after exactly 20 ordered PASS
records exist for the same commit.

## Evidence

Local evidence is written atomically under:

```text
test-results/m4/<candidate>/local/
```

Canonical JSON records the exact candidate, platform and architecture,
Node/pnpm versions, pinned Python identity, fixture catalog and Golden index
SHA-256 values, command start/end times and exit statuses, and SHA-256 hashes
for command logs. Repeat attempts use `attempt-01.json` through
`attempt-20.json`; their ordered summary is `repeat-summary.json`.

Absolute repository, Python environment, and temporary snapshot paths are
redacted from stored command output. `test-results/` is ignored and must not be
committed.

Local evidence is never trusted and never packaged. Only Task 14 CI/audit may
publish a trusted lane or package evidence after verifying candidate,
provenance, platform, and workflow identity.
