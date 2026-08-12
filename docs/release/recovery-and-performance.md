# Recovery And Performance Evidence

Release Hardening treats recovery, performance, startup, and long-run stability as release
contracts. Reports are local evidence until the protected workflow binds and
attests the corresponding target records.

## Commands

```bash
pnpm release-hardening:recovery
pnpm release-hardening:performance
pnpm release-hardening:startup
pnpm release-hardening:stability
```

The complete clean-candidate run is `pnpm release-hardening:gate`; it runs these checks in the
approved twelve-phase order and performs final process cleanup inspection.

## Recovery Interpretation

All eight scenarios must pass: Utility exit, Render worker exit, storage
ENOSPC/EIO, Provider disconnect, post-checkpoint app exit, update
corruption/truncation, installer interruption, and quarantine shutdown. Every
scenario records its required raw observations, zero external requests, zero
paid operations, zero duplicate paid-operation identity, and zero orphan
processes. Supported scenarios must preserve or resume the expected state and
must not expose private values to Renderer.

Do not convert an unsupported, skipped, partial, or cleanup-failed scenario
into PASS. Investigate the owning layer and rerun the complete report against a
new clean candidate after any source change.

## Performance Interpretation

The current protocol loads the reviewed frozen legacy baseline from
`tests/fixtures/release-hardening/legacy-performance-baseline.json`, then measures only the
onePix TypeScript candidate on the current host with the same repository-owned
fixture and verified FFmpeg runtime. No sample may use network or a paid
Provider, and slow valid samples are not discarded.

The release budgets are:

- offline Pipeline p95 ratio, current TypeScript/frozen legacy baseline: at most `1.15`;
- FFmpeg path p95 ratio, current TypeScript/frozen legacy baseline: at most `1.10`.

The report retains raw timings, p50, p95, median absolute deviation, order,
runtime identity, CPU, OS, candidate SHA, and fixture digests. A threshold
failure requires profiling and a behavior-preserving fix, followed by the full
protocol.

## Startup And Stability

Startup runs ten cold and ten warm launches. Trusted Renderer mount, closed
Preload health, Utility readiness, and production template validation define
readiness. Cold and warm p95 must be at most 15 seconds; every launch must be at
most 20 seconds.

Long-run stability performs five warmups, thirty serial tasks spanning every
advanced Pipeline, ten cancel/resume cycles, and three Utility crash/restarts.
It requires zero unexpected task failures and orphans, active handles no more
than baseline plus 16, and Utility RSS growth no more than both 128 MiB and 25
percent. Event, checkpoint, artifact, and history stores must remain valid.

## Cleanup And Retention

After each drill, terminate owned children, close fixture servers, remove
temporary profiles and packages, detach mounted images, and verify no matching
process remains. Keep canonical candidate-bound reports and public observations
for release evidence retention. Reports older than 24 hours are stale for gate
purposes. Never retain credentials, private paths, prompts, provider responses,
signed URLs, or generated paid media.

Candidate evidence rules are in the [release candidate
runbook](release-candidate.md).
