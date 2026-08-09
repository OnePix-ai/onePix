# M7A Desktop History Data Plane Completion Audit

Updated: 2026-08-04

## Scope

M7A adds the secure desktop history data plane used by the future History
Workbench. Renderer receives only strict summaries, details, opaque media
references, and command results. Native paths remain inside Main and Utility.

This substage is locally complete only when a clean committed candidate passes
`pnpm m7a:gate`. M7B-M7D, M8, and M9 remain pending. Remote CI stays deferred
until all local migration development is complete.

## Delivered Behavior

- Current and M0 legacy task directories reconcile into one deterministic
  index without rewriting already canonical state.
- List provides deterministic statistics, filters, search, sort, pagination,
  and empty-page behavior.
- Detail projects all six migrated pipelines through strict path-free DTOs.
- Main grants short-lived task-bound media references only after revalidating
  artifact path, digest, size, MIME, purpose, manifest, and file identity.
- Legacy import accepts only the reviewed task files, preserves a read-only
  source, creates verified artifact records for copied media, and never
  overwrites a conflicting target.
- Export writes sorted stored ZIP entries with fixed metadata, stable JSON,
  verified streaming media, no events/checkpoints/provider state, and explicit
  no-overwrite or approved-replace semantics.
- Delete requires native approval for a terminal task, atomically commits via
  private trash, rolls back index failure, and revokes all prior media grants.
- Utility generation loss settles pending reads; a restarted generation serves
  fresh requests without duplicate mutation.
- Development E2E picker and approval hooks require both E2E mode and explicit
  fixture enablement. Packaged mode disables them for every environment value.

## Offline Compatibility

Run:

```bash
pnpm m7a:legacy
```

The command copies the pinned M0 fixture into two canonical isolated roots,
runs the real importer, repository, and projector twice, compares normalized
metadata, storyboard, detail, and import results exactly, and proves both
read-only source trees are byte-identical before and after.

Expected terminal output begins with:

```text
M7A_LEGACY_COMPATIBILITY_PASS
```

## Candidate-Bound Gate

Run only after committing all M7A changes and confirming a clean worktree:

```bash
pnpm m7a:gate
```

The gate rejects dirty or malformed candidates, stops at the first failure,
uses `spawn` with `shell: false`, and runs these ten local phases in order:

1. formatting
2. typecheck
3. full-vitest
4. legacy-compatibility
5. import-export-security
6. build
7. electron-e2e
8. production-scan
9. package-smoke
10. pnpm-check

Passing evidence is written atomically with mode `0600` to:

```text
test-results/m7a/<candidate>/local/gate.json
```

The `candidate` must equal the current 40-character `HEAD`, every phase must be
`PASS`, and the terminal line must be:

```text
M7A_GATE_LOCAL_PASS phases=10
```

## Completion Checklist

- [x] Current and M0 legacy tasks reconcile into one deterministic index.
- [x] Pinned M0 metadata and storyboard survive exact normalized projection.
- [x] Statistics, filters, sorts, search, pagination, and empty pages are deterministic.
- [x] Detail covers all six migrated pipelines and unknown legacy input safely.
- [x] Renderer history DTOs expose no paths, journals, checkpoints, credentials, or signed URLs.
- [x] Media grants bind task, path, digest, size, MIME, and purpose and revoke on deletion.
- [x] Legacy import preserves its source and never overwrites conflicts.
- [x] Imported legacy media receives a verified artifact manifest.
- [x] Export is byte-repeatable and excludes runtime-only or sensitive files.
- [x] Delete requires native approval, rejects active work, and cleans private trash.
- [x] Utility restart settles pending reads and serves fresh requests.
- [x] Production execution contains no legacy source implementation history runtime or packaged fixture authority.
- [x] Workspace builds allow only Electron, electron-winstaller, and esbuild.
- [ ] The final clean candidate has ten passing local gate phases.
- [x] The gate dispatches no remote CI.

The unchecked item is satisfied by immutable candidate evidence rather than by
editing this document after the gate, which would dirty and invalidate that
candidate.
