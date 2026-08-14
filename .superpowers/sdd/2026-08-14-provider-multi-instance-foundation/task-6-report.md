# Task 6 Report: Safe provider-instance IPC commands

## Summary

- Added the fixed `provider:template-list` command. Main sources it from the
  repository-owned provider template catalog; Renderer receives an exact,
  schema-validated safe template projection and no generic invoke primitive.
- Kept Task 5's reviewed narrow `create`, `update`, `setDefault`, and `remove`
  commands intact. No whole-profile route, compatibility alias, or Renderer
  draft was restored.
- Renderer profile responses now retain the safe V4 identity fields required by
  the settings flow: `alias`, `template_id`, and `template_version`, alongside
  existing safe profile/default fields and `credential_configured`.
  `config` and `credential_ref` are explicitly removed before projection.
- Hardened template projection beyond the catalog base schema: nested model
  metadata cannot carry credential-like keys/material, task IDs, absolute
  filesystem paths, or directory/path keys. The built-in template catalog passes
  this boundary unchanged, preserving its exact audited defaults.
- `global.d.ts` remains correct without a source edit because it declares
  `Window.onePix` as the runtime `OnePixApi` type; the updated API method is
  therefore visible to the global declaration automatically. Root typecheck and
  the public API type contract prove the correspondence.

## RED evidence

First, the missing route/method/profile projection behavior was tested before
production changes:

```text
pnpm vitest run packages/contracts/test/ipc.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts

Test Files  3 failed (3)
Tests  10 failed | 215 passed (225)
```

The failures were the intended gaps: `providerTemplateList` was undefined, its
Main handler was absent, `api.providers.templates` was absent, and the old
renderer-profile schema rejected the new safe V4 identity projection.

During leakage self-review, a second real contract gap was found and tested
before its implementation:

```text
pnpm vitest run packages/contracts/test/ipc.test.ts

Test Files  1 failed (1)
Tests  1 failed | 97 passed (98)
```

The failure showed that the base template schema accepted a nested
`parameter_schema` API key, task ID, or absolute output path. The final response
projection rejects all of them.

## GREEN evidence

Final Task 6 IPC/preload/settings command:

```text
pnpm vitest run packages/contracts/test/ipc.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts apps/desktop/test/provider-settings.test.tsx apps/desktop/test/renderer-app.test.tsx apps/desktop/test/renderer-localization.test.tsx

Test Files  6 passed (6)
Tests  293 passed (293)
```

Final root typecheck:

```text
pnpm typecheck
$ tsc -p tsconfig.json --noEmit --pretty false
```

Result: exit 0.

Provider-core suite, run with the required test-only loopback permission:

```text
pnpm test:provider-core

Test Files  35 passed (35)
Tests  1034 passed (1034)
PROVIDER_CORE loopback connections: 372
PROVIDER_CORE external connections: 0
PROVIDER_CORE guard ready processes: 36
```

Result: exit 0.

## Boundary audit and self-review

- Every new request uses the existing strict empty-request schema. Its response
  is strict at both the `templates` envelope and each template object. Main's
  generic handler validates request and response; preload's fixed-channel
  invocation validates request and response again.
- Main dispatches only a trusted, active sender to `provider:template-list` and
  retrieves template authority from `listProviderTemplates()` in Main. Renderer
  cannot supply provider, adapter, template defaults, model identity, or a
  catalog object.
- The existing Task 5 mutation request schemas remain strict and return only
  narrow mutation summaries. Their Main coordinator reconstructs authority from
  the current settings snapshot/template catalog. The removal lane, admission
  fence, lease, and drain behavior were not changed.
- Renderer profile sanitization starts from `SafeProviderProfileV4`, retains
  exact template identity/alias/default data, and removes both `config` and
  `credential_ref`. The handler test asserts the serialized combined catalog,
  profile, and template result contains no credential reference, secret,
  snapshot ID, message port, or `/private` path.
- The template contract test additionally rejects top-level and nested
  `credential_ref`, secret, API key, task ID, and path values.
- Final forbidden-linkage audit found no production/public-contract matches for
  `provider:upsert`, `providerUpsert`, `providers.upsert`, or `.upsert(`.
  `git diff --check` is clean.

## Files changed

- Contracts: `packages/contracts/src/ipc.ts`, `packages/contracts/src/index.ts`,
  and IPC tests.
