# Agent Task Creation Interface Design

## Status

Approved in chat on 2026-08-26.

## Goal

Make model selection consistent between Manual and Agent task creation, make the Agent composer the full-width focal surface, and let users attach exact active Skill-library entries to an Agent planning request without replacing the pipeline's required Skills.

## User-visible requirements

1. Every model selector in Manual creation groups choices by provider profile. The group heading uses the profile alias when it is non-empty and otherwise uses the provider display name. Options inside a group show only the model display name and, where applicable, the workflow display name.
2. The Agent planning workspace and composer fill the available workbench width instead of stopping at fixed `920px` and `720px` maxima.
3. Task settings render as the first section inside the Agent composer. Their current summary chips, expand/collapse behavior, fields, warnings, and lock behavior remain unchanged.
4. Model settings use the same visual language as Task settings: a bordered collapsible panel, heading, chevron, summary chips, and a responsive multi-column field grid.
5. A collapsed Model settings panel shows one-line chips for every effective selection. Each chip identifies the capability and selected provider group/model. Capabilities with neither a default nor an override are omitted.
6. A configured default is selected directly on its real model option inside the provider group. The selector does not add a duplicate “Settings default” option. Selecting the configured default clears any redundant override.
7. The empty choice remains only where no usable default exists. Planning without a usable default remains invalid until the user selects a valid planning model. Optional execution capabilities may remain unset.
8. The initial welcome card and the three quick-prompt buttons are removed. The real submitted user goal and Agent plan-review conversation remain visible after planning begins.
9. An “Add Skill” button appears immediately to the right of “Add context”. It opens an inline, non-modal picker backed by the Skill library.
10. The picker lists active Skill records that have an exact version, supports multi-selection, shows loading/empty/error states, and renders selected Skills as removable tags.
11. Selected Skill references are exact `{ id, version }` values. They are included in planning, persisted with the Agent goal request, and restored into the composer for a recovered session.
12. Manually selected Skills augment the deterministic pipeline-required Skills. They never replace required Skills. The Utility layer deduplicates the union by `id@version`, keeps required Skills first, sorts additional Skills by exact identity, and rejects an unavailable, inactive, malformed, duplicate, or over-limit selection through the existing safe Agent error boundary.

## Architecture

### Shared grouped model presentation

The existing `CapabilityProfileSelect` remains the single Manual-form selector used by script, asset, avatar, motion, transfer, and batch creation. Its option preparation moves from a flat label list to stable provider groups. The grouping helper is owned by the provider-option module so the selector stays concerned only with controlled selection behavior.

Agent model choices continue to use `agent-model-options.ts`, which already implements the same alias-first grouping rule. Both paths therefore expose equivalent group semantics while preserving their distinct selection schemas.

### Collapsible settings surface

Task settings remain owned by `NewTaskWorkspace`. `TaskWorkspace` continues to pass the rendered settings node into `AgentPlanningWorkspace`, but the Agent workspace mounts it as the first child of the composer instead of above it.

Model settings replace the unstyled native `details` surface with the same button/panel structure used by Task settings. Shared base CSS classes carry border, summary, chip, chevron, expanded panel, and responsive behavior; task- and model-specific classes only define their field grids. This avoids copying visual rules while leaving Task settings ownership and behavior intact.

The Agent model selector's controlled value is the effective selection (`override ?? configured default`). When the user chooses an option matching the configured default, the component removes that override. An unavailable explicit override remains visible as a disabled recovery option and keeps the form invalid.

### Agent composer layout

The Agent workspace and composer use the full width of `.band-content`, with no fixed maximum. The composer order is:

1. Task settings
2. Provider-managed tool controls, when available
3. Goal input
4. Context and Skill actions
5. Context references
6. Skill references and Skill picker
7. Model settings
8. Status and Create/Cancel actions

The conversation region is rendered only when there is a submitted goal or a plan review. It contains no synthetic welcome content or prompt suggestions.

### Skill picker and data flow

A focused `AgentSkillPicker` component receives the closed `OnePixApi["library"]` surface and never accesses Node.js, filesystem paths, or raw IPC. Opening the picker requests one page with:

```ts
{
  kind: "skill",
  limit: 100,
  offset: 0,
  status: "active",
}
```

Only summaries with `kind === "skill"`, `status === "active"`, and a defined exact `version` are selectable. The renderer sends references, not instructions or manifests:

```ts
interface AgentSelectedSkillReferenceV1 {
  readonly id: string;
  readonly version: ContractVersion;
}
```

