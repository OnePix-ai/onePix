# Task 1 Report: Versioned Native Protocol and Rust Workspace

## Status

Complete. The Task 1 native protocol foundation is implemented in the focused
`onepix-fs-guard` Rust workspace and does not access the legacy source or any
filesystem publication primitive.

## Toolchain

- `rustc 1.85.1 (4eb161250 2025-03-15)`
- `cargo 1.85.1 (d73d2caf9 2024-12-31)`
- `rustfmt 1.8.0-stable`
- `clippy 0.1.85`
- Repository pin: `native/onepix-fs-guard/rust-toolchain.toml`, channel
  `1.85.1`, minimal profile, `x86_64-apple-darwin` target, `rustfmt` and
  `clippy` components.

All Cargo invocations used the pinned binary directory:
`PATH=/Users/wangyl/.rustup/toolchains/1.85.1-x86_64-apple-darwin/bin:/usr/bin:/bin`.

## TDD evidence

### RED

Command:

```text
cargo test --manifest-path native/onepix-fs-guard/Cargo.toml --test protocol
```

Initial output/result:

```text
error: manifest path `native/onepix-fs-guard/Cargo.toml` does not exist
```

This is the expected RED failure: the protocol integration test existed before
the native crate and protocol machine.

### GREEN and final verification

Commands:

```text
cargo fmt --manifest-path native/onepix-fs-guard/Cargo.toml --check
cargo clippy --locked --manifest-path native/onepix-fs-guard/Cargo.toml --all-targets -- -D warnings
cargo test --locked --manifest-path native/onepix-fs-guard/Cargo.toml
```

Outputs/counts:

- Formatting check: passed with no diff.
- Clippy: passed with `-D warnings`.
- Test suite: passed: 6 integration tests, 0 unit tests, and 0 doc tests;
  6 passed, 0 failed, 0 ignored.
- `git diff --check`: passed.
- CycloneDX JSON parse: passed.

## Files and interfaces

- `native/onepix-fs-guard/Cargo.toml`: exact dependency boundary and
  Apache-2.0 package license.
- `native/onepix-fs-guard/Cargo.lock`: committed lockfile, 24 resolved crates.
- `native/onepix-fs-guard/rust-toolchain.toml`: repository-pinned toolchain.
- `native/onepix-fs-guard/src/protocol.rs`: strict NDJSON input models,
  `OutputFrame`, `Action`, `GuardError`, `ArtifactSpec`, and
  `ProtocolMachine::accept(InputFrame) -> Result<Action, GuardError>`.
- `native/onepix-fs-guard/src/main.rs`: trusted CLI mode parsing, bounded
  stdin/stdout loop, closed-error nonzero exit; it has no shell spawning,
  descendants, or filesystem action.
- `native/onepix-fs-guard/tests/protocol.rs`: table-driven accepted sequence
  plus malformed/bounded/reordered/overflow rejection coverage.
- `.gitignore`: ignores only this crate's `target/` output.
- `resources/third-party/release/THIRD_PARTY_NOTICES.md` and
  `resources/third-party/release/third-party.cdx.json`: add the 24 locked Rust
  package URLs and licenses.

The accepted publish exchange is exactly:

```text
hello(1.0) -> ready(1.0)
publish(meta) -> lease-acquired(root_identity)
manifest([artifact...]) -> artifact-ready(index)
chunk(index, sequence, base64) -> artifact-verified(index)
commit -> committed(attempt_id, manifest_sha256)
```

## Security self-review

- `serde(deny_unknown_fields)` and a recursive duplicate-key detector reject
  unknown and duplicate JSON keys before state-machine processing.
- Protocol version is exactly `1.0`; frame sequences are strict and monotonic.
- The machine accepts only its expected phase, rejects reused terminal frames,
  and binds `attempt_id` and manifest digest into the committed receipt.
- Artifact paths reject absolute paths, backslashes, empty/dot/dotdot segments,
  Windows reserved segments, segment lengths above 255 UTF-8 bytes, and paths
  above 4,096 bytes.