- Desktop Main/preload: `apps/desktop/src/main/index.ts`,
  `ipc-handlers.ts`, `apps/desktop/src/preload/api.ts`, and the provider
  sanitizer.
- Typed consumers: IPC/preload/Renderer fixture tests and
  `tests/contract/ipc.contract.test.ts`.

## Commit

Pending commit at report-writing time: `feat: expose safe provider instance commands`.

---

## Fix round 1: complete renderer-template safety projection

### Finding and root cause

The original `rendererProviderTemplateSchema` evaluated its safety predicate
only on `profile_defaults.models[*].parameter_schema`. The base template schema
therefore still accepted absolute paths, task/snapshot IDs, and recognizable
secret strings in Renderer-visible `display_name` and editable field
defaults/options. Strict nested objects happened to reject some unsafe keys,
but that was not a complete-value boundary.

`strictJsonRecordSchema` already protects free-form parameter schemas, while
`isSensitiveSettingKey` is designed for settings and would wrongly reject safe
template fields such as `credential_kind`; neither was a complete template
matcher. The fix introduces one shared contract-safety helper in model-ports,
`isRendererSafeMetadataValue`, reusing the existing unsafe-string and
credential-key rules while adding exact task/snapshot/path checks. IPC validates
the complete parsed template with that one helper instead of maintaining a
second local firewall.

### RED evidence

```text
pnpm vitest run packages/contracts/test/ipc.test.ts

Test Files  1 failed (1)
Tests  1 failed | 97 passed (98)
```

The new behavior test failed because unsafe display names and editable defaults
or enum options were outside the original parameter-schema-only check.

### GREEN evidence

Shared-helper and shipped-catalog checks:

```text
pnpm vitest run packages/contracts/test/ipc.test.ts

Test Files  1 passed (1)
Tests  98 passed (98)

pnpm vitest run packages/provider-adapters/test/provider-template-catalog.test.ts

Test Files  1 passed (1)
Tests  34 passed (34)
```

Final focused Task 6 matrix:

```text
pnpm vitest run packages/contracts/test/ipc.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts apps/desktop/test/provider-settings.test.tsx apps/desktop/test/renderer-app.test.tsx apps/desktop/test/renderer-localization.test.tsx packages/provider-adapters/test/provider-template-catalog.test.ts

Test Files  7 passed (7)
Tests  327 passed (327)
```

```text
pnpm typecheck
$ tsc -p tsconfig.json --noEmit --pretty false
```

Result: exit 0.

```text
pnpm test:provider-core

Test Files  35 passed (35)
Tests  1034 passed (1034)
PROVIDER_CORE loopback connections: 372
PROVIDER_CORE external connections: 0
PROVIDER_CORE guard ready processes: 36
```

Result: exit 0 with test-only loopback permission.

### Complete-boundary proof

- The new complete-value test rejects unsafe display names; editable string
  defaults and enum options; direct and nested credential/API-key/token values;
  exact task IDs; provider snapshot IDs and bodies; and absolute paths, both
  outside and inside `parameter_schema`.
- It accepts a realistic safe provider label, normal model-label editable value,
  ordinary enum values, and the complete current catalog. The `Empathy` label
  is an explicit positive case: no substring `path` false positive occurs.
- The matcher permits only JSON-like plain data, so MessagePorts and other
  non-data objects cannot cross the projection. It preserves the catalog
  schema's deep-freeze result and does not alter catalog authority or defaults.
- Final `git diff --check` is clean; the production/public-contract legacy
  upsert audit has no matches.

### Fix-round files

- `packages/model-ports/src/generation/common.ts`
- `packages/model-ports/src/generation/index.ts`
- `packages/contracts/src/ipc.ts`
- `packages/contracts/test/ipc.test.ts`

---

## Fix round 2: descriptor-safe Renderer template cloning

### Finding, scope, and final seam

Receiving review found three remaining Renderer-boundary defects: normalized
`credential_ref` escaped the suffix-only sensitive-key matcher; the free-form
metadata value reached `deepFreeze` by identity and froze caller-owned input;
and recursive `Object.entries` could invoke a caller-owned getter.

The fix deliberately does **not** change global `providerTemplateSchema`
semantics. `rendererProviderTemplateSchema` now preprocesses an untrusted
complete template with `cloneRendererSafeMetadataValue`, then supplies that
fresh value to the existing `providerTemplateSchema` parser/freezer. Thus the
catalog/Main contract remains authoritative and unchanged; only the Renderer
projection obtains descriptor-safe cloning and the stricter safety boundary.

