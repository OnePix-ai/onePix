# Adaptive planning feedback and conversational recovery

**Goal:** Correct the native continuity planning route, let the existing bounded
planner repair loop observe finite validation failures, and replace the standalone
Replan card with creator conversation recovery or a concise conversational notice.

**Observed failure:** Actual stored work requires short-drama while submitted and
resolved planning requests select standard. Four saved planner sessions failed
deterministic validation twice each. Their observer retained only `unexpected`;
no rejected raw response or Zod path was retained. Do not infer missing user intent
from that generic failure.

## Changes and ownership

- Routing worker: creation-service submitted route, Agent service native skill
  selection, coherent native plan/no-tool contract, locked native clocks, and
  focused real preparation/validation tests. Ordinary pipelines retain guards.
- Feedback worker: versioned finite planning feedback contract, existing adapter
  and coordinator retry observations, normalizer diagnostics and direct tests.
- Creation worker: typed planning.observation journal/turn, original-user
  provenance, compaction retention, same-continuation wakeup without quota reset,
  and deterministic ready-to-none behavior after exhausted planning repair.
- Root: idempotent failure handoff from accepted Generate into creator, no model
  dispatch on Get, immutable failed attempt preservation, conversation UI, final
  integration verification and review.

## Invariants

- Keep existing planner retry ceilings and provider-managed tool no-replay.
- Reuse original scope, source proofs, budget, cancellation and deterministic
  pipeline admission. No automatic approval or replay of media generation.
- Failure feedback is a typed host observation, never a fabricated user message
  or assistant response. Assistant replies require actual model decisions.
- Finite diagnostics contain closed guards/schema-owned paths, not rejected
  values, arbitrary issue prose, secrets or stack traces.
- Exhausted repair may inspect/repair and answer conversationally. Only genuinely
  unresolved user choices should become slot questions; internal schema facts do
  not establish that user input is missing. No extra full planning loop is added.
- Exact transport recovery, cancelled/unknown actions, and new intent authority
  remain distinct. Old ready replies never become authority to replan repeatedly.

## Verification

Run failing cases before changes and affected direct regressions after the final
code. Cover route/skill/native plan coherence, finite feedback propagation,
budget/cancel/managed no-replay, durable failed-plan handoff/idempotency/restart,
conversation clarification/ordinary send and absence of the standalone Replan
button. Complete TypeScript, desktop build and independent review. Do not run
full E2E, paid generation, packaging or release/performance gates: these are scoped
development checks, not Candidate or trusted release evidence.

## Repair-branch verification before main integration

- Final contracts/runtime/coordinator/conversation integration: 8 files, 264
  tests passed. Final conversation UI/handoff tests: 3 files, 178 passed.
- Final original Generate/restart/provider refusal/native route/budget seam:
  11 selected tests passed. Native route/work/continuity/normalizer/validator:
  151 tests passed; 12 direct service/standard/Batch/model/budget controls passed.
  Sets overlap and are not a single combined suite total.
- Creator/journal direct regressions: 330 passed before the final mode relevance
  filter; 6 focused binding/compaction/direct/approved cases passed after that
  final change. No repeated full suite was used to inflate coverage claims.
- Strict TypeScript and desktop build passed. Source review found and corrected
  adopt/transform dependency false positives, implicit adoption false negatives,
  and non-decode provider errors misclassified as known malformed output. Final
  independent review found no remaining blocker.
- Exact actual saved revision-4 work passed read-only snapshot projection and
  production-digest comparison: two original locked 75-frame shots, 150-frame
  1080x1920@30 output, five requirements, one preparation subject, and four visual
  associations preserved. Original record bytes were unchanged.

## Verification after main integration

Integrated main `ae743a38`, retaining its co-visible voiceover, canonical
`current_work_ref`, source-reference and cancellation behavior. Conflict
resolution keeps the new planning observations and detailed native continuity
guards alongside those changes. The generated-only global style allowance is
shared by planning and native admission; adopted/transformed source authority is
not broadened.

- Contracts/runtime/coordinator/conversation integration: 8 files, 274 passed.
- Conversation UI and automatic planning handoff: 3 files, 178 passed.
- Native work/route/clock/continuity/validation: 8 files, 181 passed.
- Work-reference diagnostic, bounded voiceover paths, adapter/coordinator and
  session/bridge controls: 116 passed. Creator feedback, compaction, mode and
  upstream reference/voiceover controls: 22 selected tests passed.
- Exact Generate failure/restart/provider refusal/native route/budget seams:
  11 selected tests passed. These sets overlap; they are not a combined total.
- Strict TypeScript and desktop build passed after the final implementation
  changes. No full suite, paid generation, E2E, packaging or release gate was run;
  the change was verified with affected development checks and direct regressions.

## Retained source-authority limitation

The saved task's catalog entries are ordinary media. Native subject reuse still
requires verified subject/view provenance or approved workspace-source evidence.
This change preserves exact original references and validates actual reference
consumption; it does not manufacture that authority or convert catalog entries.
No paid generation or end-to-end video-quality claim is made.
