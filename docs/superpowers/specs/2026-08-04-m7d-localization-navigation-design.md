# M7D Localization, Navigation, and M7 Gate Design

**Date:** 2026-08-04  
**Status:** Approved through the standing recommendation authorization  
**Program stage:** M7 Desktop UI and Data Migration, substage D

## 1. Purpose

M7D completes the user-facing desktop migration delivered across M7A-M7C. It
makes the existing workbench fully usable in Simplified Chinese and English,
persists the ordinary language preference, restores the already implemented
template preview as a real navigation destination, connects a selected
template back to Quick Create, and produces one candidate-bound local M7 gate.

The stage preserves the established product shape:

```text
one BrowserWindow
  -> one scrollable Renderer document
     -> Tasks
     -> Templates
     -> History
     -> Settings
```

M7D does not add routing, a second window, nested workflow dialogs, a theme
system, cloud settings, or Agent behavior.

## 2. Existing Foundations and Gaps

M7D reuses:

- the generic, sanitized `settings.get()` and `settings.update()` Preload API;
- the persistent atomic `userData/settings.json` ordinary settings service;
- the existing React 19 Renderer and its flat workbench bands;
- the complete but currently unmounted `TemplatePreview` band;
- Quick Create's existing strict template identity selection;
- M7A history data, M7B workbench, and M7C serial batch APIs;
- the current Vitest, Testing Library, Playwright Electron, build, package,
  production-scan, and candidate-evidence infrastructure.

The current gaps are:

- stable Renderer copy is embedded directly in TSX and is English-only;
- generated Renderer action and validation messages are English-only;
- no ordinary preference UI reads or writes the settings API;
- the navigation contains `#templates`, but App does not render that target;
- template preview cannot hand its exact selected identity to Quick Create;
- no M7-wide coverage, cross-flow, package, or candidate-bound evidence exists.

## 3. Considered Approaches

### 3.1 Chosen: typed repository-local catalog and React context

Use a small typed message catalog, interpolation helper, locale resolver, and
React context. The English catalog defines the complete key type; the Chinese
catalog must satisfy exactly the same key set. Components call one `useI18n()`
hook, so standalone tests retain an English default without wrapper churn.

This is the smallest dependency-free solution, gives compile-time catalog
parity, supports the current two locales exactly, and remains easy to replace
behind the context if later product requirements justify a larger library.

### 3.2 Rejected: add a general i18n framework

An i18n framework would supply namespace loading, plural rules, and extraction,
but M7D has two bundled locales, no remote catalog, and no runtime code split.
It would add dependency and configuration surface without solving a current
requirement.

### 3.3 Rejected: component-local bilingual objects

Local dictionaries reduce initial centralization but duplicate fallback and
interpolation behavior, make completeness hard to prove, and allow accessible
names and errors to drift away from visible labels.

## 4. Localization Architecture

### 4.1 Types and catalogs

The localization module defines:

```ts
type AppLocale = "en-US" | "zh-CN";
type LocalePreference = "system" | AppLocale;
type MessageKey = keyof typeof enUS;
type MessageValues = Readonly<Record<string, number | string>>;
type Translate = (key: MessageKey, values?: MessageValues) => string;
```

Catalogs are bundled TypeScript data, not files loaded from an arbitrary path.
Interpolation replaces only declared `{name}` tokens with stringified values;
missing keys cannot compile and missing interpolation values preserve the token
so tests can detect the defect. Catalog values are plain text and are never
interpreted as HTML.

`en-US` is the deterministic fallback. `zh-CN` is selected for system language
tags beginning with `zh`; every other system language resolves to `en-US`.

### 4.2 Scope of translated copy

Move all stable user-facing Renderer text into the catalog, including:

- visible headings, field labels, options, buttons, notices, and empty states;
- navigation titles, accessible names, image/video labels, and placeholders;
- Renderer-created validation, task-control, batch-control, and operation
  messages;
- task phases, batch item states, history status and known pipeline labels;
- count, page, duration-unavailable, and other composed UI messages.