The helper checks property descriptors before reading values. It fail-closes on
accessors, symbols, non-enumerables, holes/extra array properties, custom
prototypes, and non-JSON values, then creates fresh arrays/null-prototype
records. It rejects credential/reference, token/auth/bearer, task/snapshot,
path/directory keys and recognizable secret/path/task/snapshot values without
using JSON stringify/parse or structured cloning. `credential_kind`, numeric
token budgets, ordinary authentication prose, standard JSON Schema metadata,
and the reviewed `/vN` relative endpoint form remain safe.

### RED evidence

Direct red tests, before production changes:

```text
pnpm vitest run packages/model-ports/test/provider-template-contracts.test.ts packages/contracts/test/ipc.test.ts

Test Files  2 failed (2)
Tests  5 failed | 127 passed (132)
```

They proved that nested `credential_ref` was accepted, output metadata shared
identity with caller input and froze it, and accessor/symbol/non-enumerable
descriptor shapes were accepted. (The pre-existing custom-prototype check was
already red-free and remains explicitly covered.)

The complete shipped-catalog proof then exposed one real compatibility red:

```text
pnpm vitest run packages/provider-adapters/test/provider-template-catalog.test.ts

Test Files  1 failed (1)
Tests  1 failed | 34 passed (35)
```

The DashScope result origin
`https://dashscope-result.oss-cn-hangzhou.aliyuncs.com` matched the former
overbroad generic three-dot-segment JWT pattern. The matcher now recognizes a
standard JWT (`eyJ...`) instead, retaining secret detection while avoiding a
hostname false positive.

### GREEN evidence

Focused safety, IPC, and shipped catalog:

```text
pnpm vitest run packages/model-ports/test/provider-template-contracts.test.ts packages/contracts/test/ipc.test.ts packages/provider-adapters/test/provider-template-catalog.test.ts

Test Files  3 passed (3)
Tests  167 passed (167)
```

Desktop IPC/preload/settings suite:

```text
pnpm vitest run apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts apps/desktop/test/provider-configuration-coordinator.test.ts apps/desktop/test/provider-settings-catalog.test.ts apps/desktop/test/provider-settings-migration.test.ts apps/desktop/test/provider-settings-service.test.ts apps/desktop/test/settings-service.test.ts

Test Files  7 passed (7)
Tests  192 passed (192)
```

Renderer/settings-focused suite:

```text
pnpm vitest run apps/desktop/test/provider-settings.test.tsx apps/desktop/test/renderer-app.test.tsx apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts

Test Files  4 passed (4)
Tests  193 passed (193)
```

Final combined affected suite after the `/v1` safe-endpoint positive coverage:

```text
pnpm vitest run packages/model-ports/test/provider-template-contracts.test.ts packages/contracts/test/ipc.test.ts packages/provider-adapters/test/provider-template-catalog.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts apps/desktop/test/provider-settings.test.tsx apps/desktop/test/renderer-app.test.tsx

Test Files  7 passed (7)
Tests  360 passed (360)
```

Fresh root typecheck:

```text
pnpm typecheck
$ tsc -p tsconfig.json --noEmit --pretty false
```

Provider-core initially received the expected sandbox-only loopback denial
(`listen EPERM: operation not permitted 127.0.0.1`); rerunning the unchanged
suite with its test-only loopback permission produced:

```text
pnpm test:provider-core

Test Files  35 passed (35)
Tests  1039 passed (1039)
PROVIDER_CORE loopback connections: 372
PROVIDER_CORE external connections: 0
PROVIDER_CORE guard ready processes: 36
```

### Self-review and audits

- `rendererProviderTemplateSchema` is the sole new clone/preprocess seam;
  global provider template parsing and its catalog authority were restored
  unchanged after review.
- Direct contract tests prove nested `credential_ref` and camel-case
  `credentialRef` rejection; safe cloned JSON Schema metadata has distinct
  identity, unfrozen inputs, and deeply frozen output.
- Getter tests prove no accessor evaluation; symbol, non-enumerable, and custom
  prototype tests prove fail-closed descriptor handling. The catalog test runs
  every shipped template through the Renderer-safe projection.
- Renderer `ProviderSettings` has no `credential_ref`, config, snapshot ID,
  filesystem-path, or `MessagePort` linkage. The production/public-contract
  upsert audit has zero matches for `provider:upsert`, `providerUpsert`,
  `providers.upsert`, and `.upsert(`. No generic Renderer invoke was added.
