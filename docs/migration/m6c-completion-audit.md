# M6C Image-to-Video Completion Audit

Updated: 2026-08-03

## Scope

M6C replaces the legacy Image-to-Video flow with the pure JS/TS
`image-to-video@1.0.0` pipeline. The Motion route uses the shared desktop task,
checkpoint, cancellation, resume, resource ownership, artifact publication, and
playback boundaries.

This stage is locally complete only when a clean committed candidate passes
`pnpm m6c:gate`. Remote CI remains deferred until the remaining migration
stages are implemented.

## Delivered Behavior

- One to sixteen ordered, task-owned image resources are accepted; generation
  receives only the first image and the result records the ignored image count.
- Exact direct and workflow capability eligibility is derived from registered
  provider semantics rather than display labels or renderer heuristics.
- Provider submission, observation, recovery, verification, and final
  publication share one strict JS/TS service boundary.
- Offline fixture services are available only in development E2E mode.
  Packaged execution rejects the fixture flag and uses Provider-backed task
  registration.
- Cancellation and checkpoint resume preserve the task and do not duplicate
  accepted generation work.
- Playback authorization accepts only the verified, task-owned final video.
- Motion is one compact responsive page with an explicit first-image note, one
  activity surface, and no visible local paths.

## Characterization

Run:

```bash
pnpm m6c:characterize
```

The current gate replays the repository-owned frozen semantic observations
through the TypeScript five-stage runner twice. The comparator covers `i2v.first-image-only` and its five
reviewed differences.

Expected terminal output:

```text
M6C_CHARACTERIZATION_PASS scenarios=1 network=0 paid=0
```

## Candidate-Bound Gate

Run only after committing all M6C changes and confirming a clean worktree:

```bash
pnpm m6c:gate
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
test-results/m6c/<candidate>/local/gate.json
```

The `candidate` must equal the current 40-character `HEAD`, every phase must be
`PASS`, and the terminal line must be:

```text
M6C_GATE_LOCAL_PASS phases=12
```

## Completion Checklist

- [x] Production and offline fixture registrations use `image-to-video@1.0.0`.
- [x] Ordered image refs are strict, task-owned, image-only, and first-only at generation.
- [x] Direct eligibility excludes R2V, T2V, and video-edit capabilities.
- [x] Workflow eligibility requires one image, one prompt, and one video output.
- [x] Direct and workflow execution share strict output and recovery contracts.
- [x] Characterization repeats with zero network and paid calls.
- [x] The pipeline remains independently invocable without Agent-layer dependencies.
- [x] Cancellation and resume avoid duplicate accepted work.
- [x] Final playback is bound to the verified task-owned video.
- [x] Motion is compact, responsive, first-image explicit, and uses one activity surface.
- [x] Production scanning rejects legacy-source runtime material and packaged fixtures.
- [ ] The final clean candidate has twelve passing local gate phases.
- [x] No remote CI is dispatched by the gate.

The unchecked item is satisfied by immutable candidate evidence rather than by
editing this document after the gate, which would dirty and invalidate that
candidate.
