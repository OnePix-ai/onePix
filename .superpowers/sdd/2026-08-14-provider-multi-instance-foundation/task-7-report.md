# Task 7 Report: Aliased provider profiles in Settings

## Summary

- Replaced the fixed-row provider editor with one compact configured-profile
  list, one inline add form, and at most one inline expanded profile. Alias is
  primary identity; safe provider display metadata is secondary. No dialog,
  route, nested window, card stack, generic IPC, Node access, or raw JSON editor
  was added.
- Added `ProviderAddForm`, `ProviderProfileCard`, and `provider-form-state`.
  `ProviderSettings` now remains a small loader/orchestrator and owns the exact
  immutable `ReadonlyMap<ProviderProfileId, ProviderOperationState>`.
- The add form filters safe templates by capability, emits a deterministic
  schema-valid required alias, renders only closed template-declared non-secret
  fields, and creates one atomic disabled profile. Repeating a template creates
  distinct identities; credentials still use the existing exact secret-safe
  command and clear after successful rotation.
- Added exact per-profile Save, Test, Enable/Disable, model-specific Set Default,
  guarded Remove, and RunningHub refresh behavior. Local ComfyUI keeps credential
  and proxy controls hidden. Operation and status state never cross profile IDs.
- Extended the narrow create request with optional alias/config/endpoint/limits/
  model IDs. It remains strict and rejects profile ID, enabled state, provider,
  template version, adapter, credential reference, and result-origin authority.
  Main reconstructs one complete candidate from the repository template, applies
  only declared editable fields, validates it, and always creates it disabled.
- Editable limits use a strict, non-empty partial command: Renderer sends only
  template-declared keys, and Main merges them over template authority while
  preserving existing declared values on unrelated updates. Template-declared
  non-limit integers cross the boundary as bounded numbers, never input strings.
- Preserved only an allowlisted provider mutation error code across Main/preload;
  detailed Main messages are discarded. Renderer maps normalized alias and
  retained-reference conflicts to localized, non-sensitive copy.

## RED evidence

Atomic create seam, before implementation:

```text
pnpm vitest run packages/contracts/test/ipc.test.ts apps/desktop/test/provider-profile-mutations.test.ts apps/desktop/test/provider-settings-service.test.ts
```

Result: exit 1; 3 intended failures and 126 passing tests. The contract and
mutation parser rejected endpoint/model fields, and Main did not apply the
fields to the same prepared candidate.

Task 7 component behavior, before the extracted UI implementation:

```text
pnpm vitest run apps/desktop/test/provider-settings.test.tsx
```

Result: exit 1; 5 intended Task 7 failures and 7 existing passing tests. The old
fixed editor had no template add flow, alias collision behavior, exact profile
actions, guarded removal, or single-expansion semantics.

Safe authoritative error propagation, before Main/preload normalization:

```text
pnpm vitest run apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts
```

Result: exit 1; 2 intended failures and 127 passing tests. Known conflict and
referenced-profile errors collapsed to generic internal/preload errors.

Electron restart proof was added before fixture persistence/template support:

```text
pnpm playwright test tests/e2e/provider-settings.electron.spec.ts --grep "persists two same-template"
```

Result: exit 1. The repository fixture exposed no safe templates, so the new
Add Provider control was correctly disabled. The fixture was then migrated to
the real typed create/list/update/remove/default surface and atomic userData JSON
persistence; no provider or external-network credentials are used.

Self-review also produced focused behavior REDs before each correction:

- StrictMode save lifecycle: 1 selected failure, stuck at `Saving provider`.
- Long display-name suggestion: 1 selected failure, suggested alias exceeded 64
  Unicode code points.
- Exact default accessibility: 1 selected failure, model ID was absent from the
  accessible button name.
- Affected localization suite: 1 failure because the page H2 and hidden profile
  H3 shared the same Chinese accessible name.
- Independent code review found two additional behavior gaps and both received
  focused REDs: current-default removal fell through to generic copy because the
  UI matched a nonexistent error code; and a synthetic integer template sent
  `config.seed` as string `"9"` instead of number `9`. Review also exposed the
  old whole-limits command mismatch, which required callers to send all eight
  keys even when a template declared only concurrency or total timeout.

## GREEN evidence

Final exact Task 7 focused command:

