# Task 12 Report: Seedream Image

## Scope

- Added the exact `volcengine-ark-media@1.0.0` Seedream image registration.
- Added synchronous `ark-image-v3-sync@1.0.0` generation for `doubao-seedream-5-0-260128`.
- Reused the reviewed direct-media data URL preparation and base64 materialization boundaries.
- Added focused registration, request, media, response, failure, and Registry tests.

## TDD Evidence

RED:

```text
Test Files  1 failed (1)
Tests       51 failed | 1 passed (52)
```

The failures were caused by the absent Ark registration, adapter, and parameter validator. One test fixture error involving a precomputed protocol digest was corrected before production implementation.

GREEN after implementation:

```text
Test Files  1 passed (1)
Tests       52 passed (52)
```

Additional boundary assertions for parameter defaults and oversized Base64 output increased the focused suite to 54 tests.

Follow-up RED for official usage metadata:

```text
Test Files  1 failed (1)
Tests       1 failed | 64 passed (65)
```

Follow-up GREEN after adding the strict usage whitelist:

```text
Test Files  1 passed (1)
Tests       65 passed (65)
```

## Exact Binding

- Provider: `volcengine-ark`
- Credential: bearer
- Adapter: `volcengine-ark-media@1.0.0`
- Model: `doubao-seedream-5-0-260128` / `260128`
- Capability and operation: `image` / `ark-image`
- Protocol: `ark-image-v3-sync@1.0.0`
- Output policy: `base64-only`
- Connection mode: `local-validation`

The immutable initial binding accepts only `1920x1080`, `1080x1920`, and `2048x2048`. Unsupported dimensions are rejected locally and are never resized or upscaled.

## Security And Behavior

- Requests always fix `response_format=b64_json`, `sequential_image_generation=disabled`, and `stream=false`.
- Zero through six ordered task-owned reference images are encoded by the shared bounded data URL helper.
- The exact parameter schema declares only int32 `seed`, `guidance_scale` from 1 through 10, and boolean `watermark` with a false default.
- Undeclared `quality`, `style`, aliases, route controls, and provider-owned fields fail before resources or network.
- The single non-idempotent POST is never retried after transmission.
- Responses require the exact model, creation timestamp, and one canonical Base64 result. URL, mixed, empty, multiple, malformed, oversized, duplicate-key, deeply nested, and unknown-field responses fail closed.
- Optional official `usage` metadata is accepted only with required non-negative safe integer `generated_images`, `output_tokens`, and `total_tokens`. It is ignored when deriving the returned artifact, MIME type, and dimensions.
- Failures expose neither bearer material, prompts, data URLs, output bytes, nor provider response details.

## Residual Risk

No live Volcengine credential or provider request was used. Task 16 must compose the production Utility resource resolver, base64 materializer, media transport, and immutable Registry snapshot before end-to-end provider use.