- Artifact order/count (16,384), SHA-256 form, checked total-byte arithmetic,
  chunk index/sequence, decoded base64 validity, 256 KiB decoded chunk cap,
  and input/output budgets are all validated before an action is emitted.
- Errors are sanitized static classifications; raw input, absolute paths, and
  artifact contents are not emitted. Task 1 intentionally contains no
  filesystem mutation; the handle-relative platform primitives are later work.

## Dependency, license, and SBOM update

The generated lockfile pins exactly 24 third-party crates. Notices and
CycloneDX inventory now list each locked package with the `pkg:cargo/...` PURL,
version, and declared SPDX license expression. Direct runtime dependencies are
the Task 1-required exact pins: base64 0.22.1, libc 0.2.180, serde 1.0.228,
serde_json 1.0.149, sha2 0.10.9, and windows-sys 0.61.2 (Windows-only).

## Commit

`11bfe20a1b02ae159f688a04c71ab0cfa096e65e` —
`feat: define native filesystem guard protocol`

## Concerns

- `rust-toolchain.toml` fixes the current macOS x64 target as requested. CI
  target-specific copies/manifests for macOS arm64, Windows x64, and Linux x64
  are packaging work outside Task 1.
- Task 1 returns the placeholder `root_identity: "pending"`; later native
  filesystem work will bind it to an opened canonical root identity.

## Review-fix round 1

RED command and result:

```text
cargo test --locked --manifest-path native/onepix-fs-guard/Cargo.toml --test protocol
error[E0432]: unresolved imports canonical_manifest_sha256, ActionResult,
MAX_PUBLICATION_BYTES ...
```

The new RED suite failed because the acknowledgement-gated action API,
canonical manifest digest, publication cap, and output sequence fields did not
exist. It covered preserved validated action values, digest changes, multi-chunk
and zero-byte artifacts, terminal rejection, and portable path aliases.

GREEN commands/results:

```text
cargo fmt --manifest-path native/onepix-fs-guard/Cargo.toml --check
cargo clippy --locked --manifest-path native/onepix-fs-guard/Cargo.toml --all-targets -- -D warnings
cargo test --locked --manifest-path native/onepix-fs-guard/Cargo.toml
pnpm supply-chain:check
git diff --check
```

All commands passed. Native suite: 5 integration tests passed; 0 unit and 0
doc tests. Supply-chain check passed with 262 deterministic components.

The protocol now produces concrete `AcquireLease`, `StartArtifact`,
`WriteChunk`, `FinishArtifact`, and `Commit` actions, retaining every validated
value. Only out-of-band `ActionResult` acknowledgements may emit the matching
authoritative protocol frame. The executable cannot fabricate an acknowledgement
from stdin and exits closed when an unimplemented native action is required.
Canonical manifest SHA-256 is bound before artifact actions; its byte aggregate
is capped at 512 MiB. Output frames contain monotonic `frame_sequence` fields.

`rust-toolchain.toml` names the four release targets. The supply-chain generator
now derives Cargo.lock components from an exact repository-owned license map;
the regenerated notices/SBOM are byte-checked by the established workflow.

## Review-fix round 2

RED: the replacement token-ack tests initially failed to compile because the
prior protocol had no token-bearing action or acknowledgement API. GREEN:
`cargo fmt --check`, `cargo test --locked --test protocol` (2/2), and
`cargo clippy --locked --all-targets -- -D warnings` passed after adding a
single token-bound pending-action gate. Any received input while an action is
pending, or any wrong/stale acknowledgement token or kind, permanently closes
the machine.

The round now has token-bound actions, raw-reader bounds, both trusted CLI modes,
and integration coverage. Real filesystem execution remains explicitly deferred
to Task 2, where action tokens are acknowledged by the native executor.

## Round 2 continuation

Added a byte-by-byte bounded NDJSON reader and connected raw byte accounting
(including newline bytes) before JSON parsing. The trusted executable now
recognizes both `publish` and `lease`, while remaining fail-closed before any
unimplemented native action. The conservative path policy is documented in the
protocol: only printable ASCII and CJK Unified Ideographs are accepted; this
retains ordinary Chinese names and rejects combining/decomposed, Latin-accent,
and Hangul-Jamo normalization aliases without expanding Cargo dependencies.

