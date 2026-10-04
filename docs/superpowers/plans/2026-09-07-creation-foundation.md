# onePix creation foundation implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Establish the work document and execution-policy contracts, and repair the existing full pipeline's title/output propagation as the first increment of the complete approved upgrade.

**Architecture:** Pure domain schemas and edit functions model current work independently of chat and runtime. Existing full-pipeline execution stays intact while output/title correctness improves; application persistence and engine integration follow in the next increment.

**Tech Stack:** strict TypeScript, Zod 4, Vitest, pnpm.

**Spec:** `docs/superpowers/specs/2026-09-07-interactive-agent-creation-design.md`, sections 4.1, 5, 6, 9, 14–15. Full upgrade tracking: `2026-09-07-agent-creation-upgrade.md`.

## Global Constraints

- Domain code uses no Node.js, Electron, React, provider SDK or storage implementation.
- Keep existing UI layout, direct generation and plan-review execution; no mandatory stage approval for those policies.
- User media and outside legacy sources are never deleted.
- Follow test-first runtime development. Run the smallest failing tests and direct regressions; controller runs final `pnpm verify:task` after all code changes and review fixes in this increment.
- No new dependency is needed. Export only the intended schema, types and pure domain operations.
- This increment is not completion of the full upgrade; no product UI advertises interactive creation before its engine is connected.

### Task 1: Work document, frame timeline, edit identity and execution policies

**Files:**
- Create: `packages/domain/src/creation.ts`, `packages/domain/src/creation-edit.ts`, `packages/domain/src/creation-policy.ts`.
- Modify: `packages/domain/src/index.ts` (explicit exports only).
- Test: `packages/domain/test/creation.test.ts`, `packages/domain/test/creation-edit.test.ts`, `packages/domain/test/creation-policy.test.ts`.

**Interfaces:**
- Produces `creationDocumentSchema`, `CreationDocumentV1`, `outputSpecSchema`, `OutputSpecV1`, `executionPolicySchema`, `ExecutionPolicyV1`, `creationStageSchema`, `CreationStage`.
- Produces `applyCreationEdit(document, edit): CreationDocumentV1` and `canAdvanceCreationStage(policy, stage, revision, confirmation): boolean`.
- Document has `schema_version: 1`, `id`, nonnegative `revision`, `brief`, `shots`, independent `audio_tracks`, `timeline`, `artifacts` and `resource_bindings`.
- Brief has title, objective, language, `output` spec. Output has `schema_version: 1`, even positive integer width/height, rational positive integer `fps: { numerator, denominator }`, positive integer `duration_frames`, nonnegative `duration_tolerance_frames`. Restrict resolution to 16..8192 each side and fps to 1..120 to match feasible media limits. Frame math uses safe integers.
- Shots have stable caller-provided `id`, intent, positive `duration_frames`, candidate artifact-revision refs, optional selected visual ref, optional caption and `locked` fields (`visual`, `duration`, `caption`). Narration is not required. Reordering changes the array order, never identities.
- Artifact revisions have unique identity `(id, revision)`, `kind` text/image/video/audio, SHA-256 digest, dependency refs, and controlled content: text for text artifacts; existing domain ArtifactRef for media. Every dependency/selected/candidate/timeline/audio ref resolves to the declared revision and expected media kind. Reject cycles and duplicate identities.
- Timeline has ordered clips with stable `id`, `shot_id`, artifact ref, integer `start_frame`, `duration_frames`, `source_in_frame`; independent audio clips reference audio or video's source audio, frame ranges and gain. Draft work may have no clips; a populated timeline must not reference absent shots or overrun target duration plus tolerance. Reordering a populated work recomputes visual start frames in shot order while preserving clip and shot identity.
- Resource bindings contain resource id, kind style/knowledge/memory/skill, revision, and optional target shot id. Locks and resources stay attached to shot identity.
- Execution policy is a strict discriminated union on `mode: direct | plan_review | interactive`, `schema_version: 1`. Direct authorization carries submitted input revision. Plan-review authorization carries approved plan revision or null (unapproved). Interactive carries optional `auto_advance_through` stage. Stages: brief, research, script, storyboard, assets, rough_cut, final.
- `canAdvanceCreationStage` returns true for direct, false for unapproved plan, true for approved plan, and for interactive only an exact `{ stage, revision }` confirmation or an authorized auto interval covering the stage. Automatic advance does not create confirmation records.
- Edits are a discriminated union using `expected_revision`: `reorder_shots` (complete permutation), `select_visual` (known matching candidate), `set_caption`, `set_duration`, `set_lock`. All target stable IDs. A real accepted edit increments work revision once; input document remains unchanged. Lock violations, stale expected revisions, missing refs and invalid permutations throw a typed `CreationEditError` with stable code. No mutable callbacks, clock, ID generator, disk paths, or provider work in pure edit functions.

- [ ] Write failing schemas/behavior tests. Fixture is a 600-frame, 30fps, 1080x1920 three-shot work with two image candidates and one local-video artifact. Include a valid silent work. Representative assertions:

```ts
expect(creationDocumentSchema.safeParse(silentWork).success).toBe(true);
expect(creationDocumentSchema.safeParse({ ...silentWork, shots: [shot, shot] }).success).toBe(false);
const reordered = applyCreationEdit(work, {
  type: "reorder_shots", expected_revision: work.revision,
  shot_ids: ["shot_3", "shot_1", "shot_2"],
});
expect(reordered.shots.map(shot => shot.id)).toEqual(["shot_3", "shot_1", "shot_2"]);
expect(reordered.shots.find(shot => shot.id === "shot_1")?.selected_visual)
  .toEqual(work.shots[0]?.selected_visual);
expect(work.revision).toBe(0);
expect(reordered.revision).toBe(1);
expect(canAdvanceCreationStage(interactive, "script", 3, { stage: "script", revision: 2 })).toBe(false);
expect(canAdvanceCreationStage(direct, "script", 3, undefined)).toBe(true);
```

- [ ] Run `pnpm exec vitest run packages/domain/test/creation.test.ts packages/domain/test/creation-edit.test.ts packages/domain/test/creation-policy.test.ts` and record missing-feature failures.
- [ ] Implement strict schema validation and pure operations. Use existing `sha256Schema`, media `artifactRefSchema` and Zod conventions. Reference resolution and dependency cycle checks operate on `(id, revision)` identity; no first-candidate fallback.
- [ ] Run the new tests plus `packages/domain/test/domain-schemas.test.ts` and `pnpm typecheck`. Fix only task-owned errors; report unrelated concurrent changes.
- [ ] Report changed files, exact commands/results, schema choices and risks. Controller reviews both requirements and code quality before accepting this task. Do not run release gates, commit other contributors' files or spawn more agents.

### Task 2: Propagate actual titles and output dimensions through the full pipeline

**Files:**
- Modify: `packages/pipelines/src/standard/steps/produce-assets.ts`, `packages/pipelines/src/standard/steps/compose-video.ts` if present (otherwise the actual located segment compilation step), `apps/desktop/src/utility/standard/services.ts` as needed.
- Inspect and modify only if the failing scenario requires it: `packages/media/src/planning/segment.ts`, `packages/media/src/contracts/media-job.ts`, `packages/application/src/standard/contracts.ts`, standard defaults and input preparation.
- Test: `packages/pipelines/test/standard-produce-assets.test.ts`, `packages/pipelines/test/standard-post-production.test.ts`, `apps/desktop/test/standard-services.test.ts`.
- Frame-rate propagation also touches `packages/media/src/contracts/frame-rate.ts`, `packages/media/src/planning/concat.ts`, `packages/media/src/node/media-executor.ts`, standard `steps/post-production.ts` and `steps/state.ts`; tests in `packages/media/test/planning.test.ts` and `packages/media/test/media-executor.test.ts` cover request/probe agreement and actual FFmpeg output.

**Interfaces:**
- Consume current `StandardSetupContext`/runtime's generated metadata, `StandardStaticPublicationRequest` parameters and current template descriptor canvas.
- Produce render parameters containing the actual generated or explicit title for templates declaring a title parameter; do not forward unsupported properties into strict template contracts.
- Produce segment/media requests preserving requested fps and template/output canvas, rather than implicitly falling back to 640x360. The new work output spec will become the common compiler source during engine integration; this patch fixes the current path immediately.

- [ ] Locate the generated title in runtime output; extend existing realistic pipeline tests to assert the rendered title and portrait output dimensions. Representative assertion:

```ts
expect(renderRequest.parameters.title).toBe("赤壁赋");
expect(segmentRequest.output).toMatchObject({ width: 1080, height: 1920, fps: 30 });
```

- [ ] Run focused produce-assets/post-production/desktop render tests and record the actual failure.
- [ ] Pass title only when the bundle supports it, giving current work/generated metadata precedence over sample defaults. Pass canvas dimensions to segment compilation through existing typed media port. Never alter user's text or stretch media without the existing fit policy.
- [ ] Run the direct regression set, including static text-only and generated image/video templates, requested fps and landscape/square/portrait canvases. Fix any mismatched old assertions that specifically required the defective behavior; retain media integrity and safety tests.
- [ ] Controller reviews diff and runs task verification after Task 1 and Task 2 changes are finalized. Record remaining output-duration/timeline integration in the full implementation ledger, without claiming the 60-second acceptance has passed yet.

Implementation evidence refined the frame-rate work: canonical codecs remain fixed, while `frameRate` supports finite 1..120 fps. The Standard input remains its existing integer fps schema. `planSegment`/`planConcat` accept an explicit rate, probe validation compares rational FFprobe evidence, FFmpeg filters/output flags consume the requested rate, and BGM preserves the existing video rate. Tests explicitly cover 24/25/60/120, invalid rates and equivalent rational evidence; a real 24 fps portrait segment→concat→BGM test verifies the final file. No claim yet of arbitrary-rational end-to-end creation or target-duration scheduling.

## Foundation completion

- [x] Task 1 reviewed and direct tests pass (100 domain tests; CLI loader correction also validated)
- [x] Task 2 reviewed and direct tests pass (218 direct tests, including actual 1fps/24fps media)
- [ ] `pnpm verify:task` passes after final code changes (the completed foundation run had 9,336 passing tests and one ordinary-test/candidate-evidence coupling failure; that coupling is now fixed and independently reviewed, aggregate re-verification awaits the current engine increment)
- [x] P1 implementation plan derives from actual foundation interfaces and keeps all full-spec requirements outstanding until verified (`2026-09-07-creation-session-engine.md`)
