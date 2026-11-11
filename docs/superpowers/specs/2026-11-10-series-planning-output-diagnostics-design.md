# Series planning output diagnostics

Status: approved by the user on 2026-11-11; implemented and verified with direct regressions, type checking, and the desktop build. Live series validation is pending. Previously deferred after a later request produced a parseable candidate. Review then found concrete execution-admission defects; see `2026-11-10-series-planning-admission-design.md`. The historical output truncation hypothesis remains unproven and is not a reason to increase allowances.

## Intent and evidence

The existing series execution kernel already supports a shared series parent and independent episode work. The immediate production blocker is earlier: completed planning responses fail decoding before a candidate can be reviewed. Both configured planning models have now encountered this boundary. The current public result, `model_output_invalid_json`, cannot establish whether the provider truncated its output, refused, returned no text, or returned malformed JSON. Output truncation is a hypothesis, not a confirmed root cause.

The adopted-view planning projection has been repaired and verified in a real submitted request. This proposal does not replace that work or change the current parent/episode execution model.

## Approaches

1. **Recommended: add bounded response diagnostics, then fix the evidenced cause.** This is a small change at the existing shared model-response boundary. It provides the missing evidence before changing output allowances or workflow contracts.
2. Build staged series planning immediately: outline/shared assets, then one planning call per episode. This may reduce response size and improve recovery, but it changes planning contracts before the present failure is understood. It requires a separate design if diagnostics establish that it is necessary.
3. Continue repeating the same full-plan requests or extend timeouts. Repetition does not distinguish decoding failures, and timeout increases do not repair a completed invalid response.

## Proposed change

- Distinguish truncation, refusal, empty output, invalid JSON, and downstream schema rejection at their actual boundaries. Preserve the existing strict JSON and schema checks.
- Carry only bounded, validated metadata: a recognized completion-reason enum, response/content byte counts, reported token counts, the requested output allowance, and the failing boundary. Unknown values remain unknown; upstream arbitrary text does not become a diagnostic.
- Record no provider response text, prompts, credentials, image bytes, filesystem paths, or arbitrary headers. Existing task error/status surfaces display a short actionable reason.
- Do not repeat an identical output request after a proven output-limit stop. Keep cancellation, original request identities, current approval scope and cumulative budgets authoritative.
- After observing the real cause, apply a focused correction within the existing workflow and model's verified capabilities. An output allowance change must be supported by evidence of the model/interface limit. No supplier-specific exception or speculative increase is included.
- If the evidence instead requires staged episode planning or another workflow capability, submit that design for approval before implementing it.

## Constraints and size

This is a localized reliability change in shared model ports/provider response decoding and planning error propagation, with an existing-surface message update if needed. It does not add a new page, change task hierarchy, create another runtime, relax source authority, or change the shared ten-minute default/thirty-minute maximum timeout policy.

Preserve all existing work, failed attempts, source files and generated media. Continue the current film task through onePix after validation; no direct provider or media-kernel bypass is permitted.

## Validation and acceptance

Use test-first cases for each completed-response classification and hostile metadata/redaction. Prove that valid JSON remains accepted, truncated output is rejected accurately, identical truncation retries stop, and unknown/network outcomes retain their current recovery rules. Run direct provider/planning regressions, TypeScript checking, and the desktop build; full release gates are outside this small change.

Finally, reproduce the series planning request through onePix and inspect the bounded result. A successful code test is not a completed episode: production remains open until the three independent sub-minute films are generated and checked, or a separately approved capability change is required.
