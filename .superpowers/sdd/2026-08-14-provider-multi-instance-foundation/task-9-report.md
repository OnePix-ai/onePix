# Task 9 Report: Specialized and Agent-assisted exact selections

Date: 2026-08-15

## Outcome

- Digital Human, AssetBased, Image-to-Video, and Action Transfer current creation inputs are strict schema version 2 values.
- Every configurable Text, Speech, vision, image, video, and workflow use stores an exact profile/provider/model/workflow identity.
- Specialized Utility services resolve only the request selection against the retained task lease. Same-provider/model profiles remain independent, and missing, disabled, mismatched, or ambiguous identities fail closed before provider I/O.
- Agent availability and planning context carry a bounded, deeply safe capability catalog with exact profile identity and alias. The reviewed exact execution request is validated against that catalog and deeply frozen in the plan bundle.
- Private schema-version-1 readers recover only from a retained snapshot through the shared legacy resolver. Current package exports contain no permissive V1/V2 input union.
- Specialized Pipeline definitions recover retained V1 checkpoint input in memory and project the unchanged V1 source input back into every later checkpoint save.
- No Renderer selector or form implementation was added; that work remains Task 10.

## Inventory and approved atomic debt

Baseline: `893ec42`.

Initial atomic debt command:

```text
pnpm vitest run apps/desktop/test/asset-based-services.test.ts apps/desktop/test/digital-human-services.test.ts apps/desktop/test/digital-human-fixture-services.test.ts packages/pipelines/test/asset-based-production.test.ts packages/pipelines/test/digital-human-definition.test.ts --reporter=dot
```

Initial result: 5 files, 4 failed / 13 passed. The failures were the dropped Digital Human workflow `profile_id` and the empty/default-only Digital Human fixture lease.

Final result after adding Task 9 and review coverage: 5 files, 24/24 passed.

The initial production type inventory contained one Agent execution-start diagnostic, three direct Agent fixture diagnostics, and Renderer propagation diagnostics. Agent production/fixture diagnostics are now zero.

## TDD evidence

### Application contracts and retained recovery

- Initial current-contract RED: 4 files, 11 failed / 20 passed.
- Complete V2 behavior RED: 21 failed / 13 passed.
- Recovery API RED: 10 failed / 34 passed.
- Final Application matrix: 10 files, 116/116 passed.
- The four focused specialized contract files finish at 51/51 passed.

Tests cover required exact direct/workflow Speech, analysis, Text, image/video selections, same-provider profiles, strict package-local V1 readers, unique/zero/ambiguous retained resolution, source non-mutation, and deeply frozen recovered V2 views.

### Specialized routing and Pipeline recovery

- Image-to-Video and Action Transfer same-provider routing RED: 2/2 failed because provider/model-only equality produced ambiguity.
- Digital Human retained Text routing RED: 1/1 failed because the task default was used instead of the request profile.
- AssetBased exact planning/production RED: 1/1 failed because the legacy resolver rejected an exact profile selection.
- Specialized definition recovery RED: 5/5 failed because definitions parsed only current input and exposed no recovery/projection seam or retained-snapshot guard.
- Specialized definition recovery GREEN: 5/5 passed. Each family uses its real package recovery API and retained snapshot, preserves the original V1 input shape, does not mutate/freeze the source context, and projects no `profile_id` into the saved V1 input.
- Complete Pipeline matrix: 27 files, 458/458 passed.
- Specialized Utility plus History adjacency matrix: 6 files, 52/52 passed.
- Desktop IPC adjacency: 94/94 passed as part of the provider-core gate.

### Agent catalog, planning, and execution

- Initial Agent contract RED: 2 files, 4 failed / 15 passed.
- Presenter semantic RED: the Digital Human presenter incorrectly accepted a video-only catalog; the image-capability test failed before the correction and the focused pair passed afterward.
- Fixture-order RED: ambiguous direct capability entries incorrectly returned a candidate; the fixture now requires one exact direct match and the focused pair passes.
- Final Agent matrix: 23 files, 154/154 passed.
- Brief Task 9 affected matrix: 11 files, 111/111 passed.

The Agent matrix covers catalog bounds and deep safety, alias/profile preservation, duplicate same-provider profiles, workflow display identity, registry digest and trusted prompt propagation, all Standard/Batch/specialized consumed selections, catalog drift/mismatch rejection, deep plan-bundle freezing, and production/evidence/Skill audits.

### Independent review fixes

