# Constrain generated series scripts to admitted slots

The revised text call returned four valid evidence quotes and included every admitted role and line ID. It also invented a second role, added five lines beyond the five admitted slots, and proposed extra knowledge and time transitions. The native script owner correctly stopped preparation before media dispatch.

The episode context compiler will describe the admitted roster and dialogue slots in the existing generated proposal JSON schema. The prompt will require exact role and dialogue IDs, dialogue order across scenes, and an assigned speaker where provided. It will tell the model to show and cite the requested state transitions and take their previous values from the provided state. The compiler projects prior values for those exact targets and records a missing fact as null. The native owner verifies the full script against the original slots and state.

1. Add compiler regressions for an admitted roster, ordered dialogue slots, zero dialogue slots, exact prior values, and the generic request without slots.
2. Narrow the roster and utterance JSON schema fields when slots are present. Preserve scene grouping and the generic proposal. If duplicate enum values would exceed the context byte limit, retain the full ordered slot list and the schema's count limits.
3. Run the directly affected compiler, adapter, and native script context checks. The parent handles type checking, build, and original checkpoint resume. The existing two provider receipts remain part of the original task's accounting.
