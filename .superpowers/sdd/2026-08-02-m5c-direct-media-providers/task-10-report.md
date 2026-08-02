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
Tests       16 passed (16)
```

Expanded local cross-check before the final verification:

```text
Test Files  5 passed (5)
Tests       164 passed (164)
```

This included DashScope Image, DashScope Vision, the shared async runtime, Registry, and media HTTP transport.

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
- Task 15 must provide the concrete `dashscope-managed` materializer policy for approved signed result origins. This adapter pins the policy identity and rejects unsafe URL syntax before delegation.
- Task 16 must construct recovery adapters with the original verified snapshot and persisted recovery. The adapter rejects mismatched task, model, profile, protocol, or snapshot identity and cannot silently resubmit.
