# Task Reuse and Render Style V2 Design

## Summary

onePix will remove the standalone task-template subsystem and replace its only valuable workflow with an explicit **基于此任务新建** action on reusable history tasks. The action projects a completed task's safe, non-resource creation parameters into the existing new-task workspace, selects the source project, and leaves task-scoped media inputs empty for the user to select again.

Render-style management will become a single mixed catalog of immutable system styles and editable custom styles. Custom styles will use a richer, strictly typed visual specification plus Agent-facing semantic intent. The existing deterministic compiler remains the only way to materialize a custom style as an immutable render bundle. The manual UI and future unified Agent dispatcher continue to use the same revision-aware application service.

## Goals

- Remove task-template navigation, UI, contracts, IPC, service, persistence, storage bootstrap, domain records, and tests without a data migration.
- Preserve task-form defaults by moving them into a task-creation draft module that has no template identity or storage behavior.
- Add one task-row action, **基于此任务新建**, for supported current pipeline histories.
- Reuse the source project and safe creation parameters without copying outputs, execution state, task directories, or task-scoped media.
- Upgrade custom render styles from five tokens to a bounded visual specification that affects color, typography, spacing, alignment, and media treatment.
- Add structured semantic intent so Agents can search, recommend, create, and update styles from trusted catalog snapshots.
- Keep built-in styles immutable and keep every compiled custom-style revision reproducible by exact bundle identity.
- Replace separate system, custom, and preview sections with one searchable mixed catalog and one integrated selected-style detail/preview surface.
- Keep Agent capability available without a dedicated style-Agent button.

## Non-goals

- Copying a task, creating persisted drafts, cloning completed media, or automatically rerunning a task.
- Reusing task-owned image, video, audio, BGM, or reference-audio resources across task identities.
- Supporting legacy-history reuse or reconstructing parameters that were not persisted in a valid current pipeline input.
- Letting either the renderer or an Agent write CSS, HTML, JavaScript, URLs, filesystem paths, fonts, or arbitrary token names.
- Making built-in render styles editable.
- Replacing the template-bundle protocol or deterministic pipeline kernel.

## Terminology

- **Task creation draft**: in-memory values used to initialize one of the existing task-creation forms. It has no ID and is never persisted as a reusable object.
- **System style**: a packaged immutable template bundle. It is visible, selectable, previewable, and copyable, but never editable or removable.
- **Custom style**: an active user-managed style head with semantic intent, a bounded visual specification, and a compiled immutable bundle revision.
- **Render bundle**: the exact `{id, version, digest}` artifact consumed by the pipeline. This remains an internal deterministic rendering concept.

## Task Template Removal

The task-template feature is removed end-to-end. `TaskTemplateRecordV1`, template IDs, CRUD input schemas, repository, service, IPC channels, preload API, workbench, editor, navigation destination, localization, CSS, fixtures, and focused tests are deleted. The user-data bootstrap no longer prepares the task-template directory. Existing on-disk task-template data is ignored and left untouched; onePix does not migrate, import, or delete it.

The seven default form states currently hosted beside the template record move to a task-creation module. The replacement exports a discriminated `TaskCreationDraftV1` union and `defaultTaskCreationDraft(kind)`. Agent, script, assets, avatar, motion, transfer, and batch forms continue to receive their existing defaults without depending on template persistence.

## Reuse Projection

### Contract

The renderer requests a reusable creation projection with only a source task ID. A new strict response union contains:

- `source_task_id`
- `project_id` when the source task still belongs to an available project
- `source_display_title`, localized into the new task title by the renderer
- a supported task-creation `kind`
- a strictly validated creation `draft`
- bounded warnings describing fields that were intentionally omitted or are no longer available

No raw metadata object, local path, secret, provider credential, output, event, or artifact reaches the renderer.

### Supported Pipelines

Current valid inputs are projected as follows:

- `standard` -> `script`: text, title, fixed/generate mode, split mode or scene count, narration ranges, speech speed, voice ID when present, FPS, concurrency, BGM mode/volume without BGM resource, exact template/style bundle and template parameters, and capability selections that still exist in the current catalog.
- `asset-based` -> `assets`: intent, title, target duration, FPS, concurrency, animation mode and parameters, speech settings without reference audio, exact template/style bundle and template parameters, and valid current capability selections. The asset list and BGM resource are omitted.
- `digital-human` -> `avatar`: mode, product name, script, user direction, speech speed, voice ID when present, presenter/video parameters, and valid current capability selections. Character, product, and reference-audio resources are omitted.
- `image-to-video` -> `motion`: prompt, provider parameters, and a valid current capability selection. Images are omitted.
- `action-transfer` -> `transfer`: prompt, provider parameters, and a valid current capability selection. Character image and reference video are omitted.

