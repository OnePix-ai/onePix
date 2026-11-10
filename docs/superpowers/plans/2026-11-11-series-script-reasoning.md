# Repair series script JSON execution reasoning

## Evidence and scope

The first native three-episode root failed during prepare_scripts. Its first text call was recorded unknown with no result; original resume correctly prevents duplicating that call. Reconstructing the exact first request from the retained input/snapshot through buildSeriesScriptRequest, compileEpisodeContext and BoundedSeriesScriptAdapter reproduces the ledger request digest 9684870a9408a055427a5ebe585ed46df71a7e3ff9c079d6f2167189d84d5ac2. That exact request omits reasoning; the retained model has only an explicit-fast JSON capability observation. validateTokenPlanTextAuthority rejects that request before HTTP. Explicit reasoning validates with the same profile/model. No provider call was used in this proof.

Restore the existing text execution convention: carry the retained provider snapshot reasoning default into the bounded series adapter and explicitly resolve absent mode to auto for JSON, with high effort. The planning model's separate fast choice must not be silently reused as execution policy. Keep compiled body bytes, selected script model, 8192 token limit, provider capability evidence, request sealing, accounting and unknown-call protection intact. No provider-specific exception, new setting, schema migration or diagnostics feature.

## Tasks

1. RED: focused adapter assertions for explicit auto default and supplied fast/deep, native host test for retained snapshot policy, and stub-only JSON authority regression with explicit-only capability evidence.
2. Implement narrow host/adapter parameter propagation using existing TextReasoningMode types.
3. Run affected adapter/native script root regressions, typecheck, build; independent review; no broad E2E/release gates for this localized fix.
4. Merge and push the tested fix. Preserve old uncertain operation; use normal onePix UI to explicitly start a new production operation under the user's existing authorization. Do not mutate/relabel/reuse the unknown call.
5. Continue real production and verify all three deliverables. Any temporary compiled-only diagnosis must be removed before final normal build.