- Digital Human fixture exactness RED: 1 file, 5 failed / 2 passed. The old fixture replaced image/video selections, ignored Text selection, and did not guard direct Speech. The retained fixture lease now exposes the full direct catalog, validates exact profile/provider/model identity for all four capabilities, forwards the request selection unchanged, and finishes at 7/7 passed.
- AssetBased direct Vision RED: 2 files, 2 failed / 15 passed. A workflow-tagged analysis selection passed the Application contract and reached `resolveVision`. Both normalized/draft contracts now reject it and Utility rejects it before registry resolution; the pair finishes at 17/17 passed.
- Agent embedded-path RED: the focused catalog test failed while 10 tests were skipped because a path embedded after display text was accepted. Segment-aware POSIX, Windows-drive, and UNC detection now rejects embedded paths across alias/model/provider/workflow display identities while preserving a legal model ID such as `org/model-name`.
- Production-boundary regression doubles now validate the retained snapshot before provider calls. Digital Human covers wrong Text, presenter, direct Speech, and video profiles with zero underlying calls. AssetBased first demonstrated all four invalid attempts as fulfilled under permissive doubles, then upgraded the doubles so Vision, Text, direct Speech, and animation attempts all reject with zero underlying provider calls.

## Compatibility boundary

- `recoverDigitalHumanInputV1`, `recoverAssetBasedInputV1`, `recoverImageToVideoInputV1`, and `recoverActionTransferInputV1` accept only strict package-local V1 readers plus a retained snapshot.
- All provider/model matching delegates to `resolveLegacyCapabilitySelection`; no specialized Pipeline or Utility duplicates that matching logic.
- Direct V1 Speech and missing V1 Text use only the retained snapshot's exact default selection, then pass through the shared uniqueness resolver.
- Zero or multiple retained matches fail safely. Recovery never uses the current registry, current catalog, profile ordering, or a V1 current-submission shim.
- Current indexes export only V2 current input types/schemas plus explicitly named retained recovery APIs and retained-snapshot types.
- Checkpoint projection retains the original V1 source JSON while execution uses the recovered exact V2 view.

## Agent leakage and execution freeze

The plan-safe catalog permits only:

- alias;
- exact profile/provider/model identity;
- safe provider/model display identity;
- capability names;
- exact workflow ID/display identity when applicable.

Strict schema and serialization tests reject or prove absence of profile config, credential references/secrets, raw snapshots, endpoints, parameter schemas, local/absolute paths, task inventory, unrestricted metadata, accessors, cycles, oversize values, and control/bidirectional formatting characters.

The retained lease default Text selection chooses only the Agent's own planning model. Task execution selections come from reviewed catalog entries, are exhaustively validated by task kind and capability, and are not reselected from current defaults or a later catalog.

## Verification

```text
Brief affected matrix                     11 files / 111 tests passed
Application + contracts matrix            18 files / 321 tests passed
Complete Pipeline matrix                  27 files / 458 tests passed
Specialized Utility + History matrix       6 files / 52 tests passed
Complete Agent matrix                     23 files / 154 tests passed
Provider-core matrix                      35 files / 1058 tests passed
Provider-core external connections         0
git diff --check                           passed
Task 9 local TypeScript diagnostics        0
```

The first sandboxed provider-core attempt could not bind loopback and reported `listen EPERM`; it also identified six stale IPC fixtures, which were migrated. The authoritative rerun in an environment that permits loopback passed 1058/1058 with zero external connections.

Raw root `pnpm typecheck` intentionally reports only the approved Task 10 Renderer propagation debt: 13 diagnostics across 10 files.

- Renderer source: 9 diagnostics across 7 task-form/request files.
- Renderer-owned tests: 4 diagnostics across `asset-create-request.test.ts`, `digital-human-request.test.ts`, and `renderer-app.test.tsx`.
- Application, Pipeline, Utility, Agent, contracts, main process, preload, and other Task 9 local diagnostics: 0.

The normal non-writing Agent evaluation still rejects an uncommitted shared worktree as designed. The reviewed fixture-generation evaluation passed with 6 valid and 7 adversarial cases; its quality and security scores are both 1.

## Boundary audit

- Renderer production files modified by Task 9: 0.
- External runtime connections: 0.
- Repository-external implementation references or dependencies introduced: 0.
- New `.py` files or code introduced: 0.
- Provider-default, first-match, order-based, or current-catalog execution fallback introduced: 0.
- Controller-owned `progress.md` modifications: 0.
