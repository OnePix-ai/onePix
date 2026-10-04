# onePix expressive timeline composition implementation

> Use superpowers:subagent-driven-development for task execution. This implements P3a–P3c against the approved v0.7 specification; contract/compiler fixtures alone do not complete the user-video scenarios.

**Spec:** `docs/superpowers/specs/2026-09-07-interactive-agent-creation-design.md`, sections covering CreationDocument, deterministic media execution, protected audio, local editing and acceptance6,8–13,15–17. Full master scope remains active.

## Global constraints

- CreationDocument and exact selected artifact/resource revisions own the current work. Preview and export compile that same revision; quality/resolution is an explicit output variant, never another editable timeline.
- Keep the existing page navigation, primary controls and preview areas. Entry Integration Task3 owns desktop editing/card placement; this plan provides real commands, preview/media ports and evidence for those controls.
- Every generated media operation runs through the deterministic pipeline kernel and existing guarded process/workspace/artifact owners. No model-generated shell/filter expressions, raw output paths or arbitrary cross-task references.
- Preserve direct one-click and one-approved-plan full execution without adding stage gates. Their existing full-pipeline callers must use the new composition behavior after migration; interactive work shares it.
- No narration is a valid choice. Source sound, music, narration and effects remain independent tracks with protected identity/trim/gain/locks. A visual replacement must not regenerate or erase unrelated audio.
- Missing dynamic capability, source stream, transition handles, fonts or oversized canvas is an explicit repairable failure. A still image, silent loop, auto downscale or frozen padding must not be reported as fulfilling an unmet authored requirement.
- Same operation ID/revision/digests reuses committed results; unknown outcomes reconcile original receipts. Late candidates cannot overwrite a changed or locked work.
- Internal prerelease schemas may be upgraded directly. Outside legacy stays read-only; preserve originals and all historical immutable media. Do not implement a hidden old-compositor fallback.
- TDD smallest meaningful RED then direct tests; aggregate verification only after final integrated upgrade. Actual media changes require their real FFmpeg/capability checks, with no paid provider or unrelated release/package suites unless verifier escalates.

## Reviewed predecessors and concrete gaps

- The reviewed domain work/edit/audio layer already provides integer-frame rational-clock output, stable selected candidates, independent track roles and lock/undo/proposal rules. It currently lacks authored motion, transition and envelope fields. Extend its canonical authority instead of interpreting arbitrary prose inside FFmpeg.
- ExactMediaTiming and exactSourceRangeFits, opt-in ffprobe decoded counts and real rational30-frame silent-fixture tests are complete in `2026-09-07-creation-media-timing.md`. Exact stream ticks alone do not prove CFR/gap-free frames or audible audio.
- Standard `produce-assets.ts` currently chooses media kind from `template_category` and invokes a template render for each scene. Standard post-production reads the selected template canvas. The earlier title/canvas/fps correction is reviewed, but the whole-film template still constrains picture strategy. New shot-level requirements and explicit output must drive this path.
- `media-job.ts` and FfmpegMediaExecutor currently support segment/concat/concatAudio/mixBgm, whose canonical video requires an audio stream. A silent timeline and full independent multi-track mixing need a separate honest job/output profile; do not relax old validators in a way that accepts malformed existing jobs.
- FfmpegMediaExecutor requires task-owned input refs and snapshots them into guarded TaskMediaWorkspace candidates. CreationDocument can reference real media from multiple producing stage tasks. Materialize scoped verified bytes under the new producing task using explicit import receipts, never rewrite an arbitrary ArtifactRef task ID.
- Cached host filters were inspected; runtime manifest/verifier currently promise a smaller old filter set. Extend actual required capability checks for introduced filters, preserving reviewed binary/configuration pins. Unsupported targets must fail clearly; local capability checks do not establish all-target release evidence.

