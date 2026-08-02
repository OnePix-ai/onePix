# Task 11 Report: OpenAI Image

## Scope

- Added the SDK-free `openai-image@1.0.0` adapter for exact model
  `gpt-image-2` / `2026-04-21`.
- Added the exact synchronous `openai-image-v1-sync` direct-media binding,
  `base64-only` output policy, ordered reference-image edits, and a
  registration-owned remote-safe model probe.
- Kept all code changes inside the Task 11 write set.

## RED Evidence

Command:

```text
NODE_OPTIONS=--unhandled-rejections=strict ./node_modules/.bin/vitest run packages/provider-adapters/test/openai-image.test.ts
```

Observed before production implementation:

```text
Test Files  1 failed (1)
Tests       57 failed | 1 passed (58)
```

The failures were the expected missing-feature failures:
`createOpenAiImageRegistration is not a function` and
`OpenAiImageAdapter is not a constructor`. The one passing negative test
expected invalid registration construction to throw and therefore also
confirmed that no usable implementation existed.

## GREEN Evidence

Focused adapter command after implementation:

```text
NODE_OPTIONS=--unhandled-rejections=strict ./node_modules/.bin/vitest run packages/provider-adapters/test/openai-image.test.ts
```

Observed:

```text
Test Files  1 passed (1)
Tests       58 passed (58)
```

Required regression command:

```text
NODE_OPTIONS=--unhandled-rejections=strict ./node_modules/.bin/vitest run packages/provider-adapters/test/openai-image.test.ts packages/provider-adapters/test/media-http-transport.test.ts packages/provider-adapters/test/registry.test.ts
```

Observed:

```text
Test Files  3 passed (3)
Tests       129 passed (129)
```

Type check:

```text
./node_modules/.bin/tsc --noEmit --pretty false
exit_code=0
```

## Covered Behavior

- One non-generative `GET /v1/models/gpt-image-2` probe with exact ID
  validation and no generation/edit fallback.
- Exact generation JSON and deterministic edit multipart descriptors with
  ordered repeated `image[]` files, task ownership resolution, MIME/grant
  agreement, filename preservation, and stable byte-semantic hashing.
- One to sixteen edit inputs, strict parameters, compression coupling, and
  all custom dimension boundaries before network access.
- Exactly one strict canonical base64 result, local materializer metadata as
  the sole returned width/height/MIME source, and URL/empty/multiple/
  malformed/oversized output rejection.
- Exact selection/profile/model/binding/snapshot pinning, concurrency,
  non-idempotent no-retry behavior, abort/deadline races, HTTP failure
  mapping, strict provider JSON, and redacted failures.

## Residual Risk

- No live provider request was made; verification is fixture/local only as
  required.

## Independent Review Fixes

The first independent review returned Spec/Quality FAIL with three findings.
The approved follow-up expanded the write set only to the shared media and
HTTP runtime boundaries required by those findings.

Review RED command:

```text
NODE_OPTIONS=--unhandled-rejections=strict ./node_modules/.bin/vitest run packages/provider-adapters/test/openai-image.test.ts packages/provider-adapters/test/media-http-transport.test.ts
```

Observed before the fixes:

```text
Test Files  2 failed (2)
Tests       9 failed | 101 passed (110)
```

The failures reproduced all three review findings: real transport rejection
of `image[]`, modality/protocol-version tampering being accepted, and media
responses being stopped by the ordinary 8 MiB runtime cap.

Review GREEN command after the fixes:

```text
NODE_OPTIONS=--unhandled-rejections=strict ./node_modules/.bin/vitest run packages/provider-adapters/test/openai-image.test.ts packages/provider-adapters/test/media-http-transport.test.ts
```

Observed:

```text
Test Files  2 passed (2)
Tests       110 passed (110)
```

The fixes now provide:

- Exact repeated `image[]` wire parts only after an authentic image grant is
  resolved; unsafe array spellings and non-image grants remain rejected.
- A real adapter edit through `ProviderMediaHttpTransport`, with ordered MIME,
  filename, bytes, exact content length, and one executor dispatch.
- Exact model input/output modalities and protocol contract version pinning in
  both registration and direct adapter construction.
- The unchanged 8 MiB ordinary control response limit plus a constructor-fixed
  64 MiB media response limit, with over-limit responses safely rejected.

Final required verification after the first-review fixes:

```text
NODE_OPTIONS=--unhandled-rejections=strict ./node_modules/.bin/vitest run packages/provider-adapters/test/openai-image.test.ts packages/provider-adapters/test/media-http-transport.test.ts packages/provider-adapters/test/registry.test.ts

Test Files  3 passed (3)
Tests       139 passed (139)

./node_modules/.bin/tsc --noEmit --pretty false
exit_code=0

git diff --check
exit_code=0
```

