# Task 8 Report: Foundation security gate and plan reconciliation

## Outcome

Reconciled the original Project Workspace Foundation Task 6 and the approved UI
design with the shipped native project-output boundary. The documentation no
longer assigns mutation or cleanup authority to a Node directory helper. It now
describes the verified packaged native guard, opened-root/dirfd or Windows
handle-relative confinement, platform atomic no-replace publication,
cross-process project lease with keepalive/loss fences, append-only durable
intent, retained ambiguous staging, bounded explicit maintenance, and the
documented same-user active-race limit.

This task changed documentation and gate evidence only. No production or test
file required correction because every fresh required gate that exists at this
approved sequence point passed.

## Reconciliation boundary

The Foundation plan now states that:

- `ProjectOutputPublisher` validates task/project/artifact policy, never accepts
  a caller destination/helper path, and returns immediately for global output;
- a prepared protocol `1.1` intent binds project revision, task, attempt,
  manifest, and one of 32 fixed slots before helper mutation;
- `onepix-fs-guard` holds the shared project lease, traverses from opened handles,
  rejects links/types/identity change, and makes a complete tree visible only at
  the platform no-replace rename linearization point;
- actual helper exit and exact durable outcome acknowledgment remain inside the
  client permit lifecycle;
- uncertain staging becomes retained, is never later adopted or recursively
  deleted automatically, and requires explicit maintenance; and
- existing target, unavailable project, unsupported filesystem, or exhausted
  capacity fails closed without falling back to global output.

The UI spec carries the same authority/data flow without changing UI scope. A
selected project's recommended default remains `项目目录 / 生成结果`; Renderer
sends only immutable project identity and output policy. It receives no root,
helper path, raw handle, environment override, retained path, or deletion
authority. Closed conflict/retained states preserve the already-bound folder-open
action.

The user additions from `24106f3` remain intact:

- both wide-layout borders support pointer/touch/keyboard resizing, persisted
  clamped widths, accessible separators, reset, and the 640 px central minimum;
- selected-task status retains request/token/latency/active-duration/cache
  metrics, incomplete values remain unavailable/lower-bound, and monotonic
  active duration excludes time waiting for a user or approval.

## Exact verification evidence

Host: exact `darwin-x64`. Rust commands used the absolute pinned toolchain
`/Users/wangyl/.rustup/toolchains/1.85.1-x86_64-apple-darwin/bin/{cargo,rustc}`
with `PATH` restricted to that directory plus
`/usr/local/bin:/usr/bin:/bin`. Cargo clippy/test/build were locked; no dependency
or target download was performed.

```text
cargo fmt --manifest-path native/onepix-fs-guard/Cargo.toml -- --check
PASS

cargo clippy --locked --manifest-path native/onepix-fs-guard/Cargo.toml --all-targets -- -D warnings
PASS

cargo test --locked --manifest-path native/onepix-fs-guard/Cargo.toml
99 passed, 0 failed

native/Foundation Task 8 Vitest matrix
12 files passed, 410 tests passed

original Foundation Task 8 Vitest command
14 existing files passed, 455 tests passed

node --test scripts/test/native-fs-guard-build.test.mjs scripts/test/release-package-policy.test.mjs scripts/test/release-verify-target.test.mjs
45 passed, 0 failed

pnpm test:m2
71 files passed; 1170 passed, 1 skipped

pnpm typecheck
PASS

pnpm --filter @onepix/desktop build
PASS

pnpm supply-chain:check
SUPPLY_CHAIN_CHECK_PASS components=263

pnpm native-fs-guard:build -- --target darwin-x64
NATIVE_FS_GUARD_BUILD_PASS

pnpm native-fs-guard:verify -- --target darwin-x64
NATIVE_FS_GUARD_VERIFY_PASS

pnpm native-fs-guard:smoke -- --target darwin-x64
NATIVE_FS_GUARD_SMOKE_PASS artifacts=2 no_overwrite=1
```

The original Foundation command lists 16 test paths. The planned Foundation
Task 7 resource-usage suites do not exist yet, so Vitest executed the 14 existing
files. The native extension plan explicitly resumes Foundation Task 7 only after
this Task 8 security gate; this is a sequence boundary rather than a relaxed or
deleted test. The exact existing native/Foundation matrix passed independently
as 12 files / 410 tests.

`pnpm migration:scan` exited 0 and listed only ignored repository-owned SDD
process artifacts. `git diff --check` passed after final review/report edits.
The Desktop build emitted only the existing Vite warning that `media-job.ts` is
both statically and dynamically imported.

## Security and supply-chain audit

- **Paths and handles:** native traversal begins from opened roots; portable
  relative artifact paths, no-follow behavior, same-volume/type/link/identity
  checks, and sanitized errors are exercised by the Rust and publisher suites.
- **No replace:** Linux `RENAME_NOREPLACE`, macOS `RENAME_EXCL`, and Windows
  handle-based rename-without-replacement are the only supported commit paths;
  unsupported semantics retain/fail closed.
- **Protocol and process:** protocol `1.1`, exact keys/sequences/indexes/chunks,
  bounded I/O/runtime, shell-free direct spawn, actual-exit ownership, and
  idempotent permit release remain covered by the native/client matrices.
- **Lease:** publication and project relocation/removal share the native lease;
  keepalive, loss abort, final liveness checks, and the observational
  post-acknowledgment limitation remain explicit.
- **Intent and retention:** prepared/committed/retained records are append-only,
  exact-bound, and identity-stable; all 32 slots are exclusive and a retained
  slot is not automatically adopted or deleted.
- **Agent rollback:** opaque service-bound aggregate ownership is retried in
  reverse order; cleanup failure is not swallowed and task IDs cannot recreate
  deletion authority.
- **Packaging/evidence:** four exact target manifests/resources, separate native
  size budget, final signed-byte binding, SBOM/notices, checksums, attestation,
  and trusted evidence remain covered by the 45-test Node gate and the 263-entry
  supply-chain check. macOS notarization and Windows Authenticode stay required.
- **Renderer:** the prescribed `root_path|absolutePath|showOpenDialog|node:fs`
  scan returned no matches in Renderer or Preload. Renderer contracts receive no
  helper, root, handle, retained path, or generic filesystem authority.

The historical source file
`apps/desktop/src/utility/project-output-helper-source.ts` is absent. Searches
for its distinctive `nestedMutationHelperSource`, `projectOutputHelperSource`,
and `nested_mutation_failed` markers returned no match in production source or
the fresh Desktop output. Only historical plan text naming its required deletion
remains.

## Claim limits and generated artifacts

Only `darwin-x64` was built, executed, verified, and smoked locally. The
`darwin-arm64`, `win32-x64`, and `linux-x64` runtime/signature/package results
remain CI-only protected-runner claims. No local Authenticode, notarization,
Linux media support, or foreign-target execution is claimed.

`.cache/native-fs-guard/` and `native/onepix-fs-guard/target/` are ignored
generated trees and are excluded from the commit. Both SDD ledgers remain
controller-owned and are excluded from editing, staging, and commit.

## Independent review

The independent bounded read-only review covered the two reconciled source
documents, the Foundation Task 6 appendix, this report, the current native/source
lifecycle, and the scope/diff evidence. The reviewer independently confirmed the
12-file/410-test native/Foundation matrix, the 14-existing-file/455-test
Foundation command, and the 45-test Node packaging gate. It also confirmed that
the two future resource-usage suites are genuinely absent and that all `24106f3`
resize/accessibility/metric semantics remain intact.

Final verdict: **READY — no Critical or Important findings.**