Do not translate data supplied by a template, workflow, provider, imported
history item, task fact, or external diagnostic. Identifiers and protocol terms
such as model IDs, `HTTP`, and `WebSocket` remain data. Renderer-generated
actions use catalog keys; Utility action text is mapped only when it matches a
known stable action, otherwise it remains a sanitized diagnostic value.

The provider editor may keep code-owned catalog metadata as stable IDs, but its
display names and descriptions must pass through localized message keys rather
than branching on the active locale.

### 4.3 Locale-aware formatting

Formatting helpers receive `AppLocale` or `Translate` explicitly. Dates retain
their current UTC semantics to avoid changing history meaning; unavailable
values, duration units, statuses, and known pipeline names are localized.
Numbers shown as counts use `Intl.NumberFormat` with the active locale.

## 5. Ordinary Preference Lifecycle

The only new ordinary preference is:

```json
{ "ui_language": "system" }
```

Allowed values are exactly `system`, `en-US`, and `zh-CN`. Unknown, malformed,
or absent values resolve to `system` without rewriting storage.

The `LocaleProvider`:

1. resolves the system locale synchronously for the first render;
2. reads ordinary settings after mount with a generation guard;
3. validates `ui_language` and applies the effective locale;
4. updates `document.documentElement.lang` whenever locale changes;
5. preserves every unrelated ordinary setting when saving;
6. applies a language change optimistically, serializes one update, and rolls
   back to the last persisted preference if persistence fails;
7. ignores load/save completions after unmount.

The Settings band adds one compact segmented language control with System,
English, and Simplified Chinese options. Loading does not block the rest of the
workbench. A load or save failure produces a bounded non-sensitive notice and a
retry path; it never exposes the settings object or filesystem details.

No language selection affects Pipeline input language, model prompts, provider
configuration, task metadata, or generated media. It changes desktop UI copy
only.

## 6. Navigation and Template Entry

App renders `TemplatePreview` between Tasks and History. The existing nav order
and document order become exactly:

```text
Tasks -> Templates -> History -> Settings
```

The preview remains an unframed full-width band. It adds one clear command,
`Use in Quick Create`, enabled only for an exact visible template selection.
Invoking it emits this immutable identity:

```ts
interface TemplateEntryRequest {
  readonly digest: string;
  readonly id: string;
  readonly requestId: number;
  readonly version: string;
}
```

App owns the request counter, updates the location hash to `#tasks`, and passes
the request to `TaskWorkspace`. TaskWorkspace switches to the Script source
when no task or batch is active. Quick Create applies the request only after its
catalog contains the same `id`, `version`, and `digest`; a stale or missing
identity is ignored rather than substituted by display name. A repeated request
for the same template works because `requestId` changes.

An active task or batch disables template entry so navigation cannot mutate an
in-flight creation document. No new IPC method, file authority, or mutable
global event bus is introduced.

## 7. Component Boundaries

New focused modules own distinct responsibilities:

- `localization/catalogs.ts`: exact English and Chinese message catalogs;
- `localization/core.ts`: locale validation, resolution, translation, and
  locale-independent pure functions;
- `localization/LocaleProvider.tsx`: settings persistence and React context;
- `features/settings/LanguagePreference.tsx`: compact preference control;
- `features/templates/template-entry.ts`: immutable template-entry identity
  and exact-match helpers.

Existing components consume `useI18n()` directly. This avoids threading a
translator through every task, history, template, and provider component while
keeping business request builders independent of React and localization.

## 8. Error Handling and Concurrency

- Catalog or key mismatch is a compile/test failure, not a runtime fallback.
- Malformed persisted preference falls back to System.
- Settings read failure leaves the workbench usable and reports one local
  settings notice.
- Settings writes are serialized; stale completions cannot replace a newer
  preference.
- Template list and preview retain their current generation guards.
- A template entry is ignored when its exact identity is absent, the component
  has unmounted, or task/batch execution is active.
- Localization never translates or expands raw Provider, Utility, storage, or
  imported-history error payloads.

