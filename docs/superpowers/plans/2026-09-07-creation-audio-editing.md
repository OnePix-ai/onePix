# onePix sound-track editing and protection

> Use superpowers:subagent-driven-development for scoped implementation and independent review. This is the P3b sound foundation, not completion of media rendering or the full upgrade.

**Spec:** `docs/superpowers/specs/2026-09-07-interactive-agent-creation-design.md`, sections 9–10 and acceptance scenarios 11–12.

## Global Constraints

- Preserve existing navigation, layout, one-click generation and approved-plan continuous execution.
- Domain/application remain independent of UI, SDKs and concrete storage. JSON work revisions are authoritative.
- Sound has independent timeline ranges; no narration is mandatory. Visual edits must not silently change existing sound.
- Existing immutable artifacts are retained. Explicit user-intent edit commands may change locks; model whole-document proposals cannot unlock or modify locked sound.
- This prerelease work may replace internal contracts directly. No compatibility fallback or media regeneration is required for adding typed sound metadata.
- Focused TDD and direct regression checks; aggregate verification remains parent-owned after integrated implementation.

## Task 1: Versioned audio editing and locked-track enforcement

**Files:** `packages/domain/src/creation.ts`, `creation-edit.ts`, narrow `index.ts` exports; `packages/domain/test/creation-audio.test.ts` and existing creation audio fixtures; `packages/application/src/creation/session-service.ts`, existing session tests; a focused restart case in `packages/persistence/test/creation-session-store.test.ts`.

Export the actual strict audio-track schema and type used by CreationDocument, with stable ID, explicit role (`narration`, `music`, `source`, `effect`), explicit boolean `locked`, and its existing ordered audio/video artifact clips and frame/gain fields. Source audio references an exact video artifact revision. Empty audio tracks and absent narration remain legal; kinds/ranges/unique clip identities remain document-validated. Update the three current test fixtures with actual role and lock values rather than weakening the schema or introducing compatibility defaults.

Extend the shared typed edit union with `upsert_audio_track` (full typed track), `remove_audio_track` (track ID), and `set_audio_lock` (track ID and boolean), each carrying expected document revision. An upsert preserves the existing track position or appends a new ID. A locked existing track accepts an identical no-op but rejects a changed track, including attempts to unlock via upsert; only `set_audio_lock` can change that lock. Removing a locked track rejects. Missing targets have a typed audio-track-not-found error. New/changed clips still resolve against the document's admitted artifacts, cannot exceed frame limits, and cannot duplicate another track's clip ID. Real edits increment the work revision once; no-ops do not. Inputs and unrelated shots, visual clips, resource bindings and artifact digests remain unchanged.

Whole-document proposals in CreationSessionService must retain every previously locked audio track exactly, including identity, role, lock, clip refs, timing and gain. The rational output frame rate must remain equivalent while sound is locked, because changing the frame clock changes the actual sound timing even with identical frame numbers. They also preserve the relative order of surviving existing tracks whenever any track is locked, because a renderer must not acquire a new mixing order silently. Additional unlocked tracks can be appended/inserted, and unlocked tracks can be removed without altering that relative order. Application proposal rejection is atomic with no receipt or state change. Explicit trusted unlock can precede editing; existing immutable revision/undo/redo logic restores actual track contents and locks without media calls. Runner and UI still must bind unlock commands to trusted user intent in the later entry integration.

Tests prove: independent source/music tracks without narration; targeted add/edit/remove preserving visuals; missing/duplicate/non-audio/out-of-range refs; locked no-op versus change/remove/unlock rejection; visual reorder/caption/duration edits preserve sound; whole-document lock bypass and reorder rejection; explicit unlock/edit; undo/redo after service restart restores the exact tracks and creates new revisions without mutating historical snapshots. Use the existing real temporary-directory session persistence for the restart case.

- [ ] Focused RED, implementation, focused GREEN and direct domain/session/persistence regression.
- [ ] Typecheck, relevant public import and whitespace check.
- [ ] Independent spec/quality review.

Remaining P3 requirements include source-relative anchoring controls, transitions/motion, deterministic timeline composition, measured media correctness, actual sound playback/mixing and the existing-page edit controls. This task does not claim those user scenarios complete.
