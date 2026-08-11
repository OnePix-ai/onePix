# M7D Localization, Navigation, and M7 Gate Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Complete the English/Simplified Chinese desktop UI, persist its language preference, connect the Templates band to Quick Create, and produce one candidate-bound local M7 gate.

**Architecture:** A dependency-free typed message catalog and `LocaleProvider` localize the existing single-document React Renderer. The existing sanitized settings API persists only a bounded `ui_language` preference, while an immutable exact template identity passes from `TemplatePreview` through App to Quick Create without new IPC. One final local gate combines M7 coverage, legacy compatibility, production Electron E2E, responsive checks, security scanning, build, and package smoke.

**Tech Stack:** React 19.2.7, TypeScript 7.0.2, Zod, Vitest 4.1.10, Testing Library, Playwright Electron 1.61.1, Electron 43.1.0, Node >=24 <26, pnpm >=11 <12.

## Global Constraints

- Follow `docs/superpowers/specs/2026-08-04-m7d-localization-navigation-design.md` exactly.
- Add no runtime dependency and no third-party localization framework.
- Keep one BrowserWindow and one scrollable document; add no router, application modal, drawer, or nested workflow window.
- Keep the preference values exactly `system`, `en-US`, and `zh-CN`, stored under `ui_language`.
- Preserve every unrelated sanitized ordinary setting on language writes.
- Translate stable Renderer-owned copy and accessible names; never translate or expose raw Provider, Utility, imported-history, storage, path, credential, or response data.
- Template entry carries only exact string `id`, string `version`, and string `digest`, and cannot modify an active task or batch.
- Keep `pnpm-workspace.yaml` `allowBuilds` exactly `electron`, `electron-winstaller`, and `esbuild`.
- Use focused local tests after each task. Run no GitHub Actions and no full M7 gate before the final clean candidate.
- Use TDD: observe each intended failure before changing production code.

## File Structure

**Create:**

- `apps/desktop/src/renderer/src/localization/catalogs.ts` - exact English and Simplified Chinese catalogs.
- `apps/desktop/src/renderer/src/localization/core.ts` - locale parsing, system resolution, interpolation, and typed translator.
- `apps/desktop/src/renderer/src/localization/LocaleProvider.tsx` - context, settings lifecycle, and document language.
- `apps/desktop/src/renderer/src/features/settings/LanguagePreference.tsx` - compact ordinary preference control.
- `apps/desktop/src/renderer/src/features/templates/template-entry.ts` - immutable exact template entry contract and matcher.
- `apps/desktop/test/localization.test.ts` - pure catalog and locale tests.
- `apps/desktop/test/locale-provider.test.tsx` - preference concurrency and persistence tests.
- `apps/desktop/test/template-entry.test.tsx` - template handoff tests.
- `apps/desktop/test/renderer-localization.test.tsx` - bilingual whole-workbench tests.
- `apps/desktop/test/provider-settings-localization.test.tsx` - provider editor localization tests.
- `tests/e2e/localization-template.electron.spec.ts` - bundled bilingual restart and template-entry flow.
- `vitest.m7-renderer-coverage.config.ts` - M7 Renderer 70/60 coverage gate.
- `scripts/m7/check.mjs` - ten-phase candidate-bound M7 runner.
- `scripts/run-m7-gate.mjs` - CLI wrapper and literal result marker.
- `scripts/run-m7-production-scan.mjs` - consolidated M7 production source/package policy scan.
- `tests/contract/m7-gate-runner.test.ts` - runner and scan injection tests.
- `docs/migration/m7-completion-audit.md` - exact local evidence and deferred remote status.

**Modify:**

- `apps/desktop/src/renderer/src/App.tsx`
- `apps/desktop/src/renderer/src/app.css`
- all production TSX files under `apps/desktop/src/renderer/src/features/tasks/`
- all production TSX files under `apps/desktop/src/renderer/src/features/history/`
- `apps/desktop/src/renderer/src/features/history/history-format.ts`
- `apps/desktop/src/renderer/src/features/templates/TemplatePreview.tsx`
- `apps/desktop/src/renderer/src/features/system/SystemStatus.tsx`
- `apps/desktop/src/renderer/src/features/settings/SettingsPanel.tsx`
- `apps/desktop/src/renderer/src/features/settings/ProviderSettings.tsx`
- relevant Renderer, preload, E2E, layout, and package fixture tests whose exact English API assertions must remain intentional.
- `apps/desktop/test/fixtures/renderer-layout-main.tsx`
- `apps/desktop/test/renderer-layout.electron.spec.ts`
- `package.json`