The projection fails closed for `legacy-history`, unknown pipelines, missing metadata, invalid stored input, unavailable projects, or inputs that cannot be represented by the current form. The task-row action is not shown for a legacy pipeline and reports a localized error if a current task becomes unavailable between list and click.

### Navigation and Form Initialization

Each supported task row shows one compact plus action immediately before the existing overflow menu. Its accessible name and tooltip are **基于此任务新建**.

Clicking it loads the projection, navigates to the existing new-task destination, selects the source project, sets a new display title derived from the source title, selects the projected task kind, and remounts the matching form with the projected draft. The title uses the localized pattern `{source} · 新任务` so the new workspace is visibly distinct while remaining editable.

Task-owned media fields are empty. When any were omitted, the new-task page shows one non-blocking notice asking the user to select the required media again. Starting the task follows the existing prepare/start flow and creates a fresh task identity.

The projection copies provider/capability selections only when their exact profile, model, workflow, and required capability still appear in the current renderer catalog. A stale selection is omitted with a warning so the form cannot submit an invalid or secret-bearing reference.

## Render Style V2 Domain Model

### Active Record

`RenderStyleRecordV2` keeps the existing opaque style ID, immutable base bundle, compiled bundle, revision, timestamps, name, and description. It replaces the flat five-token object with:

```ts
interface RenderStyleSpecV2 {
  readonly colors: {
    readonly accent: HexColor;
    readonly ink: HexColor;
    readonly muted: HexColor;
    readonly surface: HexColor;
  };
  readonly typography: {
    readonly body_line_height: number;   // 1.1..2.0
    readonly body_size_px: number;       // 18..48
    readonly letter_spacing_em: number;  // -0.04..0.12
    readonly title_line_height: number;  // 0.9..1.5
    readonly title_size_px: number;      // 24..160
    readonly title_weight: number;       // 300..900, increments of 50
  };
  readonly composition: {
    readonly density: "compact" | "balanced" | "spacious";
    readonly text_align: "left" | "center" | "right";
  };
  readonly media: {
    readonly corner_radius_px: number;   // 0..64
    readonly fit: "cover" | "contain";
    readonly position: "center" | "top" | "bottom";
  };
}
```

`RenderStyleIntentV2` is metadata for search and Agent reasoning:

```ts
interface RenderStyleIntentV2 {
  readonly content_focus: "visual" | "balanced" | "text";
  readonly moods: readonly (
    | "calm" | "energetic" | "editorial" | "natural" | "playful"
    | "premium" | "technical" | "warm" | "bold" | "minimal"
  )[]; // unique, at most four
  readonly use_cases: readonly SafeTag[]; // unique, at most eight
}
```

Names, descriptions, tags, numbers, enums, colors, array sizes, and unknown keys remain strictly validated. A custom style cannot change its base bundle after creation.

### Existing Custom Styles

Existing V1 records are migrated on repository read to V2 defaults that preserve the five original visual values. The migrated record receives balanced density, left alignment, current base typography defaults, cover/center media behavior, zero radius, balanced content focus, no moods, and no use cases. The next successful update writes V2. Immutable bundles already referenced by existing tasks remain loadable.

### Compilation

The compiler continues to copy a verified built-in bundle and append generated content only to `styles/variant.css`. V2 generation emits a fixed selector and property allowlist for `.onepix-canvas`, `.onepix-copy`, `.onepix-copy h1`, `.onepix-text`, `.onepix-kicker`, `.onepix-footer`, `.onepix-visual`, and `.onepix-visual img`.

Density maps to compiler-owned numeric spacing values. All other values are formatted from validated colors, numbers, and enums. The compiler never accepts property names, selectors, raw CSS, functions, URLs, paths, assets, or fonts from callers. Bundle ID, revision versioning, hashing, atomic publication, active-head updates, and historical bundle retention remain unchanged.

## Agent Capability

The dedicated style-Agent UI remains absent. The structured capability remains available behind application commands so the future unified Agent dispatcher can call it.

The trusted snapshot includes for every system style its exact bundle identity, localized display name, summary, canvas, category, compatible inputs, tags, and visual traits. For every custom style it includes the active V2 record plus the inherited base compatibility metadata.

