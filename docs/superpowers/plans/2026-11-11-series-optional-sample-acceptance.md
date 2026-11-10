# Restore direct series production without mandatory sample review

This is a correction to the existing product requirements in `AGENTS.md`, not a new workflow. One-click creation cannot require plan or stage review, and approved execution cannot add mandatory confirmations.

## Evidence and decision

`seriesProductionInputSchema.single_episode_acceptance` is optional, but the native owner rejects its absence during every series preflight. Both acceptance validation and sample discovery also require exactly two characters, one scene and three shots. These development-sample dimensions are unrelated to the requested production and independently block the current one-character, five-shot episodes.

Keep an optional reference to an actually accepted standalone sample. When absent, do not require a sample or an extra user review. When explicitly provided, retain the existing original-journal, current output/quality, project ownership, standalone admission and successful-run checks. Remove fixed character/scene/shot counts. Preserve the ordinary root authorization, budgets, source ownership, deterministic quality and delivery checks, and the optional user assessment UI and records.

Making another sample would impose the unwanted confirmation and change the user's production scope. Removing all assessment validation would discard useful correctness coverage. The optional, authenticated-reference behavior matches the existing schema and product policy.

## Implementation and verification

1. Add failing native-owner regressions for omitted acceptance and a genuine one-character/five-shot standalone sample; preserve rejection coverage for explicit forged, stale, wrong-project and unsuccessful references.
2. Correct the native owner and model-facing sample description. Update current skill instructions only where they incorrectly require the fixed pilot or mandatory review.
3. Run the affected assessment and series-host/production-command direct regressions. Run TypeScript checking and the desktop build after the final change. Do not run full suites, E2E or release gates for this bounded correction.
4. Review, merge and push under the user's standing authorization. Restart the currently idle app and resume the existing three-episode project through onePix.

Preserve all sources, media, failed attempts and assessment history. No supplier, timeout or media-generation route changes are included.