```text
pnpm vitest run apps/desktop/test/provider-settings.test.tsx packages/contracts/test/ipc.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts
```

Result: exit 0; 4/4 files and 251/251 tests passed.

Final affected mutation/settings/localization command:

```text
pnpm vitest run apps/desktop/test/provider-profile-mutations.test.ts apps/desktop/test/provider-settings-service.test.ts apps/desktop/test/localization.test.ts apps/desktop/test/renderer-localization.test.tsx packages/provider-adapters/test/provider-template-catalog.test.ts
```

Result: exit 0; 5/5 files and 65/65 tests passed. Synthetic component and Main
reconstruction coverage proves one numeric config field plus independently
declared concurrency and total-timeout fields; undeclared config/limit keys fail.

Final desktop restart and responsive-layout proof, run with test-only Electron/
GUI/loopback permission:

```text
pnpm playwright test tests/e2e/provider-settings.electron.spec.ts
```

Result: exit 0; 2/2 tests passed. The first test covers the existing provider
kinds, explicit save/test/enable flows, safe failure copy, one inline editor,
and non-overlapping 1280x800 and 390x844 layouts. The second creates Production
and Staging from the same template, closes Electron, relaunches with the exact
same userData directory, and verifies stable profile IDs, aliases, and rows.

Provider core, run with test-only loopback permission:

```text
pnpm test:provider-core
```

Result: exit 0; 35/35 files and 1046/1046 tests passed; 372 loopback
connections, zero external connections, and 36 guard-ready processes. The
initial sandbox-only run failed 116 listener-dependent tests solely with
`listen EPERM 127.0.0.1`; 929 tests passed and zero external connections were
attempted before the approved rerun.

Final root typecheck:

```text
pnpm typecheck
```

Result: exit 0.

## Security and UI self-review

- The Renderer receives only Task 6 safe template/profile projections. It never
  renders or retains `credential_ref`, profile `config`, secret values, endpoint
  query/path material, transport headers, or Main error details. Secret inputs
  are write-only UI state and are never repopulated.
- The create and update paths send only closed editable values. Main rebuilds
  adapter/provider/template/model authority and rejects unknown or undeclared
  config, endpoint, model, and limit fields before prepare/persistence. Shared
  provider-template authority accepts differences only for declared config and
  execution-limit metadata and validates each declared field's closed bounds.
- Alias validation mirrors trim, Unicode whitespace collapse, 1-64 Unicode code
  points, control/format rejection, and NFKC case-insensitive provider-local
  collision matching. The same alias remains valid for a different provider ID.
- One row's pending save/test/remove/default/refresh operation is keyed by exact
  `profile_id`; immutable map replacement and operation tokens prevent stale or
  cross-row completion. StrictMode effect replay has an explicit regression test.
- Keyboard order is fields, RunningHub refresh when present, Test, Save, then
  enable/default/remove actions. Labels are semantic; default controls include
  the exact model ID; long alias/display/model text wraps and remains available
  through accessible names and `title` metadata.
- `git diff --check` and both Electron fixture `node --check` commands pass.
  The production/public-contract/preload/fixture scan has zero matches for
  `provider:upsert`, `providerUpsert`, `providers.upsert`, or `.upsert(`. No
  MoneyPrinterTurbo linkage, Python, generic IPC, dynamic code, or alternate
  product-facing spelling was added. Established internal `OnePixApi` TypeScript
  identifiers are not product-facing copy.
- `apps/desktop/src/preload/global.d.ts` required no edit: it already derives
  `Window.onePix` from `OnePixApi`, and root typecheck proves the updated narrow
  create shape. No unrelated contract/Main/preload boundary was expanded.
- Mandatory independent review reported no Critical findings. Its two Important
  findings (default-removal code and integer/limits propagation) were confirmed
  with REDs, corrected, and covered by the final matrices above.

## Gate note

`pnpm provider-core:audit` was invoked before commit and correctly reported
`PROVIDER_CORE_CANDIDATE_DIRTY_OR_CHANGED` plus missing local/package/trusted
evidence for the dirty candidate. The executable provider-core test gate itself
is fully green above. The audit is rerun on clean Task 7 HEAD after commit and
its exact result is handed off separately.

## Commit

`feat: add aliased provider profiles in settings` (this report is included in
the commit).
