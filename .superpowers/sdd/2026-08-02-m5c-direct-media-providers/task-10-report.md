# Task 10 Report: DashScope Image

## Scope

- Added the exact `dashscope-media@1.0.0` Image adapter for:
  - `wan2.6-t2i` via `dashscope-image-2.6-sync`
  - `wan2.7-image` via `dashscope-image-2.7-sync`
  - `wan2.7-image-pro` via `dashscope-image-2.7-async`
- Extended the DashScope registration without weakening the reviewed Vision registration.
- Extracted the reviewed Vision data-URL boundary into one narrow direct-media helper and reused it for Image.

## TDD Evidence

### RED

Command:

```text
NODE_OPTIONS=--unhandled-rejections=strict ./node_modules/.bin/vitest run packages/provider-adapters/test/dashscope-image.test.ts
```

Observed before implementation:

```text
Test Files  1 failed (1)
Tests       11 failed | 1 passed (12)
TypeError: DashScopeImageAdapter is not a constructor
```

The one passing test was the fail-closed constructor assertion; all behavior paths remained RED.

### GREEN

Focused Image run after implementation:

```text
Test Files  1 passed (1)
Tests       48 passed (48)
```

Expanded local cross-check before the final verification:

```text
Test Files  5 passed (5)
Tests       196 passed (196)
```

This included DashScope Image, DashScope Vision, the shared async runtime, Registry, and media HTTP transport.

## Independent Review Fixes

The independent Spec/Quality review reported six lifecycle and protocol findings. The append-only fix covers all six:

- Parses the official strict cancel success body as exactly `{ request_id }`; malformed, extra-field, legacy identity-bearing, and non-2xx responses are cancellation-unsafe.
- Separates provider URL validation, materializer execution, and materialized ownership validation. Accepted async bindings survive retryable materializer cancellation or transient download failure and recover by polling/materializing again with zero submit. Synchronous generation remains terminal after one materializer failure.
- Completes new async resource/data-URL preflight before entering the non-idempotent async runtime. Cancellation and deadline expiry now produce exact pre-submit failures with zero HTTP and zero binding. Recovery never resolves request inputs.
- Parses official `FAILED` responses with `code` and `message` inside `output`, validates the persisted task identity, and rejects top-level legacy failure fields.
- Requires official success discriminators: image content type, stop finish reason, and `finished: true`, with strict extra-field rejection for sync and async responses.
- Exercises signed DashScope OSS output URLs through `DirectMediaOutputDownloadPolicy` using the pinned `dashscope-managed` policy and public DNS observations. Host suffix, region, credentials, fragment, and redirect denials cannot publish an artifact.

### Review RED

The first review-focused run produced:

```text
Test Files  1 failed (1)
Tests       15 failed | 33 passed (48)
```

The failures reproduced the old cancel shape, official FAILED misclassification, terminalized materializer failures, `SUBMISSION_UNKNOWN` preflight cancellation/deadline behavior, and missing output-policy enforcement. Two new test helper references were corrected before production edits.

### Review GREEN

```text
Test Files  1 passed (1)
Tests       48 passed (48)

Test Files  5 passed (5)
Tests       196 passed (196)

./node_modules/.bin/tsc --noEmit --pretty false
exit 0

git diff --check
exit 0
```

No shared async-runtime production change was needed: its existing retryable materialization path already preserves accepted bindings and skips failure observation/completion.

## Second Review Evidence

The second review identified one evidence gap: the signed-output tests did not prove that an otherwise policy-valid but expired OSS URL cannot publish after retrieval rejects it.

The added adapter/materializer boundary test sends an `Expires=1` DashScope OSS URL through the real `dashscope-managed` origin and public-DNS review, then simulates the materializer's HTTP retrieval returning 403 by throwing a safe `TypeError` before publication. It verifies a terminal generic download failure, redaction of the access key and signature, and zero published artifacts. The production policy intentionally does not parse provider-specific expiry query parameters; actual expiry remains the retrieval boundary's responsibility.

### Second Review RED

```text
Test Files  1 failed (1)
Tests       1 failed | 48 skipped (49)
AssertionError: expected published 1 to be 0
```

### Second Review GREEN

```text
Test Files  1 passed (1)
Tests       1 passed | 48 skipped (49)

Test Files  5 passed (5)
Tests       197 passed (197)

./node_modules/.bin/tsc --noEmit --pretty false
exit 0
```

No production adapter or output-policy change was required.

## Implementation Notes

- Protocol selection switches only on the verified immutable binding protocol. Model identifiers are used only to fail closed during exact registration/configuration validation.
- Synchronous and asynchronous provider response schemas are separate, strict, duplicate-key checked, depth bounded, and body bounded.
- Both submit paths are marked non-idempotent. A transmitted failure is never resubmitted; asynchronous ambiguous acceptance becomes `SUBMISSION_UNKNOWN`.
- Async acceptance persists the external task binding before polling. Recovery requires an injected matching persisted recovery and performs no submit.
- Cancellation is attempted only after a confirmed `PENDING`/queued poll result. `RUNNING` aborts detach with `CANCEL_UNSAFE`.
- `wan2.6-t2i` rejects references and enforces the documented 2,100-character prompt limit, pixel range, and 1:4 to 4:1 aspect ratio.
- Wan 2.7 accepts at most nine ordered task-owned reference images, then the prompt. Standard output is bounded to 2K total pixels; Pro text-to-image permits 4K while Pro editing remains 2K. Both enforce 1:8 to 8:1.
- Output count is fixed to one and sequential image generation is disabled. Result dimensions and MIME type come only from the probed local materialization result.
- The shared data-URL helper preserves the reviewed 20 MiB per-input limit, MIME/metadata/grant agreement, 64 MiB encoded JSON budget, child abort/deadline scope, explicit async-iterator reads, and best-effort iterator cleanup.
- The adapter requires `dashscope-managed` output policy and validates credential-free HTTPS result URLs before invoking the materializer.

## Files

- `packages/provider-adapters/src/dashscope/image-adapter.ts`
- `packages/provider-adapters/src/dashscope/schemas.ts`
- `packages/provider-adapters/src/dashscope/registration.ts`
- `packages/provider-adapters/src/dashscope/index.ts`
- `packages/provider-adapters/src/direct-media/data-url.ts`
- `packages/provider-adapters/src/direct-media/index.ts`
- `packages/provider-adapters/src/dashscope/vision-adapter.ts`
- `packages/provider-adapters/test/dashscope-image.test.ts`

## Residual Integration Boundaries

- No live provider call was made; response fixtures match the reviewed Alibaba Cloud HTTP documentation. A credentialed smoke test remains outside this offline task.
- Task 16 must inject the concrete `dashscope-managed` materializer and construct recovery adapters with the original verified snapshot and persisted recovery. The adapter rejects mismatched task, model, profile, protocol, or snapshot identity and cannot silently resubmit.
