# Task 13 Report

Base: `43e4941bf0889a0dd326f34650ae333fe0f610fd`

## Original RED

- Exact `wan2.7-t2v` registration failed with `DashScope registration configuration is invalid`.
- The first async vertical slice failed with the adapter's deliberate `CONFIG_INVALID` stub.
- Characterized legacy, wan-media, r2v, video-edit, and optional-parameter tests failed before their builders existed.
- Complete five-model registration failed until every exact protocol, role set, and parameter schema was recognized.
- Public adapter and lifecycle schema exports were `undefined` before the DashScope index was updated.

## Original GREEN

- `dashscope-video.test.ts`: 21 tests passed.
- Requested combined regression run: 4 files and 136 tests passed.
- TypeScript: `tsc -p tsconfig.json --noEmit --pretty false` passed.

## Review Corrections

- Pinned R2V to model `wan2.7-r2v-2026-06-12` and version `2026-06-12`; the mutable `wan2.7-r2v` / `2026-01-01` identity is no longer registered.
- Added audio as a direct-media resource resolution kind. `driving_audio` and `reference_audio` now resolve with `expected_kind: "audio"`, including Utility-side MIME and byte-limit validation.
- Preserved R2V input order and associates each `reference_audio` with the immediately preceding reference image or video as its `reference_voice`.
- Moves `negative_prompt` from `parameters` into the provider `input` object.
- Preserves classified materializer failures. Retryable `DOWNLOAD_FAILED` leaves the accepted binding in `polling` for recovery; terminal `DOWNLOAD_FAILED`, `OUTPUT_REJECTED`, and `OUTPUT_INVALID` are observed and completed without being flattened to `UPSTREAM_UNAVAILABLE`.
- Characterizes provider `UNKNOWN` after the 24-hour task window as terminal `UPSTREAM_REJECTED`.

### Review RED

The review-focused video and direct-media contract run initially reported:

```text
Test Files  1 failed | 1 passed (2)
Tests       1 failed | 62 passed (63)
```

The failing test was the multi-subject R2V voice association case, which was rejected as `CONFIG_INVALID` because the adapter permitted only one reference audio and only attached it to an image.

The first TypeScript run after widening the resource kind reported two integration errors: Utility still accepted only image/video resource kinds, and one test used an unbranded resource value. Both were corrected before final verification.

### Review GREEN

Focused video and direct-media contract run:

```text
Test Files  2 passed (2)
Tests       63 passed (63)
```

Requested four-file Task 13 run (`dashscope-video`, `dashscope-image`, `dashscope-vision`, and `direct-media-materialization`):

```text
Test Files  4 passed (4)
Tests       152 passed (152)
```

Utility audio resource resolver run:

```text
Test Files  1 passed (1)
Tests       41 passed (41)
```

TypeScript and whitespace verification:

```text
./node_modules/.bin/tsc -p tsconfig.json --noEmit --pretty false
exit 0

git diff --check
exit 0
```

## Coverage

- Exact model registration for `wan2.6-i2v`, `wan2.7-i2v`, `wan2.7-r2v-2026-06-12`, `wan2.7-t2v`, and `wan2.7-videoedit`.
- Exact legacy `img_url`, wan2.7 media roles, r2v reference voice, video-edit media, and optional Wan parameter payloads.
- Async submit/bind/poll/materialize, restart recovery without resubmit, queued cancel, running detach, and strict nested `FAILED` parsing.
- Role-combination rejection before resource or network work, bounded data URLs, signed DashScope output policy, 24-hour expiry recovery, and secret redaction.

## Files

- `packages/provider-adapters/src/dashscope/video-adapter.ts`
- `packages/provider-adapters/src/direct-media/index.ts`
- `packages/provider-adapters/src/direct-media/materialization.ts`
- `packages/provider-adapters/src/dashscope/schemas.ts`
- `packages/provider-adapters/src/dashscope/registration.ts`
- `packages/provider-adapters/src/dashscope/index.ts`
- `packages/provider-adapters/test/dashscope-video.test.ts`
- `packages/provider-adapters/test/direct-media-materialization.test.ts`
- `apps/desktop/src/utility/provider/direct-media-resources.ts`
- `apps/desktop/test/direct-media-resources.test.ts`
- `reference/python/tests/characterization/providers/test_video_provider_contract.py`
- `.superpowers/sdd/2026-08-02-m5c-direct-media-providers/task-13-report.md`
