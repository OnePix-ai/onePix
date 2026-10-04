# Render Style Management and Agent Capability Design

## Summary

onePix will replace the renderer's read-only template gallery with a first-class render style catalog. Built-in styles remain immutable. A user can create a managed style by copying a built-in style, edit its bounded visual tokens, inspect and use it when creating a task, or remove it from the active catalog. Agent management is exposed as a structured proposal flow: the Agent reads a trusted catalog snapshot and proposes the same create, update, remove, or query commands available to the manual UI. Mutating proposals require explicit confirmation and execute through the same application service as manual commands.

The design preserves the deterministic rendering kernel. A managed style revision is compiled into an immutable, content-addressed template bundle before it can be selected by a task. Neither the renderer nor the Agent can inject arbitrary CSS, HTML, JavaScript, filesystem paths, or external assets.

## Goals

- Add a `样式` configuration item immediately below `模板`.
- Rename the Chinese configuration labels `知识库` to `知识` and `技能库` to `技能`.
- Provide list, inspect, create-by-copy, edit, delete, preview, and use operations for render styles.
- Support Agent-assisted query and CRUD through reviewable, revision-aware proposals.
- Preserve immutable rendering inputs so existing tasks remain reproducible after a style is updated or removed.
- Establish stable application commands that a future unified Agent dispatcher can invoke without depending on Electron or React.

## Non-goals

- Arbitrary CSS, HTML, JavaScript, fonts, URLs, or asset upload.
- Direct Agent mutation without user confirmation.
- Replacing the existing deterministic pipeline, render grants, or template protocol.
- Migrating task templates; `模板` continues to manage task-creation drafts, while `样式` manages rendering presentation.

## User Experience

The configuration order is `模板`, `样式`, `记忆`, `知识`, `技能`, `设置`.

The style workbench has a compact catalog rail and an editor surface. Built-in styles are marked read-only and offer `复制`. Managed styles offer `编辑`, `删除`, `预览`, and `用于任务`. The creation dialog requires a base built-in style, name, optional description, and safe token values. Editing preserves the base bundle and creates a new immutable revision.

The `Agent 管理` dialog accepts a natural-language instruction. A query proposal displays matching styles immediately. Create, update, and remove proposals show the exact target, expected revision, and resulting values. The user must confirm before the command is executed. A stale proposal fails with a conflict and must be regenerated.

The existing task-creation rendering-style entry navigates to the new style workbench. Selecting `用于任务` returns the chosen immutable bundle reference to the task draft.

## Domain Model

`RenderStyleRecordV1` is the active catalog head:

- `render_style_id`: opaque `render_style_` identifier.
- `display_name` and `description`: bounded, control-character-safe text.
- `base_bundle`: immutable built-in `TemplateBundleRef` selected at creation.
- `bundle`: immutable derived `TemplateBundleRef` for this revision.
- `tokens`: a strict object containing `accent`, `ink`, `muted`, `surface`, and `title_size_px`.
- `revision`: non-negative optimistic concurrency value.
- `created_at` and `updated_at`: ISO timestamps.
- `schema_version`: `1`.

Colors are six-digit hexadecimal values. Title size is an integer in a bounded range suitable for the existing renderer. The schema rejects unknown keys and unsafe text.

Create accepts a built-in base bundle and tokens. Update accepts an ID, expected revision, name, description, and tokens; it cannot change the base bundle. Remove accepts an ID and expected revision. A remove operation removes only the active record.

## Immutable Compilation

`ManagedRenderStyleCompiler` loads and verifies the selected built-in bundle. It copies the verified logical files, appends a generated `:root` variable block to `styles/variant.css`, and recomputes the file hash and manifest digest. The generated block is produced exclusively from parsed tokens.

The derived bundle identity is deterministic:

- ID: based on the base canvas and the opaque style ID.
- Version: `1.0.<revision>`.
- Digest: the standard template bundle digest.

The compiler writes blobs and the manifest beneath the managed style resource root using exclusive temporary files and atomic rename. Existing content-addressed blobs are accepted only when bytes match. The standard immutable loader verifies every read, so tampered user data fails closed.