---

### Task 1: Typed Localization Core and Complete Catalogs

**Files:**
- Create: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Create: `apps/desktop/src/renderer/src/localization/core.ts`
- Create: `apps/desktop/test/localization.test.ts`
- Modify: `tsconfig.json` only if the new directory is not already included

**Interfaces:**
- Produces: `AppLocale`, `LocalePreference`, `MessageKey`, `MessageValues`, `Translate`.
- Produces: `isLocalePreference(value)`, `resolveSystemLocale(languages)`, `effectiveLocale(preference, languages)`, `createTranslate(locale)`, and `messageCatalogs`.
- Consumes: no React, Electron, settings API, filesystem, or component type.

- [ ] **Step 1: Write failing catalog and locale tests**

Assert exact catalog key parity, frozen catalogs, bounded preference parsing,
Chinese-prefix system detection, English fallback, interpolation, preserved
missing interpolation tokens, and no HTML interpretation.

```ts
expect(Object.keys(messageCatalogs["zh-CN"]).sort()).toEqual(
  Object.keys(messageCatalogs["en-US"]).sort(),
);
expect(resolveSystemLocale(["zh-Hans-CN", "en-US"])).toBe("zh-CN");
expect(resolveSystemLocale(["fr-FR"])).toBe("en-US");
expect(isLocalePreference("system")).toBe(true);
expect(isLocalePreference("zh-TW")).toBe(false);
expect(createTranslate("zh-CN")("history.page", { page: 3, pages: 8 }))
  .toBe("第 3 / 8 页");
```

- [ ] **Step 2: Run the focused test and observe the missing modules**

Run:

```bash
pnpm vitest run apps/desktop/test/localization.test.ts
```

Expected: FAIL because the localization modules do not exist.

- [ ] **Step 3: Implement strict locale primitives and the full key set**

Use the English object as the key source and make Chinese satisfy it exactly:

```ts
export const enUS = Object.freeze({
  "app.label": "onePix workbench",
  "history.page": "Page {page} of {pages}",
  "settings.language.zh-CN": "Simplified Chinese",
  // Every stable App, System, Tasks, Templates, History, Settings, and
  // ProviderSettings string inventoried from production TSX belongs here.
} as const);

export type MessageKey = keyof typeof enUS;
export const zhCN = Object.freeze({
  "app.label": "onePix 工作台",
  "history.page": "第 {page} / {pages} 页",
  "settings.language.zh-CN": "简体中文",
} satisfies Readonly<Record<MessageKey, string>>);
```

The implementation must include every stable copy category named in design
section 4.2; the comment above is explanatory, not permission to leave catalog
entries out. Freeze the exported catalog map and implement text-only token
replacement without `innerHTML`.

- [ ] **Step 4: Run focused tests and typecheck**

