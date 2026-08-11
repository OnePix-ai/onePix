# M6D Action Transfer Completion Audit

Updated: 2026-08-04

## Scope

M6D replaces the legacy Action Transfer flow with the pure JS/TS
`action-transfer@1.0.0` pipeline. Transfer uses the shared desktop task,
checkpoint, cancellation, resume, resource ownership, artifact publication,
and playback boundaries.

This stage is locally complete only when a clean committed candidate passes
`pnpm m6d:gate`. Remote CI remains deferred until the remaining migration
stages are implemented.

## Delivered Behavior

- One task-owned character image and one distinct task-owned reference video
  enter generation through secure single-resource selection.
- Utility resolves the real media bytes and derives
  `min(floor(reference duration), 30)` without trusting Renderer duration data.
- Reference-window duration and provider-request duration remain distinct in
  checkpoints, generation requests, characterization evidence, and output.
- Direct capability eligibility requires exact Action Transfer roles and a
  valid whole-second duration policy. Canonical ready `af-` workflows remain a
  separate eligible route.
- Direct and workflow execution share one strict output, recovery,
  verification, and final publication contract.
- Offline fixture services are available only in development E2E mode.
  Packaged execution rejects the fixture flag and uses Provider-backed task
  registration.
- Transfer is one compact responsive page with two path-free resource states,
  one activity surface, and no nested window.

## Characterization

Run:

```bash
pnpm m6d:characterize
```

The current gate replays the repository-owned frozen semantic observations
through the TypeScript five-stage runner twice. The comparator covers `action-transfer.duration-limit`,
the exact `30.9 -> 30 -> 10` duration decisions, semantic resource order, and
six reviewed security differences.

Expected terminal output:

```text
M6D_CHARACTERIZATION_PASS scenarios=1 network=0 paid=0
```

## Candidate-Bound Gate

Run only after committing all M6D changes and confirming a clean worktree:

```bash
pnpm m6d:gate
```

The gate rejects dirty or malformed candidates, stops at the first failure,
uses no shell, and runs these twelve local phases in order:

1. formatting
2. typecheck
3. full-vitest
4. characterization-repeats
5. media-fixtures
6. templates
7. build
8. visual
9. electron-e2e
10. production-scan
11. package-smoke
12. pnpm-check

Passing evidence is written atomically with mode `0600` to:

```text
test-results/m6d/<candidate>/local/gate.json
```

The `candidate` must equal the current 40-character `HEAD`, every phase must be
`PASS`, and the terminal line must be:

```text
M6D_GATE_LOCAL_PASS phases=12
```

## Completion Checklist

- [x] Production and offline fixture registrations use `action-transfer@1.0.0`.
- [x] Character image and reference video refs are strict, distinct, and task-owned.
- [x] Utility-owned probing derives a whole-second reference window capped at 30.
- [x] Reference-window and provider-request durations remain distinct.
- [x] Direct eligibility requires exact roles and an unambiguous duration policy.
- [x] Workflow eligibility accepts canonical ready Action Transfer workflows only.
- [x] Characterization repeats with exact `30.9 -> 30 -> 10` and no external calls.
- [x] Direct and workflow execution share strict output and recovery contracts.
- [x] The pipeline remains independently invocable without Agent-layer dependencies.
- [x] Cancellation and resume avoid duplicate accepted generation work.
- [x] Final playback is bound to the verified task-owned video.
- [x] Transfer is compact, responsive, path-free, and uses one activity surface.
- [x] Production scanning rejects legacy-source runtime material and packaged fixtures.
- [x] Workspace build scripts remain limited to Electron, electron-winstaller, and esbuild.
- [ ] The final clean candidate has twelve passing local gate phases.
- [x] No remote CI is dispatched by the gate.

The unchecked item is satisfied by immutable candidate evidence rather than by
editing this document after the gate, which would dirty and invalidate that
candidate.