Verification passed: full native `cargo test --locked` (3 integration cases),
`cargo clippy --locked --all-targets -- -D warnings`, `cargo fmt --check`,
`pnpm supply-chain:check` (262 components), and `git diff --check`.

## Round 2 final tranche

RED added the child-process suite and limit/formula tests; the child tests
initially failed because no `CARGO_BIN_EXE_onepix-fs-guard` coverage existed.
GREEN verification used the pinned toolchain:

```text
cargo fmt --manifest-path native/onepix-fs-guard/Cargo.toml --check
cargo clippy --locked --manifest-path native/onepix-fs-guard/Cargo.toml --all-targets -- -D warnings
cargo test --locked --manifest-path native/onepix-fs-guard/Cargo.toml
pnpm supply-chain:check
git diff --check
```

All passed. Native integration cases: 9 total (1 action-flow, 2 CLI, 3 base
protocol, 3 rejection/limits); 9 passed, 0 failed. The CLI suite proves
`publish` and `lease` return only exact ready sequence 0 before fail-closing for
the missing Task 2 executor, while invalid CLI, malformed input, and EOF are
nonzero with sanitized stderr. The checked manifest-line formula requires
`MAX_LINE_BYTES` to exceed the largest valid manifest representation without
building an 80 MiB test fixture.

## Output-budget blocking fix

RED added deterministic exact-output-size boundary tests. Before this fix,
emission closed the machine but incorrectly returned `Ok(Action::AwaitInput)`.
GREEN makes emission return `Result<Action, GuardError>`: it computes encoded
JSON plus newline using checked arithmetic, fails before sequence/output-counter
mutation, closes, and returns `OutputBudgetExceeded`. The regression test covers
the exact-size pass and one-byte-short failure, followed by a terminal rejection.

Raw lines now carry the exact consumed byte count: newline-terminated input
counts its newline; EOF-without-newline does not invent one. Blank NDJSON frames
are rejected rather than skipped. Final commands passed: fmt check, clippy
`-D warnings`, full native tests (11 integration tests), supply-chain check, and
diff check.

## Round 3 hardening

RED exposed that manifest validation and post-write digest failures could return
without closing, and that uppercase SHA-256 / compatibility ideographs passed
some paths. GREEN routes those validation failures through the single close
path, validates canonical lowercase artifact SHA-256 values before any start
action, rejects Windows-forbidden ASCII and CJK compatibility ideographs, and
derives checked manifest/base64 capacity constants. The new live-machine tests
verify corrected follow-up frames cannot resume after an invalid publish SHA and
that U+F900 is rejected while ordinary Han remains accepted.

Full native verification now reports 13 integration cases passed; fmt, clippy,
supply-chain, and diff checks also passed.

## Round 3 rejection-matrix continuation

RED added a dedicated `rejection_matrix.rs`; it initially failed while the live
fixtures were corrected. GREEN now has 17 independently named live rejection
tests in that file, in addition to the action-flow, reader, CLI, and existing
protocol tests. It covers invalid base64, exact/oversize chunks, index/sequence,
byte overrun, content digest mismatch, early commit, pending input, wrong/stale
token and kind, recursive JSON keys, and exact/plus-one wire budgets. Every
machine failure is followed by a valid-looking frame assertion to prove closure.

## Round 3 final three tests

Added terminal replay coverage through a real zero-byte publication, injected
input-sequence overflow closure, and a later acknowledgement output-budget test
that proves the zero-byte `ArtifactReady` frame fails before an `EmitAndAct` can
return its nested `FinishArtifact`. Final native integration count is 33: 2
action-flow, 2 CLI, 5 protocol, 19 dedicated matrix, and 5 supplemental
rejections; all passed alongside pinned fmt, clippy, supply-chain, and diff
checks.

## Round 4 arithmetic and canonical chunks

