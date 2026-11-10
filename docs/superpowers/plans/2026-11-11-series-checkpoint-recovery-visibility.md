# Restore the existing series checkpoint recovery action

## Evidence and intended behavior

The first admitted production run stopped at `prepare_scripts` after `resolve_series` completed. It has the original admission, provider snapshot, input and durable checkpoint. No image or video stages ran. `DesktopCreationEntry.resume` already authenticates failed native series roots through `NativeSeriesHost.resumeRoot` and resumes the same task/checkpoint without creating a new input or budget. The current history projection marks only interrupted runs resumable, so a failed run with the generic non-retryable diagnostic hides the existing action.

Expose the existing manual recovery action for an authenticated creation-origin series run whose history contains the required original metadata and checkpoint progress evidence. Keep unavailable/incomplete history conservative. Do not change automatic retries, the diagnostic's `retryable` value, completed/cancelled/unknown runs, unrelated pipelines, original input, authorization, budgets or backend checkpoint/provider guards. Use the existing result panel and button.

This restores reachability of an existing capability within the user's authorized repair and production scope. It adds no production command, layout or approval stage.

## Plan and verification

1. Add failing projection and renderer regressions for the failed native series case, verifying the existing resume action receives the original task ID.
2. Add negative controls for missing original/checkpoint evidence, wrong origin/pipeline, unavailable history and terminal states that cannot resume.
3. Correct only the trusted resumability projection required by the existing button; preserve backend authentication and manual invocation.
4. Run affected history and renderer/direct recovery regressions, TypeScript checking and build. Independently review, merge/push under standing authorization, then resume the exact admitted root through onePix. Full E2E, packaging and release gates are not needed for this localized correction.

Preserve all failed attempts, user files and generated artifacts. A separate local-only finite-code diagnostic may locate the script-stage cause; it must be removed before the final normal build and must not become the deferred planning-output diagnostics feature.
