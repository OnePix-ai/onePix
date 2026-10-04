# onePix explicit asset-reference resolution

**Spec:** `docs/superpowers/specs/2026-09-07-interactive-agent-creation-design.md`, sections 2, 14 and acceptance 13.

**Goal:** Remove the current full pipeline's silent first-asset fallback while the shared creator/entry integration proceeds. A missing or ambiguous scene reference must identify the affected scene and stop before producing media with an unrelated asset.

## Global constraints

- Keep current navigation, one-click and approved-plan full pipeline entry points; this task changes selection correctness inside their existing media planning step.
- Retain exact opaque resource-ID selection and unique display-name selection. An unknown or ambiguous reference cannot silently select the first asset.
- Failed selection leaves the scripted context and progress unchanged; a corrected reference can be replanned normally. Do not retry the same bad reference automatically.
- Error records contain the scene number and a safe missing/ambiguous reason, not untrusted raw references or filesystem paths.
- No user-data edits, paid calls, commits or legacy source changes. Remove the obsolete fallback test and replace it with current behavior tests.

## Task 1: Fail explicitly for unresolved or ambiguous scene media

**Files:** `packages/pipelines/src/asset-based/steps/plan-visuals.ts`, `packages/pipelines/test/asset-based-planning.test.ts`; add a focused helper in the existing state module only if needed.

Write the failing tests first. Keep exact ID precedence over display names, accept a unique name and reject an unknown reference. Duplicate display names are already rejected by `assetListSchema`; preserve that boundary rather than adding an unreachable ambiguity resolver. An ID-shaped missing resource reference must not be reinterpreted as another resource's display name. Include a valid early scene and invalid later scene to prove no partial context/progress mutation. After replacing the invalid reference with a known ID, verify the selected actual resource and unchanged unrelated scene. Validate failure records through the existing domain error schema and avoid raw reference text.

Implement the smallest explicit resolver in the current planning step. Use existing `WORKFLOW_FAILED` error records with a safe scene-local message and `retryable: false`; this reports a repairable input selection issue without suggesting automatic provider retry. Preserve deterministic order, durations, narration and frozen context semantics.

Run the focused failing test(s), then the asset-based planning/production/post-production/setup direct regressions and typecheck after the final code change. Independent scoped review is required. The shared creator's stable-shot error cards and actual preview/export version equivalence remain later integrations; this task alone does not complete acceptance 13. Final aggregate verification remains required after the full integrated upgrade.
