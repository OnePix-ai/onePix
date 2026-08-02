# Task 15 Report: Kling Video And Multi-Field Credentials

## Scope

- Added the exact Kling Video adapter, schemas, registration, and public exports.
- Added request-scoped Kling HS256 JWT authorization and deterministic external task identity.
- Added the schema-version-1 encrypted Main credential envelope and kept Renderer-facing credential handoff ephemeral.
- Removed the Kling method/path exception from generic `ProviderHttpTransport`; it again applies only StrictJson and the ordinary 1 MiB body limit.
- Added an internal WeakMap-branded Kling media submission grant issued only after exact adapter, profile, model, and protocol verification. The media transport requires the authentic grant to match the exact provider, profile, credential, origin, image-to-video path, and model before it accepts bare JPEG Base64.
- Enforced the 10 MiB decoded JPEG limit before opening the source, checked the encoded budget before allocating the wire body, rejected noncanonical Base64 and non-JPEG edges without a full decode allocation, and wiped owned source copies and encoded buffers.

## TDD Evidence

The original Task 15 implementation used test-first coverage for the adapter and credential envelope. This independent review fix recorded a separate red-green cycle.

Baseline before review fixes:

```text
./node_modules/.bin/vitest run packages/provider-adapters/test/kling-video.test.ts apps/desktop/test/provider-credential-service.test.ts apps/desktop/test/provider-credential-bridge.test.ts packages/provider-adapters/test/media-http-transport.test.ts packages/provider-adapters/test/registry.test.ts

Test Files  5 passed (5)
Tests       118 passed (118)
```

Observed RED evidence:

```text
./node_modules/.bin/vitest run packages/provider-adapters/test/media-http-transport.test.ts -t "does not relax generic StrictJson"

Test Files  1 failed (1)
Tests       1 failed | 45 skipped (46)
Reason      generic ProviderHttpTransport dispatched bare JPEG Base64 on the Kling-looking route

./node_modules/.bin/vitest run packages/provider-adapters/test/kling-video.test.ts

Test Files  1 failed (1)
Tests       6 failed | 19 passed (25)
Reasons     no branded grant; real media submission rejected; >1 MiB and 10 MiB rejected; 10 MiB+1 opened its source
```

Final requested local verification after GREEN:

```text
./node_modules/.bin/vitest run packages/provider-adapters/test/kling-video.test.ts apps/desktop/test/provider-credential-service.test.ts apps/desktop/test/provider-credential-bridge.test.ts packages/provider-adapters/test/media-http-transport.test.ts packages/provider-adapters/test/registry.test.ts

Test Files  5 passed (5)
Tests       124 passed (124)

./node_modules/.bin/vitest run packages/provider-adapters/test/dashscope-image.test.ts packages/provider-adapters/test/dashscope-vision.test.ts

Test Files  2 passed (2)
Tests       89 passed (89)

./node_modules/.bin/tsc --noEmit --pretty false
exit_code=0

git diff --check
exit_code=0
```

## Covered Behavior

- Strict encrypted `kling-access-secret` envelope validation, key bounds, corrupt input rejection, and no plaintext Renderer persistence.
- Request-scoped signed JWT authorization with bounded claims and secret byte cleanup.
- Exact text-to-video and image-to-video payloads, bare JPEG Base64, model parameter validation, and redacted request failures.
- Generic transport StrictJson isolation; authentic Kling-only media authority; wrong provider, profile, origin, path, credential, model, absent grant, copied grant, descriptor copy, proxy, accessor, malformed Base64, and non-JPEG rejection before dispatch.
- Valid image-to-video submissions above 1 MiB and at the exact 10 MiB decoded boundary, early decoded and encoded overflow rejection, and owned encoded-body cleanup.
- Stable privacy-preserving external task IDs, async submission/polling, fixture-backed reconciliation, restart recovery, and no duplicate submit.
- Unsupported remote cancellation detachment and bounded `kling-managed` output materialization.
- Exact profile, model, binding, protocol, snapshot, and Registry identity checks.

## Residual Risk

- No live Kling credential or provider request was used; verification is local and fixture-backed.
- JavaScript strings are immutable, so the canonical bare Base64 value cannot be explicitly wiped; all owned byte buffers created while reading, validating, budgeting, and encoding it are wiped on success and failure paths.
