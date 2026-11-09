# Timeout audit and source-refresh recovery

The user requests a passing complete source-refresh native lifecycle check and a repository-wide timeout review. Insufficient timeouts may increase; no timeout may decrease. Preserve the existing dirty work, source photos, generated media, original receipts and native ownership guarantees.

## Evidence and approach

The retained native transition fixture from 2026-11-08 stopped sending heartbeats between 09:29:19.883Z and 09:38:55.091Z. `pmset -g log` records Idle Sleep for 579 seconds at exactly this boundary. The owner fixture still had time remaining; the action timed out after suspension. Increasing its deadline alone would leave the native ownership loss unresolved. Keep the lost-owner fences and add an execution-scoped macOS idle-sleep assertion to native test owners, releasing it after their original children drain. The desktop already has its own execution power guard.

Separately audit runtime, test and tool deadlines, including aliases and numeric defaults. Increase only budgets with a demonstrated mismatch: profile-bound connection/catalog RPCs, full-media decoding, and parent test/tool deadlines that cannot contain admitted child work. Keep user-supplied budgets, heartbeat intervals, cancellation grace periods, polling and debounce timings unless evidence identifies a defect.

Alternatives considered: blanket timeout inflation hides mismatches and prolongs hangs; weakening native heartbeat fencing risks ownership correctness. Scoped power protection plus evidence-based budget increases addresses both requested outcomes.

## Verification

Use real OS power-assertion and original-child lifecycle tests; rerun the complete 45-step native source lifecycle (not smoke), including move/trash/restore, retained history, revocation, digest changes and original lookup. Add focused tests for delayed valid provider/catalog replies, decode deadlines and parent budget composition. Run affected direct regressions, typecheck and desktop build. Record the complete timeout inventory and unchanged categories; do not claim release evidence or run unrelated release gates.
