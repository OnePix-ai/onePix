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

- Exact model registration for `wan2.6-i2v`, `wan2.7-i2v-2026-04-25`, `wan2.7-r2v-2026-06-12`, `wan2.7-t2v-2026-06-12`, and `wan2.7-videoedit`.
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

## Final Independent Review Corrections

- Added strict official Wan 2.7 success polling fields: `output.orig_prompt` and top-level `usage` with duration accounting, `video_count`, `SR`, and optional documented ratio. Pending, failed, canceled/unknown, and successful envelopes remain separate strict schemas.
- Replaced mutable `wan2.7-i2v` and `wan2.7-t2v` registration with `wan2.7-i2v-2026-04-25` / `2026-04-25` and `wan2.7-t2v-2026-06-12` / `2026-06-12`. Mutable names and synthetic versions fail registration.
- Added provider-owned parameter validators and canonical schema equality checks. Exact Wan 2.7 resolution literals, ratios, duration rules, video-edit audio setting, and bounded negative prompts reject widened or narrowed registration schemas.
- Enforced R2V's optional first frame and one-to-five visual references without counting associated reference voices as subjects. Reference-video duration is capped at 10 seconds before resource resolution.
- Enforced exactly one video-edit input video and no more than four reference images, while preserving all documented I2V first/last/clip/driving-audio combinations.

### Second Review RED

Bounded string parameter support initially failed as expected:

```text
Test Files  1 failed (1)
Tests       1 failed | 25 passed (26)
```

The provider validator rejected `kind: "string"`, proving the old enum placeholder could not represent a documented free-form negative prompt.

The first official protocol run then reported:

```text
Test Files  1 failed (1)
Tests       41 failed | 9 passed (50)
```

Official success responses failed on unknown `orig_prompt` and `usage`; immutable I2V/T2V registrations failed because only mutable aliases and key-name checks were recognized.

### Second Review GREEN

Focused DashScope video run:

```text
Test Files  1 passed (1)
Tests       50 passed (50)
```

DashScope video, image, and vision run:

```text
Test Files  3 passed (3)
Tests       139 passed (139)
```

Direct-media materialization, desktop resource resolution, async runtime, DashScope output download policy, and parameter binding run:

```text
Test Files  5 passed (5)
Tests       217 passed (217)
```

TypeScript and whitespace verification:

```text
./node_modules/.bin/tsc -p tsconfig.json --noEmit --pretty false
exit 0

git diff --check
exit 0
```

Additional files in this correction:

- `packages/provider-adapters/src/direct-media/parameters.ts`
- `packages/provider-adapters/test/direct-media-bindings.test.ts`

## Independent Re-review Media Corrections

- Added optional task-owned `reference_audio` to the immutable `wan2.7-t2v-2026-06-12` protocol. It resolves as audio and maps to `input.audio_url`; no-input automatic dubbing remains valid, while repeats and other roles fail before resource or provider I/O.
- Enforced the T2V custom-audio WAV/MP3 allowlist and 15 MiB provider ceiling without widening the shared product data-URL budget.
- Replaced coarse media-kind checks with protocol-and-role validation. Wan 2.7 image inputs accept JPEG, PNG, BMP, and WEBP; audio inputs accept WAV and MP3; video inputs accept MP4 and MOV. GIF, AAC, WebM, and other unsupported formats fail before submission for I2V, R2V, and video-edit roles.
- Added bounded BMP recognition only to input resource and provider HTTP transport gates. Generated image output schemas and materialization MIME unions remain unchanged.

### Media Re-review RED

The focused DashScope video, desktop resource, and media transport run initially reported:

```text
Test Files  3 failed (3)
Tests       30 failed | 122 passed (152)
```

The failures proved that T2V still had an empty immutable role binding, official custom audio could not be mapped, coarse media-kind allowlists reached provider submission for GIF/WebM/AAC, the 15 MiB T2V ceiling was absent, and BMP was independently rejected by resource and transport gates.

### Media Re-review GREEN

Focused affected run:

```text
Test Files  3 passed (3)
Tests       153 passed (153)
```

Requested DashScope video/image/vision, direct-media data URL/materialization/async runtime, desktop resources, and media transport run:

```text
Test Files  7 passed (7)
Tests       313 passed (313)
```

TypeScript verification:

```text
./node_modules/.bin/tsc -p tsconfig.json --noEmit --pretty false
exit 0

git diff --check
exit 0
```

Additional files in this correction:

- `packages/provider-adapters/src/node/media-http-transport.ts`
- `packages/provider-adapters/test/media-http-transport.test.ts`

## Quality Re-review Allowlist Coverage

- Added table-driven accepted provider-payload coverage for `image/jpeg`, `image/webp`, `video/quicktime` (MOV), and `audio/mpeg` (MP3). Existing BMP, PNG, WAV, MP4, size-boundary, and unsupported-format tests remain unchanged.
- Each case resolves an authentic task-owned grant, reads it through DashScope resource preparation, completes submission/polling, and asserts the literal provider input data URL.
- No production implementation changed in this correction.

### Mutation RED

After adding the positive cases, each supported entry was deleted from its provider-owned allowlist one at a time. The matching focused command was run before restoring the entry:

```text
image/jpeg mutation:
./node_modules/.bin/vitest run packages/provider-adapters/test/dashscope-video.test.ts -t "accepts official JPEG image/jpeg input through resource preparation"
Test Files  1 failed (1)
Tests       1 failed | 67 skipped (68)

image/webp mutation:
./node_modules/.bin/vitest run packages/provider-adapters/test/dashscope-video.test.ts -t "accepts official WEBP image/webp input through resource preparation"
Test Files  1 failed (1)
Tests       1 failed | 67 skipped (68)

video/quicktime mutation:
./node_modules/.bin/vitest run packages/provider-adapters/test/dashscope-video.test.ts -t "accepts official MOV video/quicktime input through resource preparation"
Test Files  1 failed (1)
Tests       1 failed | 67 skipped (68)

audio/mpeg mutation:
./node_modules/.bin/vitest run packages/provider-adapters/test/dashscope-video.test.ts -t "accepts official MP3 audio/mpeg input through resource preparation"
Test Files  1 failed (1)
Tests       1 failed | 67 skipped (68)
```

Each mutation failed during DashScope request-body preparation with `ProviderOperationError`; no mutation was retained.

### Restored GREEN

```text
./node_modules/.bin/vitest run packages/provider-adapters/test/dashscope-video.test.ts
Test Files  1 passed (1)
Tests       68 passed (68)

Requested seven-suite DashScope/direct-media run:
Test Files  7 passed (7)
Tests       317 passed (317)

./node_modules/.bin/tsc -p tsconfig.json --noEmit --pretty false
exit 0

git diff --check
exit 0
```

Changed files in this correction:

- `packages/provider-adapters/test/dashscope-video.test.ts`
- `.superpowers/sdd/2026-08-02-m5c-direct-media-providers/task-13-report.md`