## 9. Testing Strategy

Implementation remains test-driven with a focused red/green cycle per task.

Unit and component tests cover:

- exact catalog key parity, interpolation, fallback, and system resolution;
- valid, absent, malformed, failed, raced, and unmounted settings operations;
- immediate language switching, persistence, rollback, and document `lang`;
- English and Chinese accessible names and stable visible copy across every
  workbench band;
- localized status, operation, validation, empty, and failure states;
- exact template handoff, repeated handoff, stale identity rejection, and
  active-workflow blocking;
- exact navigation and document order with no dialog or extra window.

A dedicated Renderer coverage configuration includes production files under
`apps/desktop/src/renderer/src/**` and enforces at least 70% line coverage and
60% branch coverage, matching the M7 program gate.

Production Electron E2E starts from bundled output and proves:

1. System/English/Chinese switching changes visible and accessible copy;
2. the selected preference survives an application restart;
3. Templates navigation reaches a real band;
4. one exact template enters Quick Create and remains selected;
5. Quick Create, Batch, History, and Settings remain usable in one document;
6. no path, credential, raw output, unhandled rejection, extra visible window,
   or horizontal overflow appears.

Responsive checks cover 320, 390, 1280, and 3840 px widths in both locales,
including long Chinese/English control labels, template controls, History, and
Settings.

## 10. Consolidated M7 Gate

M7D adds one candidate-bound `pnpm m7:gate`. It rejects a dirty or malformed
candidate before work and runs one clean committed `HEAD` through exactly:

1. formatting
2. typecheck
3. full Vitest
4. Renderer coverage
5. M7 legacy compatibility
6. production build
7. desktop cross-flow Electron E2E
8. bilingual responsive layout
9. M7 production scan
10. current-platform package verification and smoke

The production scan proves:

- catalog parity and no stable hard-coded Renderer copy outside catalogs;
- language preference values and settings keys remain bounded;
- Templates is rendered exactly once in the declared document order;
- no generic IPC, Renderer filesystem authority, second Renderer window,
  legacy source implementation production runtime, or unapproved `allowBuilds` entry was added;
- M7A history, M7B workbench, and M7C Batch security boundaries remain intact.

The gate writes mode-`0600` evidence to
`test-results/m7/<candidate>/local/gate.json`, records every phase and exact
candidate SHA, prints a literal pass marker only after all ten phases pass, and
performs no push or GitHub Actions dispatch.

Three-platform E2E/package evidence remains intentionally deferred to the one
consolidated remote run after M8, M9, and the final local audit.

## 11. Security and Privacy Invariants

- Renderer receives no new path, directory, credential, arbitrary URL, or raw
  settings capability.
- Language catalogs contain no secret, path, or Provider response content.
- Preference updates preserve sanitized ordinary settings and cannot write a
  sensitive key.
- Template handoff carries only an already exposed bundle identity.
- Existing context isolation, sandbox, navigation restrictions, sender
  validation, bounded IPC schemas, and media grants are unchanged.
- `pnpm-workspace.yaml` `allowBuilds` remains exactly `electron`,
  `electron-winstaller`, and `esbuild`.

## 12. Exit Criteria

M7D and M7 are locally complete only when:

- all stable Renderer copy and accessible names are available in exact English
  and Simplified Chinese catalogs;
- System, English, and Chinese preferences validate, persist, restore, roll
  back safely, and update the document language;
- navigation targets exactly one Tasks, Templates, History, and Settings band
  in the intended order;
- an exact visible template can enter Quick Create without bypassing the
  template catalog or changing an active workflow;
- Renderer line coverage is at least 70% and branch coverage at least 60%;
- bilingual component, production E2E, responsive, legacy, security, build,
  and package checks pass on one clean committed candidate;
- `pnpm m7:gate` records `LOCAL_PASS` mode-`0600` evidence for that candidate;
- no remote CI has been dispatched.

M8 Release Hardening, M9 Agent-assisted Creation, the final local audit, and
the single deferred three-platform GitHub Actions run remain pending afterward.