Every revision remains stored after an update or remove. The active record index selects only current revisions for the catalog, while the composite loader can resolve historical references for existing tasks.

## Storage and Catalog

The user-data layout adds `~/.onepix/data/render-styles` and prepares it as a guarded managed directory. The root contains an atomic active-record index plus a template resource tree compatible with the existing immutable bundle loader.

`FsRenderStyleRepository` owns the active JSON index and optimistic concurrency. It enforces unique names and retains no filesystem authority outside its configured root.

`CompositeTemplateBundleLoader` routes opaque managed IDs to the managed resource root and all other IDs to the packaged resource root. `CompositeTemplateCatalog` combines packaged built-ins with active managed summaries; it does not expose removed or superseded revisions. Main and Utility processes construct the same composite loader so preview, protocol access, and pipeline rendering resolve identical bytes.

## Application Commands

`RenderStyleService` is the single mutation boundary:

- `list()` returns built-ins plus active managed records.
- `create(input)` validates the base against the trusted built-in catalog, creates revision zero, compiles the bundle, then atomically publishes the active record.
- `update(input)` checks the expected revision, compiles the next immutable bundle, then atomically replaces the active head.
- `remove(input)` checks the expected revision and removes the active head.

Compilation occurs before index publication. An orphan immutable bundle is harmless if publication fails; an active record never points to a missing bundle. Errors are projected to bounded codes without paths or provider details.

These commands depend on domain and repository ports only. IPC handlers are adapters, not the source of business rules. This boundary is the future target for unified Agent tools.

## Agent Proposal Boundary

The main process constructs a bounded trusted snapshot containing built-in summaries and active managed records. The renderer supplies only an instruction. The Utility process resolves the verified default text model and runs a one-turn structured-output Agent with no tools, handoffs, MCP servers, sessions, filesystem, or network authority beyond the configured model adapter.

`RenderStyleAgentProposalV1` is a strict discriminated union:

- `query`: a bounded explanation and exact known style IDs.
- `create`: a complete create input referencing an exact built-in bundle from the snapshot.
- `update`: a complete update input with an exact managed ID and expected revision.
- `remove`: an exact managed ID and expected revision.

Utility validates model output and then verifies all referenced IDs, bundle identities, and revisions against the supplied trusted snapshot. Unknown or stale targets are rejected. The proposal returns to the renderer without mutation. The confirmation button calls `RenderStyleService` through normal IPC. This makes approval, audit, conflicts, and future Agent tool dispatch independent of the model provider.

## IPC and Renderer Security

New IPC channels are allowlisted for list, create, update, remove, and Agent propose. All requests and responses use strict Zod schemas. Preload exposes a narrow `renderStyles` API. The renderer receives no local path and has no direct file access. Error messages use localized, bounded UI copy.

## Compatibility and Navigation

The renderer workspace destination adds configuration section `styles`. The legacy in-memory destination `{ kind: "templates" }` remains accepted during the transition and renders the same style workbench so existing navigation state and task-creation callbacks do not break. New navigation uses `{ kind: "configuration", section: "styles" }`.

Task templates remain at configuration section `templates`. The two concepts use distinct APIs, components, and copy.

## Failure Behavior

- Invalid or tampered storage fails as unavailable; paths are never exposed.
- Name or revision conflicts preserve the editor contents and offer refresh.
- A missing or unverified text provider disables Agent proposal generation without disabling manual management.
- Invalid Agent output is rejected as an Agent failure and never reaches the command service.
- Preview or derived bundle verification failure leaves the active catalog unchanged.
- Delete is confirmed and does not delete immutable revision bytes.

## Verification

Tests cover domain schemas, repository concurrency and name uniqueness, deterministic compilation and safe token emission, composite catalog/loader behavior, service publication ordering, Agent proposal validation, Utility transport, IPC/preload allowlisting, navigation labels/order, workbench CRUD and confirmation flows, task selection, and an Electron layout smoke test. Existing template bundle and pipeline compatibility suites remain green.