```bash
pnpm vitest run apps/desktop/test/localization.test.ts
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit the localization core**

```bash
git add apps/desktop/src/renderer/src/localization apps/desktop/test/localization.test.ts tsconfig.json
git commit -m "feat: add typed bilingual catalogs"
```

### Task 2: Persistent Locale Provider and Ordinary Preference UI

**Files:**
- Create: `apps/desktop/src/renderer/src/localization/LocaleProvider.tsx`
- Create: `apps/desktop/src/renderer/src/features/settings/LanguagePreference.tsx`
- Create: `apps/desktop/test/locale-provider.test.tsx`
- Modify: `apps/desktop/src/renderer/src/App.tsx`
- Modify: `apps/desktop/src/renderer/src/features/settings/SettingsPanel.tsx`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Modify: `apps/desktop/test/renderer-app.test.tsx`

**Interfaces:**
- Consumes: Task 1 locale types and translator.
- Consumes: `window.onePix.settings.get()` and `.update(settings)` only.
- Produces: `LocaleProvider`, `useI18n()`, `LocaleContextValue`, and `LanguagePreference`.

```ts
interface LocaleContextValue {
  readonly locale: AppLocale;
  readonly preference: LocalePreference;
  readonly settingsState: "loading" | "ready" | "error";
  readonly saving: boolean;
  readonly t: Translate;
  retrySettings(): void;
  setPreference(preference: LocalePreference): Promise<void>;
}
```

- [ ] **Step 1: Write failing provider lifecycle tests**

Cover initial system locale, persisted restore, malformed fallback, unrelated
key preservation, optimistic update, serialized writes, rollback, retry,
unmount safety, `document.documentElement.lang`, and a context-free English
default for standalone component tests.

```tsx
settings.get.mockResolvedValue({ keep_me: 7, ui_language: "zh-CN" });
render(<LocaleProvider settings={settings}><Probe /></LocaleProvider>);
expect(await screen.findByText("zh-CN")).toBeVisible();
await userEvent.click(screen.getByRole("button", { name: "English" }));
expect(settings.update).toHaveBeenCalledWith({
  keep_me: 7,
  ui_language: "en-US",
});
```

- [ ] **Step 2: Observe the provider/control failures**

```bash
pnpm vitest run apps/desktop/test/locale-provider.test.tsx apps/desktop/test/renderer-app.test.tsx
```

Expected: FAIL because the provider, hook, and language control are absent.

- [ ] **Step 3: Implement guarded preference persistence**

Wrap the workbench with `LocaleProvider`, maintain a full sanitized settings
snapshot, serialize saves, use generation checks, optimistically change locale,
and roll back after a failed update. Set `document.documentElement.lang` in an
effect and restore no stale state after unmount.

- [ ] **Step 4: Add the compact segmented language control**

Render exactly three radio-like buttons (`system`, `en-US`, `zh-CN`) in the
Settings band. Localize their visible labels and accessible group name. Show a
bounded error and retry icon only for settings read/write failure; expose no raw
settings value or exception text.

- [ ] **Step 5: Run focused tests, typecheck, and layout unit tests**

```bash
pnpm vitest run apps/desktop/test/localization.test.ts apps/desktop/test/locale-provider.test.tsx apps/desktop/test/renderer-app.test.tsx apps/desktop/test/renderer-layout-runtime.test.ts
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 6: Commit the preference lifecycle**

```bash
git add apps/desktop/src/renderer/src/localization/LocaleProvider.tsx apps/desktop/src/renderer/src/features/settings/LanguagePreference.tsx apps/desktop/src/renderer/src/App.tsx apps/desktop/src/renderer/src/features/settings/SettingsPanel.tsx apps/desktop/src/renderer/src/app.css apps/desktop/test/locale-provider.test.tsx apps/desktop/test/renderer-app.test.tsx
git commit -m "feat: persist desktop language preference"
```

### Task 3: Real Templates Destination and Exact Quick Create Entry

**Files:**
- Create: `apps/desktop/src/renderer/src/features/templates/template-entry.ts`
- Create: `apps/desktop/test/template-entry.test.tsx`
- Modify: `apps/desktop/src/renderer/src/App.tsx`
- Modify: `apps/desktop/src/renderer/src/features/templates/TemplatePreview.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/TaskWorkspace.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/QuickCreateForm.tsx`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Modify: `apps/desktop/test/renderer-app.test.tsx`

**Interfaces:**
- Produces: `TemplateEntryRequest`, `templateEntryRequest(summary, requestId)`, and `matchesTemplateEntry(summary, request)`.
- `TemplatePreview` adds `active` and `onUseTemplate(summary)` props.
- `TaskWorkspace` adds optional `templateEntry` prop.
- `QuickCreateForm` adds optional `templateEntry` prop and applies only exact catalog matches.

- [ ] **Step 1: Write failing navigation and handoff tests**

Assert exact document order, one `#templates`, one button for the selected
template, location hash change, Script source selection, exact bundle identity,
repeat selection using a larger request ID, missing digest rejection, and no
handoff while a task or batch is active.

```tsx
expect([...document.querySelectorAll("main > section[id]")].map(({ id }) => id))
  .toEqual(["tasks", "templates", "history", "settings"]);
await userEvent.click(screen.getByRole("button", { name: "Use in Quick Create" }));
expect(screen.getByRole("combobox", { name: "Template" })).toHaveValue(
  JSON.stringify([template.id, template.version, template.digest]),
);
expect(window.location.hash).toBe("#tasks");
```

