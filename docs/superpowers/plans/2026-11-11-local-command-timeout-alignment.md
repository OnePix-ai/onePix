# Local command timeout alignment

**Goal:** Let a new Creator command use its original bounded dispatch reservation without the obsolete five-minute local ceiling.

An `assets.adopt` operation retained 8 of 11 entries without a final receipt. Its tool reservation was 1,830,000 ms, but the command returned `durable_command_reply_unknown` 301,141 ms after reservation. The v2 host's 300,000 ms local cap still fenced dispatch and revalidation. The partial operation remains preserved; a missing receipt supplies no source authority for the new task.

- [x] Add a runner regression using a real owned local mutation and a controlled clock. It succeeds after 300,001 ms under a new host grant, rejects at the dispatch ceiling, and honors retained smaller grants and reservations. Verify the failure before editing the policy.
- [x] Extend only the v2 local policy ceiling and new host default to `MAX_CREATION_DISPATCH_MS` (1,830,000 ms). Leave v1 bounds, saved grants, reservation checks, and provider timeouts (10-minute default, 30-minute maximum) intact.
- [x] Run the policy contract tests and directly affected runner regressions: 7 contract tests and 11 runner regressions passed. App build, restart, and integration remain with the coordinating agent.

Do not replay the partial adoption, infer image bindings from copied entries, or create a rebound input without a successful native adoption receipt and the corresponding current work artifacts.
