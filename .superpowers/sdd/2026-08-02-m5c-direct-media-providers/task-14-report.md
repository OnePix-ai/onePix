# Task 14: Seedance Video

## Scope

- Added the exact `doubao-seedance-2-0-260128` Ark video adapter, schemas, registration, and persistent async lifecycle in commit `521dcff`.
- Hardened expiry, bounded unknown states, duration/frames XOR, post-bind abort cancellation, materializer taxonomy, and definite submit-side rate limits in the focused follow-up.
- Kept the reviewed model identity, Ark origin and task endpoints, protocol binding, recovery identity, ownership checks, output policy, and redaction behavior unchanged.

## Original TDD Evidence

- Initial RED: the supplied 1/1 missing-export test failed before production implementation existed.
- Expanded RED: `./node_modules/.bin/vitest run packages/provider-adapters/test/seedance-video.test.ts` failed 20/20 because the adapter and strict schemas were absent.
- Original GREEN: the same Seedance suite passed 20/20.
- Original regression gate: Seedance, Seedream, shared async runtime, media transport, and registry passed 196/196 across five files.
- Original type gate: `./node_modules/.bin/tsc -p tsconfig.json --noEmit` exited 0.

## Review-Fix RED Evidence

- Baseline before edits: shared async runtime plus direct-media bindings passed 62/62; Seedance passed 20/20.
- Shared lifecycle/rate RED: the async runtime suite failed 3 tests and passed 41. A submit-side `RATE_LIMITED` reconciled and completed instead of surfacing; post-bind abort made no cancel call; and an unsafe cancel surfaced `CANCELLED` instead of `CANCEL_UNSAFE`.
- Parameter contract RED: direct-media bindings failed 1 test and passed 25 because the published schema had no XOR and parsing accepted invalid presence combinations.
- Seedance constrained-binding RED: 27/27 initially failed at adapter construction because the test binding published XOR before the production Seedance validator did. This was intentionally resolved first so lifecycle failures were no longer masked.
- Seedance lifecycle/taxonomy RED after XOR: 5 tests failed and 22 passed. Expiry surfaced `OUTPUT_INVALID`; retryable `DOWNLOAD_FAILED` flattened to `UPSTREAM_UNAVAILABLE`; and all three nonretryable materializer failures flattened and remained recoverable.
- Bounded-unknown focused RED: expected `POST, GET, GET` but observed only `POST, GET`, proving the first unknown state failed immediately.
- Intermediate GREEN check exposed a test harness error: 24/27 passed, while three durability assertions read a private materializer event list. Wiring those materializers to the store event list fixed the test observation without changing production behavior.

## Review-Fix GREEN Evidence

- Shared runtime: 44/44 passed with exact owned cancellation, unsafe detach, no unowned cancel, durable nonretryable materializer completion, recoverable retryable download failure, definite rate limit, and ambiguous transport coverage.
- Direct-media parameter contract: 26/26 passed with matching published and runtime XOR behavior.
- Seedance: 27/27 passed with strict expiry, bounded unknown polling, neither/both pre-I/O rejection, exact post-bind DELETE, failed-bind no-DELETE, 429, and unchanged materializer failures.
- Combined focused check: six files passed 236/236: Seedance, Seedream, direct-media bindings, media HTTP transport, registry, and shared async runtime.
- Type check after the final status-narrowing guard: `./node_modules/.bin/tsc -p tsconfig.json --noEmit` exited 0.

## Recovery Unknown-State Follow-Up

- Cross-restart rule: a newly submitted task may observe unknown statuses up to the profile's in-process `max_attempts` bound; the final allowed observation completes through durable safe `OUTPUT_INVALID` failure.
- Recovery rule: the persistence envelope intentionally has no unknown-status counter, so a recovery session uses a conservative limit of one. Its first unknown status completes through durable safe `OUTPUT_INVALID` failure after one GET, with no POST, no second poll, and no materialization.
- RED: the focused recovery test resolved successfully through a scripted second `succeeded` response, proving the unknown counter reset to zero on recovery.
- GREEN: the focused recovery test passed 1/1, and the complete Seedance suite passed 28/28 while retaining the initial new-submission `max_attempts` tolerance test.

## Final Verification

- Five Task 14 suites: `./node_modules/.bin/vitest run packages/provider-adapters/test/seedance-video.test.ts packages/provider-adapters/test/seedream-image.test.ts packages/provider-adapters/test/direct-media-bindings.test.ts packages/provider-adapters/test/media-http-transport.test.ts packages/provider-adapters/test/registry.test.ts` passed 192/192 across 5 files.
- Shared async runtime: `./node_modules/.bin/vitest run packages/provider-adapters/test/direct-media-async-runtime.test.ts` passed 44/44.
- Type gate: `./node_modules/.bin/tsc -p tsconfig.json --noEmit` exited 0 with no output.
- Diff gate: `git diff --check` exited 0 with no output.
- Recovery follow-up suites: Seedance, shared async runtime, and direct-media bindings passed 98/98 across 3 files.
- Recovery follow-up type and diff gates: `./node_modules/.bin/tsc -p tsconfig.json --noEmit` and `git diff --check` both exited 0 with no output.
