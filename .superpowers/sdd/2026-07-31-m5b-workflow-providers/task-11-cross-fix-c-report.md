# Task 11 cross-fix C report

## Status

DONE

## Root cause

- Clean provider storage created only the OpenAI-compatible starter, so the
  flat settings UI had no ComfyUI or RunningHub rows to configure.
- Utility eagerly constructed executable workflow registrations for every
  profile. Disabled RunningHub profiles without credentials or mappings could
  therefore reject startup before they entered the supported configuration
  lifecycle.
- Main required credentials for every connection test, including local
  ComfyUI, while Utility registered connection tests only for OpenAI-compatible
  profiles.
- Dormant workflow starters retained an unverified runtime model, but Renderer
  did not promote that built-in model when packaged ComfyUI workflows were
  enabled or after RunningHub refresh proved mapping readiness.

## Lifecycle and API changes

- Fresh storage now atomically writes three disabled starters in stable order:
  OpenAI-compatible, local ComfyUI, and RunningHub. Each starter consumes one
  `nextProfileId()` value. Workflow starters contain no credential or verified
  model claim, defaults remain empty, and existing persisted snapshots remain
  unchanged.
- Utility represents disabled ComfyUI and RunningHub profiles with dormant
  registrations. They perform no network or runtime construction, publish no
  ready workflow, and cannot resolve workflow execution, while unrelated
  providers still activate.
- Renderer promotes only the built-in workflow runtime model when enabling
  ComfyUI or RunningHub. RunningHub enablement remains gated by an explicit
  successful metadata refresh; its credential save remains a separate disabled
  profile update.
- Main now requires a credential for connection tests only when
  `endpoint.kind` is `https`; all profiles must still be enabled.
- Utility connection-test registrations are generalized independently from
  execution registration. OpenAI keeps its bounded `/v1/models` probe,
  ComfyUI performs one bounded local `/queue` read, and RunningHub performs one
  deterministic authenticated metadata probe over the packaged source set.
  The RunningHub probe does not publish mappings, activate a candidate, or
  mutate task state.
- Existing fixed-safe connection-test result and error surfaces are unchanged.
  Tests cover the absence of credentials, Authorization data, raw bodies,
  URLs, graphs, and remote workflow identifiers in Renderer-visible failures.

## Files

- `apps/desktop/src/main/ipc-handlers.ts`
- `apps/desktop/src/main/provider-settings-service.ts`
- `apps/desktop/src/renderer/src/features/settings/ProviderSettings.tsx`
- `apps/desktop/src/utility/provider/host.ts`
- `apps/desktop/test/fixtures/renderer-layout-electron-main.cjs`
- `apps/desktop/test/ipc-handlers.test.ts`
- `apps/desktop/test/provider-settings-migration.test.ts`
- `apps/desktop/test/provider-settings-service.test.ts`
- `apps/desktop/test/provider-workflow-host.test.ts`
- `apps/desktop/test/renderer-app.test.tsx`
- `apps/desktop/test/utility-provider-host.test.ts`
- `tests/e2e/provider-settings.electron.spec.ts`

## RED evidence

- `pnpm vitest run apps/desktop/test/provider-settings-service.test.ts apps/desktop/test/utility-provider-host.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/provider-workflow-host.test.ts`
  failed as expected with 7 failures and 86 passes across 93 tests. Failures
  covered missing starters, dormant startup rejection, ComfyUI Main rejection,
  both missing Utility probes, and both coordinator workflow lifecycles.
- `pnpm vitest run apps/desktop/test/renderer-app.test.tsx --testNamePattern='keeps a disabled RunningHub|accepts only exact loopback ComfyUI'`
  failed as expected with 2 failures and 30 skipped tests because enabled drafts
  retained the dormant model's unverified state.

## GREEN and affected verification

- Focused core GREEN passed 93/93 tests in 4 files.
- Focused Renderer lifecycle GREEN passed both selected tests with 30 skipped.
- Complete affected Vitest command passed 200/200 tests in 9 files:
  provider settings and migration, coordinator, IPC, Utility client/runtime,
  Utility provider/workflow hosts, and Renderer app.
- `pnpm playwright test tests/e2e/provider-settings.electron.spec.ts` passed
  1/1 Electron test. The fixture starts with dormant workflow profiles and
  covers success plus sanitized failure for ComfyUI and RunningHub.
- `pnpm typecheck` passed.
- `git diff --check` and `git diff --cached --check` passed.

## Commit

- `91a542e08beda1430574d3110fcf3f492d9b6890` -
  `fix: bootstrap workflow provider lifecycles`

## Concerns

- The full M5B gate, external network access, and GitHub Actions were not run,
  as required by the task brief.