FFmpeg xfade requires matched CFR/resolution/pixel format/timebase; trim/atrim do not reset timestamps, and amix normalizes by default. The compiler must explicitly choose timestamp reset and mixing policy. [Official FFmpeg filters documentation](https://ffmpeg.org/ffmpeg-filters.html#xfade), [amix](https://ffmpeg.org/ffmpeg-filters.html#amix).

## Task 1: Authorable motion, transitions and audio envelopes

**Files:** domain creation/edit modules and focused tests; narrowly extend application proposal/lock validation and its direct regressions. No provider, renderer, media runtime or resource owner changes in this task.

Define strict typed scene/timeline fields for visual requirement (including required motion), selected image pan/zoom parameters, supported cut/crossfade transitions bound to stable adjacent clip IDs, caption timing where needed, and independent audio fades/gain envelope/optional dialogue ducking. Keep numeric bounded values and frame times; no executable filter expressions. Ordinary static scenes remain representable. Reuse current caption authority rather than introducing two mutable copies of the same text.

A crossfade at cut frame t with d frames occupies [t-floor(d/2),t+(d-floor(d/2))). Core clips remain adjacent and non-overlapping; handles are renderer needs beyond each core source trim. Reject incompatible/nonadjacent/missing boundary IDs and overlapping transition windows. Reorder/remove/trim must either update explicitly requested dependent transition edits or return the affected IDs; never silently shift unrelated content.

Extend explicit work edits and whole-document proposal lock checks for these fields. Protected sound covers its envelope, source/trim, role and timing clock as well as gain; cross-track ducking dependencies cannot bypass a locked audible result. Editing visual motion/captions must preserve unrelated audio. Preserve stable IDs, no-op revisions and atomic failure behavior.

Tests: concrete dynamic requirement vs chosen still strategy, valid image pan/zoom, invalid coordinates, odd transition windows/internal dual handles, reorder/trim conflicts, captions with Chinese/symbol content, independent fade ranges/ducking references and locked-audio proposal rejection, undo/redo after real persistence. This task only defines authoring semantics; actual dynamic fulfillment comes from Task2/3 evidence.

## Task 2: Pure timeline compiler and supervised FFmpeg execution

**Files:** media strict composition job contract/planning module, FfmpegMediaExecutor integration, runtime capability manifests/verifier tests and direct real-media tests. Resolve actual Task1 types before writing its brief.

Compile validated frame timeline, supported typed visual style and verified input evidence to an immutable numeric media job. Normalize each source to the requested rational frame clock, canvas, pixel format and PTS; track exact source_in/duration and transition handle requirements. Include every selected input and exact digest in the admitted job. Gaps, unselected clips, unsupported frame/canvas ranges and insufficient actual source media produce precise diagnostics before publication.

Implement mixed image/video composition, explicit image motion, fixed-duration cuts/crossfades, independent audio selection/trim/position/gain/fades/envelopes/ducking, and legal output with no audio streams. Music looping is explicit authored behavior only; required motion cannot be repaired by looping or freezing insufficient video. Source audio must come from an actually inspected audio stream, not inferred from video kind. Choose explicit summation/limiting and padding/trim behavior without unexplained volume changes when track count changes. State sample/frame rounding policy and test it at rational fps.

Text must be rendered through controlled fonts/text files or existing measured render adapters, with shared safe-area/text-bounds evidence. Literal user text cannot become FFmpeg syntax. Actual title comes from work metadata and measured caption/layout rules; unsupported typography cannot claim visual application. Resolve style execution from typed rules, while optional layout recipes remain explicit per-scene choices.

Use existing task snapshots, candidate creation, cancellation/timeouts, diagnostics, byte verification and publish guards. Verify actual output dimensions/fps/frame count/stream count and relevant timing before an artifact receipt. Add exact optional-audio verification rather than claiming old two-stream canonical validation accepts silent output. Runtime required filters must match the new compiler and installed binary checks.

Tests use generated local fixtures and provisioned existing FFmpeg: mixed image/video with odd-length transition at integer/rational fps; exact authored total frames; absent/short handles fail; no-narration music video; silent video has no audio stream; source audio survives visual-only replacement; real fades/ducking envelope measurements; escaped Chinese title/text bounding; short/oversized/corrupt media and process failure/cancel publish nothing. Test compiler dependency/argv invariants without duplicating production computation in test expectations.

## Task 3: Scoped materialization and registered common composition pipeline

**Files:** application pure materialization/manifest ports if necessary, guarded persistence/artifact adapters, pipelines registration/compiler adapters and actual desktop runtime wiring; direct durable integration tests.

Admit immutable CreationDocument/output variant/resource bindings and compose through a registered deterministic pipeline. Resolve media from authoritative work/operation provenance, verify original bytes/digests, and materialize task-owned identical bytes with durable exact import receipts. Restart rebuilds manifest bindings from committed records; no current in-memory registry as sole authority. Reject other-project, unadopted, missing or changed source references. Imported source bytes and old outputs remain untouched.

Return original kernel receipt plus verified media and measured quality facts. Adopt only through reviewed session/application output rules; stale/locked revisions retain candidates. Preview/export version receipts explicitly identify work revision, source/typed-style digests, output spec and actual artifact.

Migrate existing standard and asset-based full-pipeline composition to this owner, retaining specialized pipeline/batch behavior and their typed public entry contracts. Direct generation and approved plan run continuously within original admission; choose each shot's media strategy from authored requirements and available capabilities, without a mandatory global template category deciding the whole film. Explicit recipe selection remains usable. Keep already selected user素材 and protected narration, and remove obsolete live routes once their callers use the shared compositor.

Tests use actual kernel/controller/session/artifact owners with counting generation ports: same admitted work produces real preview/export, restart does not repeat generation/materialization, changed payload reusing operation ID rejects, wrong-scope refs fail, publication interruption recovers, direct0gates/planoneapproval remain true. No production permissive grants or test model adapters.

## Task 4: Local repair, quality commands and actual acceptance outputs

**Files:** existing command registry/tool and creator runtime composition; real current-work preview/shot adapters consumed by Entry Task3; focused integration and targeted renderer/media acceptance fixtures. Coordinate transport/renderer edits with Entry Task3 owner.

Expose scene selection/motion/trim/reorder/caption/audio/style edits and bounded regeneration through shared work transactions. Build invalidation from actual immutable dependency refs; replacing the third shot may rebuild dependent composition but must preserve unrelated generated video/audio digests and avoid unrelated paid calls. Failed or cancelled regeneration leaves current output and late candidates inspectable; undo restores refs without replaying effects.

Quality checks read actual outputs for size/fps/duration, stream presence/source trim, motion fulfillment and text bounds. Separate deterministic checks from unperformed or unavailable model aesthetic checks. Repair plans name exact failed objects and only rerun dependencies. Do not synthesize a quality PASS from intentions or fake provider observations.

Produce and inspect a real 1080x1920,30fps,60s±1s short video with requested actual title; mixed image/video; no-narration music; silent variant; protected source/voice audio; third-shot replacement and preview/export identity. Use actual local fixture assets/counting generation boundaries where no paid provider is authorized, clearly distinguishing these from live-provider quality. Connect inline playable previews and existing editor actions through Entry Task3 without moving primary controls. Record artifact paths/digests/measurements and executed/omitted checks in acceptance tracker. Full user acceptance requires this integration, not just contract or ffprobe fixtures.

## Execution status

Tasks1–2 are implemented and independently reviewed within their authoring and numeric compiler/executor scopes. Task1fix1 and Task2fix1 resolved all blocking scoped findings. Task2 includes actual mixed media/audio/text/rational timing and60-second portrait development evidence; it does not complete production pipeline/UI acceptance. Task3 scoped materialization/commonpipeline preflight is underway; Task4 quality/local-repair/livepreview integration remains required. Root ResourceTask4 owns semantic style source/preview and trusted renderer receipt integration. Detailed baselines, checks, review rulings and remaining boundaries are in the SDD ledger.
