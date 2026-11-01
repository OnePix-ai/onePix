# Successful tool loop repair

The live snowball task executed 45 successful tools (22 adoptions of the same two assets, 18 queries and 5 schema reads) without changing document revision 1 or creating shots. Its model context admitted only the latest ordinary result at high utilization. The durable completion projection omitted asset-adoption receipts. Failure recovery therefore never activated.

The repair keeps the current workflows and budgets:

1. Retain bounded, deduplicated adoption facts from exact journal links and the original adoption owner. Verify current task/scope, receipt identity and copied bytes; no source reopening, replay or writes during lookup. Context pressure cannot discard these facts silently.
2. Detect repeated successful semantic tool/input/result pairs within an unchanged work stage/revision. Adoption receipt IDs and remapped target digests are not progress when the same exact asset version is adopted again. Intervening query/schema reads and restart/compaction cannot reset repeats. A genuinely new productive result resets the repeat counter while retaining seen query/schema keys. Reuse the existing no-progress allowance, and pause with an explicit reason before another model turn. New human input may open a new success-loop epoch; the existing failure recovery and cumulative quotas remain unchanged.
3. Tell the model how to reuse these exact successful observations and progress to document/planning instead of rediscovering the same assets. Test high-context/restart retention and a bounded successful loop, plus a positive advancing workflow. Run focused tests and types/build only; no paid provider calls or full gates.

Only local temporary fixtures and a read-only projection of the live journal are used. Do not restart or mutate the cancelled production task automatically. Preserve all adopted media.

## Validation and review

- Read-only replay of the actual 415-event cancelled task pauses at sequence 36, after 4 model calls and 4 tool calls, rather than its recorded 46 calls. This replay does not dispatch tools or change user data.
- Direct recovery, view, durable-evidence, conversation and adapter regressions passed (142 tests); the final recovery and automatic-plan-handoff set passed (40 tests). A later pause must suppress any older plan-ready reply.
- Seventeen focused runner regressions passed. After the final review fixes, four runner checks passed again: successful-loop pause/restart, high-context durable evidence, context-fit refusal, and retained two-character evidence advancing to drafting and plan readiness.
- Review identified remapped receipt results evading repetition and genuinely new assets incorrectly counting as no progress. Both cases were reproduced with failing tests and fixed.
- Final TypeScript checks, desktop production build and generated JavaScript syntax checks passed. No full suites, release gates, packaging, E2E or paid model/media generation were run; the positive runner fixture verifies retention and planning, not live provider video completion.
