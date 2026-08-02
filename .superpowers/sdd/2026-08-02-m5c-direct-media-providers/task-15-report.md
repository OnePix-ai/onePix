# Task 15 Report: Kling Video And Multi-Field Credentials

## Scope

- Added the exact Kling Video adapter, schemas, registration, and public exports.
- Added request-scoped Kling HS256 JWT authorization and deterministic external task identity.
- Added the schema-version-1 encrypted Main credential envelope and kept Renderer-facing credential handoff ephemeral.
- Extended the bounded media transport only for canonical bare JPEG Base64 on the exact Kling image-to-video route.

## TDD Evidence

The initial tests were RED because the Kling adapter exports, multi-field credential envelope, and provider protocol did not exist. The implementation worker did not preserve an exact aggregate RED count in the controller transcript; the missing-feature failures were resolved incrementally before the controller verification below.

Focused adapter and credential verification:

```text
./node_modules/.bin/vitest run packages/provider-adapters/test/kling-video.test.ts apps/desktop/test/provider-credential-service.test.ts apps/desktop/test/provider-credential-bridge.test.ts

Test Files  3 passed (3)
Tests       44 passed (44)
```

Final requested local verification:

```text
NODE_OPTIONS=--unhandled-rejections=strict ./node_modules/.bin/vitest run packages/provider-adapters/test/kling-video.test.ts apps/desktop/test/provider-credential-service.test.ts apps/desktop/test/provider-credential-bridge.test.ts packages/provider-adapters/test/media-http-transport.test.ts packages/provider-adapters/test/registry.test.ts

Test Files  5 passed (5)
Tests       118 passed (118)

./node_modules/.bin/tsc --noEmit --pretty false
exit_code=0

git diff --check
exit_code=0
```

## Covered Behavior

- Strict encrypted `kling-access-secret` envelope validation, key bounds, corrupt input rejection, and no plaintext Renderer persistence.
- Request-scoped signed JWT authorization with bounded claims and secret byte cleanup.
- Exact text-to-video and image-to-video payloads, bare JPEG Base64, model parameter validation, and redacted request failures.
- Stable privacy-preserving external task IDs, async submission/polling, fixture-backed reconciliation, restart recovery, and no duplicate submit.
- Unsupported remote cancellation detachment and bounded `kling-managed` output materialization.
- Exact profile, model, binding, protocol, snapshot, and Registry identity checks.

## Residual Risk

- No live Kling credential or provider request was used; verification is local and fixture-backed.
- The exact-route bare JPEG Base64 transport exception requires independent security review before integration.