## Verified Second-Review Fixes

The second independent review returned Spec/Quality FAIL with three verified
protocol findings:

- `response_format` was still sent to both GPT Image 2 endpoints even though
  GPT Image models always return Base64 and do not support that parameter.
- The strict response schema accepted only `{ data }`, rejecting the required
  `created` field and documented `background`, `output_format`, `quality`,
  `size`, and nested token-usage metadata.
- Request limit construction used a fallback correlation ID instead of the
  parsed request correlation ID after resource resolution.

The regression-only RED run was:

```text
NODE_OPTIONS=--unhandled-rejections=strict ./node_modules/.bin/vitest run packages/provider-adapters/test/openai-image.test.ts

Test Files  1 failed (1)
Tests       13 failed | 56 passed (69)
```

A narrower run made the two wire violations and official-response rejection
directly observable:

```text
NODE_OPTIONS=--unhandled-rejections=strict ./node_modules/.bin/vitest run packages/provider-adapters/test/openai-image.test.ts -t 'omits unsupported response_format|accepts the strict official ImagesResponse|preserves correlation ID'

Test Files  1 failed (1)
Tests       3 failed | 1 passed | 67 skipped (71)
```

Both wire tests observed `response_format: "b64_json"`, and the complete
official response was rejected as `OUTPUT_INVALID`. The correlation regression
already passed against the old implementation because `executeProviderOperation`
preemptively remapped a deadline failure at that exact boundary. The adapter
still now passes `request.correlation_id` directly into request-limit
construction, removing its reliance on that higher-level remapping behavior.

After the fixes, the targeted GREEN run was:

```text
NODE_OPTIONS=--unhandled-rejections=strict ./node_modules/.bin/vitest run packages/provider-adapters/test/openai-image.test.ts -t 'omits unsupported response_format|accepts the strict official ImagesResponse|preserves correlation ID|rejects missing created'

Test Files  1 passed (1)
Tests       5 passed | 66 skipped (71)
```

The final implementation removes `response_format` from generation JSON and
edit multipart fields, requires `created` plus one canonical Base64 result,
strictly whitelists the documented response and nested usage fields, rejects
URL/mixed/unknown/malformed output, and continues to derive returned MIME and
dimensions only from the local materializer.

Final required verification after the second-review fixes:

```text
NODE_OPTIONS=--unhandled-rejections=strict ./node_modules/.bin/vitest run packages/provider-adapters/test/openai-image.test.ts packages/provider-adapters/test/media-http-transport.test.ts packages/provider-adapters/test/registry.test.ts

Test Files  3 passed (3)
Tests       145 passed (145)

./node_modules/.bin/tsc --noEmit --pretty false
exit_code=0

git diff --check
exit_code=0
```

## Verified Third-Review Fixes

The third independent review found that the model probe still shared the
64 MiB media transport, provider-core `CONFIG_INVALID` semaphore failures were
rewritten as retryable `TIMEOUT`, and the real multipart test did not explicitly
assert the two intentionally unsupported fields were absent from wire bytes.

The regression RED run was:

```text
NODE_OPTIONS=--unhandled-rejections=strict ./node_modules/.bin/vitest run packages/provider-adapters/test/openai-image.test.ts

Test Files  1 failed (1)
Tests       2 failed | 71 passed (73)
```

The failures proved that the old registration rejected separate control/media
dependencies and that a real provider-core `CONFIG_INVALID` concurrency error
was returned as retryable `TIMEOUT`.

The final implementation now:

- accepts an ordinary control transport for the non-generative model probe and
  a distinct media transport for generation/edit;
- proves the probe rejects a response above the ordinary 8 MiB cap;
- strictly recognizes the provider-core adapter identity and preserves
  `CANCELLED`, `TIMEOUT`, and nonretryable `CONFIG_INVALID` semantics; and
- asserts encoded edit multipart bytes contain neither `response_format` nor
  `input_fidelity`.

Final verification after the third-review fixes:

```text
NODE_OPTIONS=--unhandled-rejections=strict ./node_modules/.bin/vitest run packages/provider-adapters/test/openai-image.test.ts packages/provider-adapters/test/media-http-transport.test.ts packages/provider-adapters/test/registry.test.ts

Test Files  3 passed (3)
Tests       147 passed (147)

./node_modules/.bin/tsc --noEmit --pretty false
exit_code=0
```
