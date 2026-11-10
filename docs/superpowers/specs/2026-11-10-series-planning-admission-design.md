# Series planning admission and host sealing

Status: approved by the user on 2026-11-10; implementation in progress.

## Intent and confirmed evidence

Continue production using the existing project, series parent, shared assets and independent episode tasks. The planning model has now returned a candidate that the application marks awaiting approval. Read-only checks of that exact candidate found these execution defects:

- The first episode's initial state and outline contain invented digests. The existing `createStoryStateSnapshot` computes a different value, and `compileEpisodeContext` rejects the candidate with `series_context_state_checkpoint`.
- After replacing only those machine-derived digests in memory, leaving story content unchanged, the real compiler still rejects it with `series_context_required_fact_missing`: the outline requires facts not yet known in its initial state. The model must correct that story dependency; the host cannot turn unknown facts into known ones.
- Every episode references a `courtyard-garden` scene, but the shared asset plan declares only the adopted character. The scene cannot be materialized by the existing episode continuity owner.
- Embedded episode templates contain a fabricated identity and the SHA256 of empty bytes. The normalizer currently resolves authoritative templates for standalone short-drama inputs, but does not cover embedded series episode recipes.

The current candidate has not been approved, and no media generation has been submitted. The adopted four-view projection is present and working.

## Approaches

1. **Recommended: complete host sealing and semantic validation before plan approval.** Derive machine-owned fields at the existing authoring boundary and reject incomplete creative references with precise feedback. This keeps the current workflow and deterministic execution kernel.
2. Ask the model to reproduce hashes and template digests through more prompts. This leaves machine-derived identities under model authorship and does not repair the admission boundary.
3. Build a new staged series/episode planning workflow. It may improve long-plan authoring later, but the present candidate already demonstrates that complete JSON can be produced. A new workflow is not required to fix these admission defects.

## Proposed behavior

- For a **new series authoring proposal**, authenticate freshness from the actual current-work owner, binding its id/revision/digest and confirming there is no committed state source that must be retained. Candidate fields, `state_source`, placeholder digests or user-supplied constraints alone cannot establish freshness. Compute the canonical initial story-state snapshot from its authored content and bind the outline to that exact digest before approval. Unknown ownership fails closed. Do not alter creative content or ask the model to calculate SHA256.
- Existing committed or referenced story snapshots retain their original authority: read and verify them; never repair a mismatched retained digest by recomputing it. Do not mutate a previous submitted goal, bundle, approval, task document or receipt in place.
- Supply the same authenticated host facts to new authoring in both plan-review and direct entry paths. Approved/admitted replay uses its immutable input and must not normalize or reseal it again.
- Reuse the existing authoritative native-template resolver for every embedded episode recipe. Bind the exact host catalog version/digest. Ambiguous or unavailable choices produce a selection error; a model's placeholder never becomes a resource reference.
- Extract/reuse the existing standalone short-drama authoring/reference checks for series episodes. The present series recipe is rebuilt from `.shape`, which drops standalone `superRefine` checks. Cover scene/instance/view references, identities, explicit duration and route requirements consistently, with bounded schema-owned issue paths for model correction. Reject missing creative definitions before approval; do not invent or generate them in validation.
- Compile explicit episode contexts before approval, including known-fact, selected-source and context-budget checks. For predecessor contexts, preserve the existing topology checks and reject only explicit contradictions in authored targets. `expected_changes` is non-exhaustive: missing targets cannot prove unknown/known state or justify a rejection. Do not apply or seal speculative transitions. Execution still recompiles against the actual verified predecessor commit. Return invalid story dependencies to the model rather than changing story content in validation.
- Preserve the adopted character's exact definition, recipe and verified source binding origin. Existing global read-only reuse, publication rules, budget accounting, cancellation/recovery and plan-review approval scope remain authoritative.
- Pure context compilation does not replace `verifySeriesSourceTexts`: retain its existing original-file authority and byte checks before script generation.
- Keep the existing page layout and review/execute path. The current one-click flow must use the same corrected admission boundary, without adding mandatory stage confirmations.

## Scope and validation

This is a bounded correction in series authoring normalization and shared production-reference validation, with focused planning feedback and regression tests. It does not add episode conversations, change the task hierarchy, introduce a second runtime, or change supplier timeout policy. The earlier output-diagnostics proposal is deferred.

Test first: valid new authoring seals into a context that passes the real compiler; a forged retained checkpoint fails; unknown required facts and invalid predecessor requirements fail before approval without changing their content; missing scene/instance/view references fail before approval; embedded templates resolve only to authoritative catalog values; valid shared asset reuse and both direct/plan-review entry paths continue to work. Run affected unit/direct regression tests, TypeScript checking and the desktop build. Do not run full release gates for this correction.

After approval and implementation, obtain a fresh corrected plan through onePix, review it, obtain any required image-transmission confirmation at the actual generation boundary, and produce/check the three separate sub-minute films. Preserve every original source, generated image, failed attempt and previous plan throughout.