`agentGoalRequestSchema` adds an optional `selected_skills` array with a maximum of 64 unique safe references. The field crosses the existing validated preload and IPC boundaries and is stored as part of the existing goal request snapshot.

During preparation, `AgentService` resolves the deterministic required Skills exactly as today, then unions them with the requested additional references. Additional references are sorted by `id@version`; duplicates are removed against required Skills and each other. The combined set must remain within `MAX_AGENT_SKILLS`. `ContextAssembler` remains the authority that resolves exact references through `SkillCatalogPort`, constructs safe metadata, and rejects absent registry entries.

The public session view exposes the safe requested Skill references so `AgentPlanningWorkspace` can restore selected tags when an interrupted or awaiting-approval session is reloaded. It does not expose Skill instructions, local paths, secrets, or manifests.

## State and lifecycle

- Task settings retain their existing local state and locking rules.
- Model overrides remain local until plan submission and are preserved while revising the current plan.
- Skill selection is local before submission. On current-session load, the renderer initializes it once from the session's requested references without overwriting edits made during the current mount.
- Removing a selected Skill updates only the draft request. It does not mutate or disable the Skill-library record.
- A catalog refresh that removes a selected Skill leaves its exact reference visible as unavailable, disables Create, and allows the user to remove it. This prevents silent fallback to a different version.
- Closing and reopening the picker does not discard selection.

## Error handling

- Skill list loading failure is shown inline inside the picker with a retry action. It does not expose exception text.
- An empty active Skill library shows a localized empty state.
- Malformed library summaries are ignored by the picker; malformed or unsafe request references are rejected by the schema.
- The Create button is disabled when the planning model is invalid or a selected Skill is no longer in the active list.
- Utility validation maps unavailable manual Skill references to the existing non-secret Agent failure response; detailed internal identities stay in diagnostic logs only.
- Existing Agent cancellation, revision, approval, ownership, and task-start behavior is unchanged.

## Accessibility and responsive behavior

- Task and Model settings summaries remain real buttons with `aria-expanded` and `aria-controls`.
- The Add Skill control is a button adjacent to Add context. The picker has an accessible group label, and each Skill uses a real checkbox.
- Selected Skill tags have individually named remove buttons.
- Model selectors remain native selects with native `optgroup` semantics.
- At wide widths the Model settings fields use multiple columns. At narrow widths they collapse to one column and all controls remain inside the viewport.
- Summary chips stay on one visual line and clip/ellipsis safely instead of expanding the workbench width.

## Security and determinism

- Renderer code uses only the closed preload API.
- No Skill instructions, credentials, filesystem paths, or unrestricted IPC are added to the renderer request.
- Exact Skill IDs and versions are validated at every existing boundary.
- Required pipeline Skills cannot be removed through the UI.
- Skill union order is deterministic and independent of checkbox click order.
- Existing JSON task/session artifacts remain the source of truth.

## Testing strategy

### Unit and component tests

- Manual capability selector: alias-first group headings, provider-name fallback, model-only option labels, workflow suffixes, exact same-model profile identities, and default selection.
- Agent model settings: matching Task-settings structure, multi-field grid, effective default selected on the real grouped option, no duplicate default option, collapsed chips, redundant override clearing, unavailable override handling, and planning-required validation.
- Agent workspace: Task settings first inside the composer, full-width class structure, no welcome/suggestion UI, Add Skill next to Add context, picker loading/error/empty/select/remove behavior, request serialization, and recovered selection.
- Contracts: selected Skill bounds, uniqueness, safe identifiers, and public-session projection.
- Utility Agent service: required-only behavior remains unchanged; additional Skill union, stable ordering, deduplication, unavailable exact version rejection, persistence, and recovery.

### Integration and Electron tests

- Renderer integration proves Manual and Agent selectors share the expected grouped presentation.
- Electron layout coverage checks full-width composer geometry, settings ordering, collapsed/expanded panels, chip containment, toolbar ordering, Skill picker interaction, and narrow viewport containment.
- Existing Agent creation, provider, Token Plan, deterministic-core, packaging, and release-hardening gates remain green.

## Out of scope

- Editing, activating, disabling, or deleting Skills from the task composer.
- Replacing deterministic pipeline-required Skills.
- Loading more than the existing renderer library page limit of 100 entries.
- Adding a new chat-history system or changing plan approval semantics.
- Changing provider credentials, model discovery, or default-setting persistence.

