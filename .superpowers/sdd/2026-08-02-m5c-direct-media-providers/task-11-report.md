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

- The pre-existing shared `ProviderMediaHttpTransport` part-name whitelist
  currently accepts identifier-shaped names but not the OpenAI wire spelling
  `image[]`. The adapter emits the required repeated `image[]` descriptors,
  and its tests lock their order, filename, MIME, and bytes. Production wire
  encoding still requires a narrowly reviewed shared-transport change owned
  outside this task's explicit write set. No workaround using `FormData`, a
  manual body, or a non-contract field was introduced.
- No live provider request was made; verification is fixture/local only as
  required.
