# M6B Digital Human Completion Audit

Updated: 2026-08-03

## Scope

M6B replaces the legacy Digital Human flow with the pure JS/TS
`digital-human@1.0.0` pipeline. The desktop route uses the same task execution,
checkpoint, cancellation, resume, resource ownership, artifact publication, and
playback boundaries as the other migrated pipelines.

This stage is locally complete only when a clean committed candidate passes
`pnpm m6b:gate`. Remote CI is deliberately deferred until the remaining
migration stages are implemented.

## Delivered Behavior

- Custom, product supplied-script, and product-name-only requests are strict,
  task-owned application contracts.
- The pipeline has exactly six ordered stages: setup, script resolution,
  presenter composition, speech synthesis, talking-video generation, and
  finalization.
- Direct and workflow Provider operations are normalized behind JS/TS service
  ports; the renderer never orchestrates Provider calls.
- Offline fixture services are available only in development E2E mode.
  Packaged execution rejects the fixture flag and keeps Provider-backed task
  registration active.
- Cancellation and checkpoint resume preserve the same task and do not
  duplicate completed registered work.
- Playback authorization accepts only the verified, task-owned final video.
- The Avatar route is one compact responsive page with one task activity
  surface and no visible local paths.

## Characterization

Run:

```bash
pnpm m6b:characterize
```

The legacy source implementation semantic reference and the actual TypeScript six-stage runner each
execute twice in isolated roots. The comparator covers:

- `digital-human.character`
- `digital-human.custom`
- `digital-human.product`

Expected terminal output:

```text
M6B_CHARACTERIZATION_PASS scenarios=3 network=0 paid=0
```

## Candidate-Bound Gate

Run only after committing all M6B changes and confirming a clean worktree:

```bash
pnpm m6b:gate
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
test-results/m6b/<candidate>/local/gate.json
```

The `candidate` must equal the current 40-character `HEAD`, every phase must be
`PASS`, and the terminal line must be:

```text
M6B_GATE_LOCAL_PASS phases=12
```

## Completion Checklist

- [x] Production and offline fixture registrations use `digital-human@1.0.0`.
- [x] Custom, product supplied-script, and product-name-only inputs are covered.
- [x] All three M0 Digital Human characterization identities are covered.
- [x] Direct and workflow image, speech, and video paths stay behind service ports.
- [x] Cancellation and resume are covered by unit and Electron tests.
- [x] Final playback is bound to the verified task-owned video.
- [x] The Avatar UI is compact, responsive, and uses one activity surface.
- [x] Production scanning rejects legacy-source runtime material and packaged fixtures.
- [ ] The final clean candidate has twelve passing local gate phases.
- [x] No remote CI is dispatched by the gate.

The unchecked item is satisfied by the immutable candidate evidence rather
than by editing this document after the gate, which would make that candidate
dirty and invalidate the evidence.
