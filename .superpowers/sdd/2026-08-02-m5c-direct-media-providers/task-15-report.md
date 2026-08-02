# Task 15 Report: Kling Video And Multi-Field Credentials

## Scope

- Added the exact Kling Video adapter, schemas, registration, and public exports.
- Added request-scoped Kling HS256 JWT authorization and deterministic external task identity.
- Added the schema-version-1 encrypted Main credential envelope and kept Renderer-facing credential handoff ephemeral.
- Kept generic `ProviderHttpTransport` on StrictJson and the ordinary 1 MiB body limit while adding a bounded structured query contract. The own-data boundary rejects proxies, accessors, symbols, non-enumerable fields, and non-plain prototypes before sorting names and emitting one canonical percent-encoded query.
- Added an internal WeakMap-branded Kling media submission grant issued only after exact adapter, profile, model, protocol version, and complete provider-owned parameter schema verification.
- Persisted the accepted Kling text-to-video or image-to-video operation in the shared recovery binding. The async runtime now compares an expected operation against both `store.require()` and `store.bind()` results before transition, poll, or materialization I/O. An expected operation requires an exact persisted match, while recoveries with no expected operation retain legacy compatibility for other providers.
- Published `negative_prompt` as a string bounded to 2,500 characters and routed caller values through the provider-owned validator.
- Released and cleared the adapter-owned bare Base64 submit-body reference when the single submit attempt settles, before polling and materialization.
- Replaced JPEG edge-byte checks with bounded marker and segment validation, including exact SOF/SOS lengths, nonzero frame dimensions, sane unique component declarations, scan-to-frame component binding, at least one entropy byte per SOS, and an exact terminal marker. Scan accounting counts ordinary and stuffed `FF00` entropy bytes but not fill or restart markers. The decoder-verified 1x1 baseline fixture replaces an older progressive fixture containing an empty scan; the exact 10 MiB fixture extends that baseline with legal bounded application segments.

## TDD Evidence

Baseline before this review round:

```text
./node_modules/.bin/vitest run packages/provider-adapters/test/kling-video.test.ts packages/provider-adapters/test/media-http-transport.test.ts packages/provider-adapters/test/direct-media-async-runtime.test.ts packages/provider-adapters/test/direct-media-task-bindings.test.ts packages/provider-adapters/test/registry.test.ts

Test Files  5 passed (5)
Tests       149 passed (149)
```

Focused RED was recorded before production edits:

```text
./node_modules/.bin/vitest run packages/provider-adapters/test/http-transport.test.ts -t "structured query"

Test Files  1 failed (1)
Tests       1 failed | 62 skipped (63)
Reason      executor URL omitted the structured query

./node_modules/.bin/vitest run packages/provider-adapters/test/http-transport.test.ts -t "unbounded or malformed"

Test Files  1 failed (1)
Tests       1 failed | 62 skipped (63)
Reason      malformed query reached execution instead of failing CONFIG_INVALID

./node_modules/.bin/vitest run packages/provider-adapters/test/http-transport.test.ts -t "query getters"

Test Files  1 failed (1)
Tests       1 failed | 63 skipped (64)
Reason      getter, proxy, symbol, and non-enumerable queries all reached execution

./node_modules/.bin/vitest run packages/provider-adapters/test/direct-media-bindings.test.ts packages/provider-adapters/test/direct-media-task-bindings.test.ts packages/provider-adapters/test/kling-video.test.ts

Test Files  3 failed (3)
Tests       9 failed | 57 passed (66)
Reasons     bounded strings and operation persistence were absent; reconciliation failed;
            Kling operation mismatch could not be bound; submit JSON retained image bytes;
            alternate schema/version was accepted; marker-wrapped garbage reached execution

./node_modules/.bin/vitest run packages/provider-adapters/test/kling-video.test.ts -t "structurally invalid JPEG"

Test Files  1 failed (1)
Tests       2 failed | 27 skipped (29)
Reason      empty SOF/SOS segments and an SOS component absent from the frame
            both passed structural validation
```

This independent recovery review recorded a second focused RED before its
production edits:

```text
./node_modules/.bin/vitest run packages/provider-adapters/test/direct-media-async-runtime.test.ts packages/provider-adapters/test/kling-video.test.ts -t "rejects persisted recovery substitution|rejects a newly bound recovery|rejects structurally invalid JPEG"

Test Files  2 failed (2)
Tests       6 failed | 2 passed | 68 skipped (76)
Reasons     persisted missing/opposite operations reached polling and materialization;
            zero-byte and restart-only SOS scans passed structural validation
```

The requested mutation checks killed both weakened implementations:

```text
Mutation    matchesExpectedOperation always returns true
Command     ./node_modules/.bin/vitest run packages/provider-adapters/test/direct-media-async-runtime.test.ts -t "rejects persisted recovery substitution|rejects a newly bound recovery"
Result      4 failed | 38 skipped (42)

Mutation    zero entropy is allowed
Command     ./node_modules/.bin/vitest run packages/provider-adapters/test/kling-video.test.ts -t "no entropy-coded scan data|only a restart marker in the scan"
Result      2 failed | 32 skipped (34)
```

## Final Verification

```text
./node_modules/.bin/vitest run packages/provider-adapters/test/http-transport.test.ts -t "structured query|unbounded or malformed|query getters"

Test Files  1 passed (1)
Tests       3 passed | 61 skipped (64)

./node_modules/.bin/vitest run packages/provider-adapters/test/direct-media-async-runtime.test.ts packages/provider-adapters/test/kling-video.test.ts

Test Files  2 passed (2)
Tests       76 passed (76)

./node_modules/.bin/vitest run packages/provider-adapters/test/kling-video.test.ts packages/provider-adapters/test/media-http-transport.test.ts packages/provider-adapters/test/direct-media-bindings.test.ts packages/provider-adapters/test/direct-media-task-bindings.test.ts packages/provider-adapters/test/direct-media-async-runtime.test.ts packages/provider-adapters/test/registry.test.ts packages/provider-adapters/test/dashscope-image.test.ts packages/provider-adapters/test/dashscope-vision.test.ts apps/desktop/test/provider-credential-service.test.ts apps/desktop/test/provider-credential-bridge.test.ts

Test Files  10 passed (10)
Tests       303 passed (303; includes the prior 293-test regression set)

./node_modules/.bin/tsc --noEmit --pretty false
exit_code=0

git diff --check
exit_code=0

ffmpeg -hide_banner -loglevel error -i <decoder-produced-1x1.jpg> -f null -
exit_code=0; fixture_bytes=222

ffmpeg -hide_banner -loglevel error -i <exact-10mib-app-extended.jpg> -f null -
exit_code=0; fixture_bytes=10485760
```

The unfiltered 64-test HTTP file could not bind its loopback listeners in this
sandbox (`listen EPERM: operation not permitted 127.0.0.1`): 7 non-listen tests
passed and 57 listener-dependent tests failed at setup. The selected structured
query tests above execute without listeners and passed through the real
`ProviderHttpTransport` executor. The controller already ran the full HTTP file
64/64.

## Covered Behavior

- Generic StrictJson/1 MiB isolation, adversarial own-data query rejection with zero executor calls, and exact canonical reconciliation query execution.
- Authentic exact-scoped Kling grant enforcement across provider, profile, model, credential, origin, and path.
- Genuine JPEG submission above 1 MiB and at exactly 10 MiB; overflow, malformed Base64, non-JPEG, marker-wrapped garbage, empty SOF/SOS, cross-component scans, zero-entropy scans, and restart-only scans are rejected. Production performs bounded structural validation, not pixel decoding.
- Exact text/image operation recovery with only the required store read before persisted mismatch rejection, zero transition/poll/materialization I/O, and no resubmission; legacy operation-less expectations remain compatible.
- Protocol version `1.0.0`, complete parameter schema equality, bounded negative prompt validation, and grant issuance behind exact configuration.
- Submit body/reference cleanup before polling, owned byte/body wiping, DashScope compatibility, credential envelope behavior, shared runtime/store compatibility, and registry identity checks.

## Residual Risk

- No live Kling credential or provider request was used; verification is local and fixture-backed.
- JPEG validation is bounded structural validation, not pixel decoding.
- JavaScript strings are immutable, so copied strings outside adapter and transport ownership cannot be explicitly wiped.