- [ ] **Step 2: Observe the missing band and handoff failure**

```bash
pnpm vitest run apps/desktop/test/template-entry.test.tsx apps/desktop/test/renderer-app.test.tsx
```

Expected: FAIL because App does not mount TemplatePreview or pass an entry.

- [ ] **Step 3: Implement immutable exact template entry**

Build each request with `Object.freeze`, reject non-integer request IDs, and
match all three bundle identity fields. App increments the request counter,
changes the hash, and passes the request down. Quick Create waits for its
catalog and never falls back to display name or first template.

- [ ] **Step 4: Complete the flat Template band command**

Mount `TemplatePreview` between Tasks and History. Add one icon-and-text action
beside its selector or preview controls, disable it during active execution,
and keep all preview error/loading generation guards unchanged.

- [ ] **Step 5: Run focused tests and production build**

```bash
pnpm vitest run apps/desktop/test/template-entry.test.tsx apps/desktop/test/renderer-app.test.tsx apps/desktop/test/renderer-layout-runtime.test.ts
pnpm typecheck
pnpm build
```

Expected: PASS.

- [ ] **Step 6: Commit template navigation**

```bash
git add apps/desktop/src/renderer/src/App.tsx apps/desktop/src/renderer/src/features/templates apps/desktop/src/renderer/src/features/tasks/TaskWorkspace.tsx apps/desktop/src/renderer/src/features/tasks/QuickCreateForm.tsx apps/desktop/src/renderer/src/app.css apps/desktop/test/template-entry.test.tsx apps/desktop/test/renderer-app.test.tsx
git commit -m "feat: connect templates to quick create"
```

### Task 4: Localize the Complete Task and Batch Workbench

**Files:**
- Create: `apps/desktop/test/renderer-localization.test.tsx`
- Modify: every TSX file under `apps/desktop/src/renderer/src/features/tasks/`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Modify: `apps/desktop/test/renderer-app.test.tsx`

**Interfaces:**
- Consumes: `useI18n()` from Task 2.
- Task state remains protocol/domain data; Renderer-created actions become catalog keys or translated strings at the ownership boundary.
- Request builder files remain React/localization-free.

- [ ] **Step 1: Write failing bilingual task tests**

Exercise Script, Assets, Avatar, Motion, Transfer, and Batch in both locales.
Assert headings, source buttons, fields, options, upload commands, validation,
active/empty/error states, cancel/resume controls, batch counts and item states,
video labels, and accessible names. Preserve all existing request payload and
generation-race assertions.

```tsx
renderWorkbench({ preference: "zh-CN" });
expect(await screen.findByRole("heading", { name: "快速创作" })).toBeVisible();
expect(screen.getByRole("button", { name: "批量" })).toBeVisible();
expect(screen.queryByText("No active task")).toBeNull();
```

- [ ] **Step 2: Observe English literals in the Chinese render**

```bash
pnpm vitest run apps/desktop/test/renderer-localization.test.tsx apps/desktop/test/renderer-app.test.tsx
```

Expected: FAIL on untranslated task copy.

- [ ] **Step 3: Replace stable task copy with catalog calls**

Use `t()` for JSX text, accessible attributes, Renderer validation, task control,
batch control, states, and composed counts. Add typed helpers for task phases
and batch item states. Do not translate selected filenames, template/workflow
display names, Utility diagnostics, or provider model IDs.

- [ ] **Step 4: Run all task-focused tests and typecheck**