The proposal union continues to support query, create, update, and remove:

- Query may return exact system bundle identities and exact custom style IDs.
- Create supplies one trusted system base bundle, a complete V2 spec, and complete intent.
- Update supplies one exact custom style ID, expected revision, complete V2 spec, and complete intent.
- Remove supplies one exact custom style ID and expected revision.

Utility validates structured model output and verifies every ID, bundle identity, enum, number, and expected revision against the trusted snapshot. Mutations remain proposals only. A future unified Agent approval surface must show the exact normalized target and resulting fields before executing the normal render-style service command. The Agent never receives mutation, filesystem, renderer, or arbitrary network authority.

## Unified Style Management UI

The page uses one master-detail workbench rather than three independent areas.

### Header and Filters

The header contains the page title, a compact description, search, source filter (`全部`, `系统`, `自定义`), canvas/category filters, and one **创建样式** action. Search matches display name, description, system summary, intent moods, use cases, tags, and visual traits.

### Mixed Catalog

System and custom styles appear in one responsive catalog ordered by source, display name, and immutable identity. Each card shows a generated color strip, name, source badge, canvas/category, short semantic summary, and selected state.

- System cards offer select, use, and copy-to-custom.
- Custom cards offer select, use, edit, and delete.

The source badge communicates immutability; there are no separate system/custom sections.

### Integrated Detail and Preview

Selecting a card updates one adjacent detail pane containing the real style preview, identity/compatibility metadata, semantic intent, visual values, and applicable actions. The existing nested `TemplatePreview` catalog is removed from this page. A focused preview component receives the selected exact bundle and current default template parameters, so there is no duplicate template selector.

On narrow windows the catalog and detail pane stack in the same workbench. Empty, loading, error, stale revision, and preview-failure states remain within this single layout and preserve the current selection where safe.

### Editor

Create and edit use one modal editor organized into compact groups: identity/base, color, typography, composition/media, and Agent semantics. Creating may choose any visible built-in base; editing keeps the base read-only. Copying a system style preselects the source base and derives initial V2 values from its current manifest/style defaults when available, falling back to bounded product defaults.

Every edit compiles and publishes a new immutable revision before the active record changes. Conflicts keep the form values and offer refresh. Delete removes only the active custom head after confirmation.

## Template Parameter Handoff

The style detail preview uses default parameters for the selected bundle. When **用于任务** is invoked, the template-entry request carries both the exact bundle identity and the selected/default validated parameter values. The new-task standard form initializes `template_params` from this request instead of silently discarding preview parameters.

## Error and Security Behavior

- Reuse projection returns only strict renderer-safe values and bounded localized warnings.
- Unsupported or corrupt source tasks never produce partial raw input.
- Stale provider selections are omitted, not guessed.
- Task-owned media references are never rebound to a different task.
- Built-in style mutation is rejected by the application service even if a caller forges UI state.
- Custom-style revision conflicts do not overwrite a newer head.
- Invalid or tampered bundles fail closed before preview or task selection.
- Renderer code receives no filesystem paths, secrets, raw provider configuration, or arbitrary IPC access.
- Agent proposals have no direct mutation authority and cannot bypass the deterministic compiler.

## Testing

Implementation follows red-green-refactor cycles and covers:

- removal of template exports, IPC/preload surface, navigation, bootstrap, and renderer UI;
- task-creation draft defaults after the template subsystem is gone;
- strict reuse projection for all five supported pipelines, including omission warnings, stale capability selections, unavailable projects, corrupt metadata, and legacy history;
- task-row plus-button accessibility, loading/error behavior, project selection, kind selection, form remount, parameter hydration, and empty media fields;
- V2 style spec and intent bounds, unknown-key rejection, and V1 record migration;
- deterministic V2 CSS generation, allowlisted selectors/properties, immutable revision loading, and tamper rejection;
- Agent snapshot richness, system/custom query results, create/update/remove trust checks, and stale-catalog rejection;
- one mixed style catalog, filters, source badges, integrated preview, create/edit/delete/use flows, responsive layout, and absence of a dedicated Agent button;
- template parameter handoff into task creation;
- focused TypeScript, unit, renderer, IPC/preload, localization, Electron layout, and production build verification.

## Delivery

The implementation stays on the current feature branch, preserves unrelated user changes, and is committed in reviewable slices. After focused and full verification, the final code receives an independent read-only code review. Any critical or important findings are fixed and reverified before the branch is pushed to `origin/main` as previously authorized for this continuing project goal.
