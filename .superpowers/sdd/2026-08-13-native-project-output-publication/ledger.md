# SDD ledger — plan: docs/superpowers/plans/2026-08-13-native-project-output-publication.md

Plan base: 64384f1
Workspace: existing externally managed linked worktree, detached HEAD
Baseline: repository-wide pnpm test has pre-existing sandbox loopback EPERM and missing packaged FFmpeg/template asset failures; each task uses focused suites, typecheck, desktop build, native tests, and diff-check as specified.

- [x] Task 1: Versioned native protocol and Rust workspace
Task 1: fix round 1/5 (4 addressed, 6 open — action/ack gating, multi-artifact/zero flow, terminal errors, raw wire bounds, Unicode aliases, mandatory rejection matrix plus lease-mode regression; commits 0ee9bb6..dc05830)
Task 1: fix round 2/5 (Critical action/ack gating closed; 5 Important open — terminal validation paths, deserialized SHA validation, portable path aliases/characters, worst-case line/wire representability, mandatory state-machine rejection coverage; commits ea4f334..0d0f89b)
Task 1: fix round 3/5 (3 Important closed; 2 Important open — all counter-overflow paths must terminal-close, and accepted chunk framing must have a finite mathematically derived wire bound; commits 17578f1..1d146ea)
Task 1: fix round 4/5 PASS (all prior findings closed; canonical finite chunk framing, derived 790,669,865-byte wire cap, terminal counter arithmetic, and O(1) incremental hashing; commits 9ed2e30..02ae979)
- [x] Task 2: Project lease, exclusive staging, and atomic no-replace publication
Task 2: fix round 1/5 (1 Critical + 5 Important open — mount identity confinement, uncertain slot creation retention, independent idle/total deadlines, lock-entry replacement, closed native error categories/single terminal, boundary evidence; exact committed read-only recovery follows the approved design over the narrower Task 2 brief; commit a23324d)
Task 2: fix round 2/5 (prior Critical + 5 Important closed; 3 Important open — total watchdog must cover native actions/stdout, Windows stdin needs overlapped cancellation, and Unsupported/identity entry errors must retain strict NativeCode; commit 93813ab)
Task 2: fix round 3/5 (previous deadline/category findings partially closed; 5 Important open — watchdog terminal under commit/output contention, Windows inherited-pipe bounded I/O contract, Windows EOF classification, exact-probe adapter error propagation, and precise slot-ownership phase; commit ac2b1a3)
Task 2: fix round 4/5 (previous findings materially closed; 3 Important open — contiguous terminal sequence under a stalled nonterminal write, slot ownership uncertainty from successful mkdir until open/return, and Windows pending-I/O drain on cancellation/wait failures; commit 6b92874)
Task 2: fix round 5/5 (slot uncertainty and Windows pending-I/O lifetime closed; 1 Important open — a partially written Started frame must become permanently Abandoned instead of returning Idle and allowing a timeout terminal to corrupt the transcript; commit a6a4aef)
Task 2: BLOCKED after round 5 adjudication (partial-Started fixed in commit 32f0d72; one load-bearing Important remains — writer cleanup can overwrite watchdog-owned Prepared→Stolen state and erase the in-flight sequence, producing a non-contiguous timeout terminal; SDD breaker tripped, no Task 3 dispatch without human direction)
Task 2: human-authorized one-time exception (2026-08-14 — one bounded TDD fix for the Prepared→Stolen cleanup race, followed by fresh read-only spec and quality gates; no other scope and no reset of the five-round breaker)
Task 2: exception PASS / complete (Prepared→Stolen cleanup is ownership-conditional and preserves the stolen sequence; deterministic barrier regression; independent Spec PASS and Quality Approved with no Critical/Important; controller fresh fmt, clippy, focused 30/30, full native 95/95, supply-chain 262, and diff-check PASS; commit 454127d)
- [x] Task 3: Packaged-helper manifest, resolver, and supervised TypeScript client
Task 3: implementation dispatched (base a806d3a; brief task-3-brief.md; consumes reviewed native protocol/lease/publication from Tasks 1–2; report task-3-report.md)
Task 3: fix round 1/5 (3 Important open — production-callable test factory bypasses verified helper authority, publish/probe accept each other's success terminal, and kill/error can release the global permit without an observed child exit; commit e0e8504)
Task 3: fix round 1/5 PASS / complete (test bypass removed from production surface, success terminals operation-bound, permit release requires observed exit, manifest reads are preallocation-bounded; independent Spec PASS and Quality Approved with no Critical/Important; controller fresh focused 63/63, typecheck, desktop build, supply-chain 262, and diff-check PASS; commit 4a648ab)
- [x] Task 4: Durable publication intents and native ProjectOutputPublisher
Task 4: implementation dispatched (base 330daf2; brief task-4-brief.md; consumes Task3 mandatory durable acknowledgment callback and reviewed native outcome semantics; report task-4-report.md)
Task 4: fix round 1/5 (2 Important open — low-to-high marker reads can hide a concurrently inserted corrupt committed authority behind retained precedence, and create-only recovery enumerates the unbounded task directory instead of probing 32 fixed slots; commit 831ace2)
Task 4: fix round 1/5 PASS / complete (high-to-low stable append-only snapshot; authority-namespaced fixed 32-slot recovery with no directory enumeration; test-only timeout cascade fixed without production changes; independent Spec PASS and Quality Approved with no Critical/Important; controller fresh core+atomic 108/108, typecheck, desktop build, supply-chain 262, and diff-check PASS; commits 4560ad4, fd4295a)
- [x] Task 5: Lease project relocation/removal and preserve project invariants
Task 5: implementation dispatched (base 92a518b; brief task-5-brief.md; consumes the same reviewed NativeFsGuardClient/lease root used by Utility publication; report task-5-report.md)
Task 5: fix round 1/5 BLOCKED pending human architecture ruling (1 Critical — native lease deterministically drops after the 2-second idle-frame deadline while relocation picker/operation is open; Main has no liveness signal and may mutate after OS lock release; compliant fix reopens reviewed Tasks 2/3 lease protocol/client, while picker-before-lease conflicts with the approved Task 5 order; commit 5239ecb)
Task 5: human-authorized cross-task repair (2026-08-14 — reopen Tasks 2/3/5 for protocol 1.1 lease keepalive, observed lease-loss signal, and a fresh pre-mutation liveness fence; preserve picker-under-lease ordering and all prior native safety gates)
Task 5A: fix round 1/5 (3 addressed, 1 open — restore late separate-pipe-event trailing-frame coverage; commits 08cdd60..d15bd38)
Task 5A: fix round 2/5 (1 addressed, 0 open — later independent pipe event now proves observed asynchronous loss and cleanup; commit 988dac6)
Task 5A: controller verification stabilization (arbitrary 40ms slot-boundary sleep replaced by explicit cfg(test) post-mkdir/pre-open synchronization; scoped review Approved; commits 07fd2e5, 5543bcc)
Task 5A: minor (deferred): report preserves the superseded slot-path condition claim in chronological RED/GREEN history; the appended correction explicitly retracts it.
Task 5: PASS / complete (human-authorized liveness repair independently reviewed with no open Critical/Important; controller fresh native full 98/98, desktop Task5A 203/203, typecheck, desktop build, and diff-check PASS; commits df7e3ca..5543bcc)
- [x] Task 6: Retryable Agent Batch workspace rollback
Task 6: implementation dispatched (base 7ead93f; brief task-6-brief.md; consumes store-bound TaskWorkspaceOwnership retry semantics; report task-6-report.md)
Task 6: user-authorized lifecycle expansion (2026-08-14 — add a cause-free agent-planning retry classification, cleanup-only continuation, exact approval coalescing, and cancellation serialization so process-local rollback authority is reachable in production without exposing it)
Task 6: PASS / complete (aggregate rollback claims before await, deletes every exact ownership in reverse, retains only retryable receipts, sanitizes all outer errors, retries before validation/start, fences disposal/cancellation, and emits one execution/trace; independent rereview READY with no Critical/Important; controller fresh Agent+persistence 84/84, coordinator+session 17/17, typecheck, desktop build, and diff-check PASS; commit abf8d56)
- [ ] Task 7: Native build, target manifest, packaging, signing, and Linux lane
- [ ] Task 8: Foundation security gate and plan reconciliation