```bash
pnpm vitest run apps/desktop/test/renderer-localization.test.tsx apps/desktop/test/renderer-app.test.tsx tests/contract/m7c-batch-contracts.contract.test.ts apps/desktop/test/preload-api.test.ts
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit task localization**

```bash
git add apps/desktop/src/renderer/src/features/tasks apps/desktop/src/renderer/src/localization/catalogs.ts apps/desktop/test/renderer-localization.test.tsx apps/desktop/test/renderer-app.test.tsx
git commit -m "feat: localize task creation workbench"
```

### Task 5: Localize App, System, Templates, and History

**Files:**
- Modify: `apps/desktop/src/renderer/src/App.tsx`
- Modify: `apps/desktop/src/renderer/src/features/system/SystemStatus.tsx`
- Modify: `apps/desktop/src/renderer/src/features/templates/TemplatePreview.tsx`
- Modify: every TSX file under `apps/desktop/src/renderer/src/features/history/`
- Modify: `apps/desktop/src/renderer/src/features/history/history-format.ts`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Modify: `apps/desktop/test/history-workbench.test.tsx`
- Modify: `apps/desktop/test/renderer-localization.test.tsx`
- Modify: `apps/desktop/test/renderer-app.test.tsx`

**Interfaces:**
- History formatting helpers accept `AppLocale` and/or `Translate` explicitly.
- Dynamic history titles, fact names/values, warnings, diagnostics, and imported display names remain data.

- [ ] **Step 1: Add failing English/Chinese history and shell assertions**

Cover nav names, system health, retry, template loading/error/empty/preview,
history stats, filters, sorting, pages, detail metadata, warnings, diagnostics,
frames, media, import/save/export/delete results, and known statuses/pipelines.
Assert UTC timestamp semantics remain unchanged.

- [ ] **Step 2: Observe untranslated workbench bands**

```bash
pnpm vitest run apps/desktop/test/renderer-localization.test.tsx apps/desktop/test/history-workbench.test.tsx apps/desktop/test/renderer-app.test.tsx
```

Expected: FAIL on App, System, Templates, and History English literals.

- [ ] **Step 3: Localize stable copy and format helpers**

Move all stable strings and accessible names to catalog keys. Keep history
controller error classification and operation serialization unchanged. Format
counts with the active locale, translate unavailable/duration/status/pipeline
labels, and preserve ISO UTC timestamp output.

- [ ] **Step 4: Run focused tests and build**

```bash
pnpm vitest run apps/desktop/test/renderer-localization.test.tsx apps/desktop/test/history-workbench.test.tsx apps/desktop/test/renderer-app.test.tsx apps/desktop/test/history-services.test.ts
pnpm typecheck
pnpm build
```

Expected: PASS.

- [ ] **Step 5: Commit shell/template/history localization**

```bash
git add apps/desktop/src/renderer/src/App.tsx apps/desktop/src/renderer/src/features/system apps/desktop/src/renderer/src/features/templates/TemplatePreview.tsx apps/desktop/src/renderer/src/features/history apps/desktop/src/renderer/src/localization/catalogs.ts apps/desktop/test/history-workbench.test.tsx apps/desktop/test/renderer-localization.test.tsx apps/desktop/test/renderer-app.test.tsx
git commit -m "feat: localize desktop library surfaces"
```

### Task 6: Localize Provider Settings Without Weakening Validation

**Files:**
- Create: `apps/desktop/test/provider-settings-localization.test.tsx`
- Modify: `apps/desktop/src/renderer/src/features/settings/SettingsPanel.tsx`
- Modify: `apps/desktop/src/renderer/src/features/settings/ProviderSettings.tsx`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Modify: `apps/desktop/test/provider-settings.test.tsx`
- Modify: `apps/desktop/test/renderer-localization.test.tsx`

**Interfaces:**
- `validationError` becomes `validationErrorKey(...): MessageKey | undefined`.
- Operation state stores stable message keys plus interpolation values, never localized text that can become stale after language switching.
- Known `provider_id` values map to localized display keys; unknown profiles retain their sanitized `display_name`.

- [ ] **Step 1: Write failing provider localization tests**

For ComfyUI, RunningHub, Edge Speech, OpenAI-compatible, Kling, and one direct
provider, assert bilingual field labels, descriptions, validation, operation
pending/success/error status, refresh/test/validate/save commands, availability,
and accessible names. Switch locale during a pending operation and assert the
status rerenders in the new locale. Preserve credential and exact-origin tests.

- [ ] **Step 2: Observe untranslated provider copy**

```bash
pnpm vitest run apps/desktop/test/provider-settings-localization.test.tsx apps/desktop/test/provider-settings.test.tsx
```

Expected: FAIL on ProviderSettings English literals and localized status state.

- [ ] **Step 3: Convert validation and operation state to message identities**

Store `{ key, values }`, translate only during render, and map known providers
by exact `provider_id`. Keep URL, timeout, concurrency, credential, result-origin,
workflow refresh, operation token, and unmount behavior byte-for-byte equivalent
at the API boundary.

- [ ] **Step 4: Run provider and renderer suites**

```bash
pnpm vitest run apps/desktop/test/provider-settings-localization.test.tsx apps/desktop/test/provider-settings.test.tsx apps/desktop/test/provider-settings-catalog.test.ts apps/desktop/test/provider-settings-migration.test.ts apps/desktop/test/provider-settings-service.test.ts apps/desktop/test/renderer-localization.test.tsx apps/desktop/test/renderer-app.test.tsx
pnpm typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit Provider Settings localization**