- Task 5 mutation/remove lease/fence/drain code was untouched. `git diff
  --check` is clean.

### Fix-round files

- `packages/model-ports/src/generation/common.ts`
- `packages/model-ports/src/generation/index.ts`
- `packages/contracts/src/ipc.ts`
- `packages/contracts/test/ipc.test.ts`
- `packages/provider-adapters/test/provider-template-catalog.test.ts`

---

## Fix round 3: contain hostile reflection and relative-path value bypasses

### Finding and implementation

Two review probes remained valid. A hostile `Proxy` can throw from reflection
operations, which previously escaped the `rendererProviderTemplateSchema`
preprocessor and therefore escaped `safeParse`. Also, the reviewed `/vN`
relative endpoint form bypassed the complete unsafe-string predicate, allowing
recognizable secret and task value segments.

The narrow IPC seam now catches all clone/reflection exceptions and returns the
existing invalid sentinel, making the result an ordinary Zod failure. It does
not attempt to inspect a Proxy without triggering its traps; it contains those
trap failures and remains fail-closed. Getter behavior is unchanged: ordinary
accessors are rejected by descriptor inspection without getter execution.

The shared safety helper now separates non-path secret/credential/URI
recognition from absolute-path recognition. `/vN` values still avoid a false
filesystem-path classification, but first pass non-path secret detection and
exact path-segment checks for task, timestamped task, credential reference, and
provider snapshot identities. Safe `/v1/chat/completions`, safe HTTPS origins,
and all shipped templates remain accepted.

### RED evidence

```text
pnpm vitest run packages/contracts/test/ipc.test.ts

Test Files  1 failed (1)
Tests  4 failed | 102 passed (106)
```

The four failures were the intended regressions: a `/v1/sk-proj-...` template
value was accepted, while `getPrototypeOf`, `ownKeys`, and
`getOwnPropertyDescriptor` traps escaped `safeParse`. Each Proxy case exercised
both root and nested template positions.

### GREEN evidence

```text
pnpm vitest run packages/contracts/test/ipc.test.ts

Test Files  1 passed (1)
Tests  106 passed (106)
```

```text
pnpm vitest run packages/model-ports/test/provider-template-contracts.test.ts packages/contracts/test/ipc.test.ts packages/provider-adapters/test/provider-template-catalog.test.ts

Test Files  3 passed (3)
Tests  170 passed (170)

pnpm typecheck
$ tsc -p tsconfig.json --noEmit --pretty false
```

```text
pnpm vitest run apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts apps/desktop/test/provider-settings.test.tsx apps/desktop/test/renderer-app.test.tsx apps/desktop/test/provider-configuration-coordinator.test.ts apps/desktop/test/provider-settings-catalog.test.ts apps/desktop/test/provider-settings-migration.test.ts apps/desktop/test/provider-settings-service.test.ts apps/desktop/test/settings-service.test.ts

Test Files  9 passed (9)
Tests  258 passed (258)
```

```text
pnpm test:provider-core

Test Files  35 passed (35)
Tests  1042 passed (1042)
PROVIDER_CORE loopback connections: 372
PROVIDER_CORE external connections: 0
PROVIDER_CORE guard ready processes: 36
```

The provider-core command was run with its required test-only loopback
permission.

### Self-review and audits

- The exception boundary is limited to `rendererProviderTemplateSchema`; global
  `providerTemplateSchema` remains unchanged and never becomes a Proxy
  containment API.
- The relative-path carve-out uses the same non-path secret recognition used by
  the complete contract-safety matcher; it cannot bypass recognizable secret,
  credential, task, or snapshot values. Tests reject `/v1/sk-proj-...`,
  `/v1/task_render_job`, and a valid 64-hex provider snapshot ID, while
  accepting `/v1/chat/completions`.
- Round 2 clone/isolation and descriptor guarantees remain covered by the IPC
  contract suite, and the shipped catalog remains Renderer-projection eligible.
- `git diff --check` is clean. Production/public contracts contain no
  `provider:upsert`, `providerUpsert`, `providers.upsert`, or `.upsert(` match;
  `ProviderSettings.tsx` contains no provider credential/config/snapshot/path/
  `MessagePort` linkage. Task 5 mutation/removal code is untouched.

### Fix-round files

- `packages/model-ports/src/generation/common.ts`
- `packages/contracts/src/ipc.ts`
- `packages/contracts/test/ipc.test.ts`
