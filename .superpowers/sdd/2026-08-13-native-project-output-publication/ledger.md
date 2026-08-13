# SDD ledger — plan: docs/superpowers/plans/2026-08-13-native-project-output-publication.md

Plan base: 64384f1
Workspace: existing externally managed linked worktree, detached HEAD
Baseline: repository-wide pnpm test has pre-existing sandbox loopback EPERM and missing packaged FFmpeg/template asset failures; each task uses focused suites, typecheck, desktop build, native tests, and diff-check as specified.

- [x] Task 1: Versioned native protocol and Rust workspace
Task 1: fix round 1/5 (4 addressed, 6 open — action/ack gating, multi-artifact/zero flow, terminal errors, raw wire bounds, Unicode aliases, mandatory rejection matrix plus lease-mode regression; commits 0ee9bb6..dc05830)
Task 1: fix round 2/5 (Critical action/ack gating closed; 5 Important open — terminal validation paths, deserialized SHA validation, portable path aliases/characters, worst-case line/wire representability, mandatory state-machine rejection coverage; commits ea4f334..0d0f89b)
Task 1: fix round 3/5 (3 Important closed; 2 Important open — all counter-overflow paths must terminal-close, and accepted chunk framing must have a finite mathematically derived wire bound; commits 17578f1..1d146ea)
Task 1: fix round 4/5 PASS (all prior findings closed; canonical finite chunk framing, derived 790,669,865-byte wire cap, terminal counter arithmetic, and O(1) incremental hashing; commits 9ed2e30..02ae979)
- [ ] Task 2: Project lease, exclusive staging, and atomic no-replace publication
- [ ] Task 3: Packaged-helper manifest, resolver, and supervised TypeScript client
- [ ] Task 4: Durable publication intents and native ProjectOutputPublisher
- [ ] Task 5: Lease project relocation/removal and preserve project invariants
- [ ] Task 6: Retryable Agent Batch workspace rollback
- [ ] Task 7: Native build, target manifest, packaging, signing, and Linux lane
- [ ] Task 8: Foundation security gate and plan reconciliation