```bash
git add apps/desktop/src/renderer/src/features/settings apps/desktop/src/renderer/src/localization/catalogs.ts apps/desktop/test/provider-settings-localization.test.tsx apps/desktop/test/provider-settings.test.tsx apps/desktop/test/renderer-localization.test.tsx
git commit -m "feat: localize provider settings"
```

### Task 7: Renderer Coverage, Production E2E, and Bilingual Responsive Proof

**Files:**
- Create: `tests/e2e/localization-template.electron.spec.ts`
- Create: `vitest.m7-renderer-coverage.config.ts`
- Modify: `apps/desktop/test/fixtures/renderer-layout-main.tsx`
- Modify: `apps/desktop/test/renderer-layout.electron.spec.ts`
- Modify: package/runtime E2E fixture allowlists only where the now-mounted Templates band or locale setting requires an exact update
- Modify: `package.json`

**Interfaces:**
- Produces scripts `test:m7:coverage` and a production E2E command usable by the final M7 gate.
- Consumes only production build output for Electron E2E; fixture-only environment behavior remains triple-guarded.

- [ ] **Step 1: Add failing coverage threshold and production cross-flow E2E**

Configure V8 coverage for Renderer production TS/TSX with exact thresholds:

```ts
thresholds: {
  branches: 60,
  lines: 70,
}
```

The Electron spec must switch English/Chinese/System, restart and verify the
persisted preference, navigate to Templates, preview one exact template, enter
Quick Create, verify the selected identity, inspect Batch/History/Settings in
the same visible window, and collect console/page errors.

- [ ] **Step 2: Extend layout fixture and assertions before implementation fixes**

At 320, 390, 1280, and 3840 px, render both locales with long states in Tasks,
Templates, History, and Settings. Assert no document horizontal overflow,
contained text/buttons, bounded internal lists, no section overlap, and exact
document order.

- [ ] **Step 3: Run the new checks and observe failures**

```bash
pnpm test:m7:coverage
pnpm build
pnpm playwright test tests/e2e/localization-template.electron.spec.ts --workers=1
pnpm test:renderer-layout
```

Expected: at least one new coverage, E2E, or layout assertion fails before the
remaining test/fixture/CSS work is complete.

- [ ] **Step 4: Add focused tests and responsive CSS until all checks pass**

Raise coverage through behavior assertions, not exclusions. Adjust stable grid,
flex, min-width, overflow, and wrapping constraints without viewport-scaled
font sizes or negative letter spacing. Do not hide translated text to pass.

- [ ] **Step 5: Run the complete Task 7 verification**

```bash
pnpm test:m7:coverage
pnpm build
pnpm playwright test tests/e2e/localization-template.electron.spec.ts tests/e2e/batch-create.electron.spec.ts tests/e2e/history-workbench.electron.spec.ts --workers=1
pnpm test:renderer-layout
pnpm typecheck
```

Expected: PASS with Renderer lines >=70%, branches >=60%, one visible window,
and no overflow/path/secret/raw-output/unhandled-rejection finding.

- [ ] **Step 6: Commit acceptance coverage**

```bash
git add tests/e2e/localization-template.electron.spec.ts vitest.m7-renderer-coverage.config.ts apps/desktop/test/fixtures/renderer-layout-main.tsx apps/desktop/test/renderer-layout.electron.spec.ts apps/desktop/src/renderer/src/app.css package.json
git commit -m "test: prove bilingual desktop workflows"
```

### Task 8: Consolidated M7 Scan, Candidate Gate, and Completion Audit

