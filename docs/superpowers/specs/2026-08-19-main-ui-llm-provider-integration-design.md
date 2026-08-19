# Main UI and LLM Provider Integration Design

**Date:** 2026-08-19

## Goal

Merge the current `origin/main` product and UI work into the existing Provider/LLM and onePix user-data branch, preserve the main branch's redesigned workspace and settings experience, and expose only the corresponding LLM Provider configuration in that UI. The application must continue to use `~/.onepix` as its only authoritative settings and runtime-data root without adding a storage-management panel.

## Scope

This integration preserves both sides of the divergence:

- The current main branch remains authoritative for the application shell, project workspace, libraries, themes, settings layout, responsive behavior, and visual styling.
- The current feature branch remains authoritative for exact provider-profile identity, the named LLM catalog, credential placement, request security, model refresh, provider selection, and `~/.onepix` isolation.
- The new settings UI receives the LLM Provider controls needed to create, edit, validate, refresh, enable, disable, and remove named or custom LLM profiles.
- The UI does not add a storage location, storage inventory, or cache-management presentation. Cache clearing remains a supported backend/API capability but is not surfaced by this integration.

This work does not add legacy configuration migration, an alternate data directory, a user-selectable data root, or a compatibility fallback to Electron `userData`.

## Merge Strategy

Merge `origin/main` into the current detached feature worktree and resolve conflicts by ownership rather than by choosing one side globally:

- Use the latest main implementation as the base for Renderer shell, layout, settings composition, project navigation, theme, localization structure, and related tests.
- Preserve the feature branch's current contracts and runtime behavior for Provider V4 profiles, exact `profile_id` selections, named LLM bindings, safe capability catalogs, model refresh, credentials, Utility composition, task execution, and Agent plan validation.
- Reconcile Main, Preload, IPC, Utility, task-form, and Agent conflicts explicitly so the merged tree uses one coherent contract version.
- Preserve the complete commit ancestry through a merge commit. Do not rebuild from main by dropping the existing Provider/LLM commits.

## Persistent Data Architecture

The merged application derives a single immutable layout from the operating-system home directory:

```text
~/.onepix/
  config/
    settings.json
    providers.json
    credentials.bin
    backups/
  data/
    tasks/
    batches/
    agent/
    projects/
    workspace/
    project-leases/
    workflow-mappings.json
  cache/
    media/
```

New main-branch project, workspace, library, publication, and native filesystem-guard state must be projected into an appropriate descendant of `data/` or `cache/`. Electron `userData` remains framework-owned and non-authoritative. No onePix setting, provider profile, credential file, task, project, workspace, library record, or lease may be stored below Electron `userData`.

The Renderer receives no absolute filesystem path. The settings UI therefore does not display the physical data directory.

## LLM Provider Settings UI

The latest main `SettingsPanel`, `SettingsProvider`, theme, localization, and visual component conventions remain intact. The main `ProviderSettings` experience is extended to consume the feature branch's safe Provider V4 APIs and expose LLM profiles.

The LLM Provider UI must support:

- creating a profile from one of the exact named LLM templates or the reviewed custom OpenAI-compatible template;
- editing a user-visible alias and only the fields declared editable by the selected template;
- showing provider/model labels from safe template and capability projections;
- configuring required or optional credentials without reading credential bytes back into Renderer;
- selecting exact models and refreshing model catalogs only when the binding declares a supported models route;
- validating or testing a profile using the existing connection-mode policy;
- enabling, disabling, saving, and removing a profile through the atomic Main coordinator;
- preserving two profiles with the same provider and model as distinct `profile_id` identities;
- displaying sanitized pending, success, unavailable, and error states without endpoint, path, credential, snapshot, or raw-response leakage.

The UI must not invent a first provider/model fallback. It may apply only a template-declared exact default to a pristine form. User selections remain stable across refresh by exact profile/provider/model/workflow identity; disappearing or invalid selections are cleared and surfaced as unavailable.

Non-LLM provider and task selectors continue to work through the merged current contracts, but this integration does not redesign their settings presentation beyond what is necessary to retain existing behavior.

## Configuration Flow

1. Renderer requests safe templates, profiles, and capability/model catalogs through the fixed Preload API.
2. Renderer builds a strict Provider V4 draft containing only template-authorized editable fields and an opaque credential update when supplied.
3. Main validates the request, prepares the settings transaction, asks Utility to prepare the exact registry generation, persists `~/.onepix/config/providers.json` and encrypted `credentials.bin`, and activates only after every identity check succeeds.
4. Renderer receives only the sanitized committed profile and refreshes the current UI state.
5. Any validation, Utility, persistence, or activation failure leaves the previous valid configuration active and on disk.

Ordinary language and theme settings continue through the main branch's `SettingsProvider`, backed by `~/.onepix/config/settings.json`.

## Installation and Lifecycle Preservation

The merged package configuration retains the reviewed installer invariants:

- Windows NSIS remains per-user, fixed-location, and sets `deleteAppDataOnUninstall: false`.
- No unreviewed installer hook or packaged resource may target `.onepix`.
- Install, initialized launch, upgrade, rollback, reinstall, and uninstall must leave the complete protected `.onepix` tree byte-for-byte unchanged.
- Uninstall removes installation content only.
- Invalid configuration is preserved and rejected; it is never reset, migrated, or repaired automatically.

The latest main package, native filesystem guard, and project publication inputs must remain intact while satisfying these invariants.

## Error Handling and Security

- All Renderer inputs use strict versioned schemas and reject excess keys.
- Provider secrets remain encrypted and Main-owned; they never cross into Renderer, logs, errors, snapshots, task artifacts, or backups.
- Provider HTTP behavior remains binding-owned and target-only, with existing redirect, endpoint, timeout, response-size, and redaction rules.
- Root projection rejects links, path escape, identity replacement, and alternate-case `.onePix` paths.
- Provider/model refresh and task start fail closed on stale or mismatched profile identity before provider I/O.
- Merge resolution must not reintroduce legacy Provider V1–V3 creation, legacy credential files, or `userDataRoot/onepix` persistence.

## Testing and Acceptance

The integration is complete only when all of the following hold:

1. A merge commit incorporates the fetched `origin/main` history and the current feature history.
2. TypeScript passes with zero diagnostics.
3. The latest main Renderer tests pass for workspace, projects, libraries, themes, localization, settings, and responsive layout.
4. LLM Provider UI tests cover named/custom creation, exact profile identity, editable-field authority, optional/required credentials, model refresh, catalog drift, validation, save, enable/disable, removal, and sanitized errors.
5. Provider-core tests pass with zero external connections.
6. onePix storage tests prove all settings, Provider profiles, credentials, tasks, projects, workspaces, libraries, leases, and caches stay under `~/.onepix`.
7. Electron E2E deletes and replaces framework `userData`, restarts the application, and observes unchanged language/theme, project identity, and LLM profile identity from the same home.
8. Installer and lifecycle contracts prove `.onepix` preservation across install, upgrade, rollback, reinstall, and uninstall.
9. Production scans find no legacy storage path, alternate-case root, unrestricted Renderer filesystem/IPC access, or unreviewed installer hook.
10. Any platform media-runtime inventory failure remains a separately identified environment prerequisite; no product assertion is weakened to accommodate it.