RED added canonical-chunk and derived-wire assertions; the first run exposed
the expected existing noncanonical byte-overrun expectation. GREEN makes action
token allocation fallible, closes input-sequence overflow, and requires every
non-final nonzero chunk to be exactly 256 KiB with a final exact remainder.
Wire capacity is now derived from finite maximum chunk count, encoded chunk
size, chunk envelope allowance, and manifest allowance rather than a standalone
800 MiB literal. The matrix now has 21 named cases; final verification follows
the same pinned fmt, clippy, full test, supply-chain, and diff-check commands.

## Round 4 correction

Counter arithmetic now closes at its source: raw-byte input rejects terminal
machines, token allocation, output totals, and output sequences use the common
close path before returning an action. The private counter test injects every
counter at `u64::MAX` and probes that no closed machine can accept raw input.
Artifact state retains only a received-byte counter and incremental `Sha256`;
it no longer clones complete artifact data between chunks. Maximum chunks now
accounts for up to 16,384 one-byte artifacts (`18,431`) and the wire calculation
uses aggregate base64 plus bounded framing rather than multiplying maximum
base64 chunk size by all chunks.

## Round 4 aggregate-wire correction

The previous Round 4 text overstated the implementation: `MAX_WIRE_BYTES` still
multiplied the largest single chunk frame by every possible chunk, producing an
unnecessarily permissive roughly 6.5 GiB bound. RED first added the component
equation and attempted to compile it:

```text
PATH=/Users/wangyl/.rustup/toolchains/1.85.1-x86_64-apple-darwin/bin:/usr/bin:/bin cargo test --locked --manifest-path native/onepix-fs-guard/Cargo.toml derived_chunk_and_wire_constants_are_finite
error[E0425]: cannot find value `MAX_AGGREGATE_BASE64_BYTES` in this scope
error[E0425]: cannot find value `MAX_CHUNK_FRAME_OVERHEAD_BYTES` in this scope
error[E0425]: cannot find value `MAX_FIXED_INPUT_BYTES` in this scope
```

GREEN defines the checked, finite v1.0 formula:

```text
MAX_CHUNKS = 18,431
MAX_CHUNK_BASE64_BYTES = 349,528
MAX_AGGREGATE_BASE64_BYTES = 4 * floor((MAX_PUBLICATION_BYTES + 2 * MAX_CHUNKS) / 3)
MAX_CHUNK_FRAME_OVERHEAD_BYTES = 256
MAX_MANIFEST_LINE_BYTES = 70,058,113
MAX_FIXED_INPUT_BYTES = 16,384
MAX_WIRE_BYTES = aggregate_base64 + chunks * frame_overhead + manifest + fixed = 790,669,865
```

The bound uses the sum of base64 encodings, multiplying only the fixed JSON
envelope by chunk count; the maximum per-chunk base64 value is used solely for
the single-line bound. The tests assert the exact formula, construct the largest
decimal chunk envelope to verify the 256-byte allowance, prove the line bound is
the maximum of manifest and chunk lines, prove the complete wire bound is below
1 GiB and below the obsolete `MAX_CHUNKS * MAX_CHUNK_BASE64_BYTES` product, and
exercise exact/+1 raw-wire accounting without allocating a payload.

Final GREEN commands for this correction:

```text
PATH=/Users/wangyl/.rustup/toolchains/1.85.1-x86_64-apple-darwin/bin:/usr/bin:/bin cargo fmt --manifest-path native/onepix-fs-guard/Cargo.toml --check
PATH=/Users/wangyl/.rustup/toolchains/1.85.1-x86_64-apple-darwin/bin:/usr/bin:/bin cargo clippy --locked --manifest-path native/onepix-fs-guard/Cargo.toml --all-targets -- -D warnings
PATH=/Users/wangyl/.rustup/toolchains/1.85.1-x86_64-apple-darwin/bin:/usr/bin:/bin cargo test --locked --manifest-path native/onepix-fs-guard/Cargo.toml
pnpm supply-chain:check
git diff --check
```

All commands passed. The native suite contains 38 tests: one private protocol
counter test and 37 integration tests (2 action-flow, 2 CLI, 5 protocol, 21
rejection-matrix, and 7 supplemental rejection/limit tests).