**Files:**
- Create: `scripts/m7/check.mjs`
- Create: `scripts/run-m7-gate.mjs`
- Create: `scripts/run-m7-production-scan.mjs`
- Create: `tests/contract/m7-gate-runner.test.ts`
- Create: `docs/migration/m7-completion-audit.md`
- Modify: `package.json`

**Interfaces:**
- Produces: `M7_GATE_PHASES`, `runM7Gate(options)`, `pnpm m7:scan`, and `pnpm m7:gate`.
- Evidence path: `test-results/m7/<40-char-sha>/local/gate.json`.
- Success marker: `M7_GATE_LOCAL_PASS phases=10` only after all phases pass.

- [ ] **Step 1: Write failing runner and scan injection tests**

Assert exact ten-phase order, dirty/malformed candidate rejection, `shell:false`,
stop-on-first-failure, atomic mode-0600 evidence, exact SHA binding, no pass
marker on failure, and successful literal marker. Inject and detect:

1. a missing Chinese catalog key;
2. hard-coded alphabetic JSX text or `aria-label` outside catalog use;
3. a fourth locale preference value;
4. missing or duplicate Templates band/order;
5. a generic Renderer IPC or path API;
6. a second production BrowserWindow;
7. a legacy source implementation production runtime reference;
8. a bad `allowBuilds` entry;
9. weakened M7 history/batch Preload method counts.

- [ ] **Step 2: Run contract tests and observe missing runner failures**

```bash
pnpm vitest run tests/contract/m7-gate-runner.test.ts
```

Expected: FAIL because the M7 runner and scan do not exist.

- [ ] **Step 3: Implement the exact ten-phase runner**

Use argv arrays and `spawn(..., { shell: false })`. Define phases exactly as:

```js
[
  "formatting",
  "typecheck",
  "full-vitest",
  "renderer-coverage",
  "legacy-compatibility",
  "build",
  "electron-e2e",
  "responsive-layout",
  "production-scan",
  "package-smoke",
]
```

Use `pnpm m7a:legacy` for compatibility, the three production Electron specs
with `--workers=1`, and `pnpm package:current` for current-platform package
verification/smoke. Write evidence through a same-directory temporary file,
rename atomically, and create it with mode `0o600`.

- [ ] **Step 4: Implement the consolidated source/package scan**

Use the TypeScript compiler/Babel parser for TSX syntax instead of regex-only
source rewriting. Allow stable text only in catalog files, tests, dynamic data,
protocol identifiers, and non-user-facing CSS/class/property names. Reuse M7A,
M7B, and M7C scan invariants rather than invoking their candidate-bound gates.

- [ ] **Step 5: Run contract tests and the scan**

```bash
pnpm vitest run tests/contract/m7-gate-runner.test.ts
pnpm m7:scan
pnpm typecheck
```

Expected: PASS, including every injected violation.

- [ ] **Step 6: Write and self-check the completion audit**

Record implemented scope, focused test evidence, exact gate phases, security
invariants, evidence path contract, and explicitly state that M8, M9, final
local audit, and the one consolidated remote three-platform run remain pending.

- [ ] **Step 7: Commit the gate implementation**

```bash
git add scripts/m7 scripts/run-m7-gate.mjs scripts/run-m7-production-scan.mjs tests/contract/m7-gate-runner.test.ts docs/migration/m7-completion-audit.md package.json
git commit -m "test: add consolidated m7 local gate"
```

- [ ] **Step 8: Create and verify the clean candidate**

```bash
git status --short
git rev-parse --verify HEAD
```

Expected: clean worktree and one exact 40-character candidate SHA.

- [ ] **Step 9: Run the candidate-bound M7 gate exactly once**

```bash
pnpm m7:gate
```

Expected: `M7_GATE_LOCAL_PASS phases=10`.

- [ ] **Step 10: Verify evidence and process cleanup**

Confirm the evidence candidate equals `git rev-parse HEAD`, status is
`LOCAL_PASS`, all ten phases are `PASS`, file mode is `0600`, worktree remains
clean, and no Electron, Playwright, Vite, or gate process remains. Do not push
or dispatch GitHub Actions.

## Completion Handoff

After Task 8 passes, mark M7 complete in the migration program state and begin
the M8 Release Hardening design. Do not claim the overall migration complete:
M8, M9, the final local audit, and the single deferred three-platform GitHub
Actions run still remain.
