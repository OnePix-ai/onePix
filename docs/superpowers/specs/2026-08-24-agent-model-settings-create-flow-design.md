# Agent Model Settings And Create Flow Design

**Date:** 2026-08-24
**Status:** Approved in chat; written specification pending final user review
**Product:** onePix (`一素`)

## 1. Outcome

The new-task workspace makes Agent creation the visual focus and gives each Agent
request an optional, exact model policy without changing global Provider defaults.
The primary action is named **Create** in both Agent and manual creation modes.

The change also completes default-model support for `realtime-speech` and removes
the visible 4,096-byte Agent goal limit. The Renderer accepts ordinary long-form
input without a product-level counter; trusted contracts retain a 256 KiB UTF-8
safety ceiling and never truncate user input.

## 2. Existing-System Diagnosis

The current implementation has four mismatches with the requested experience:

1. `AgentPlanningWorkspace` renders welcome/conversation content before the
   composer, so the core input appears lower in the page than the task settings.
2. Agent creation uses **Generate plan** and manual creation uses **Create video**.
   Agent unavailability is rendered in a separate row above the primary action.
3. Agent planning accepts only a goal, context, tools, and budget. It always uses
   the global Agent planning default, while the planning model and execution model
   catalog are not request-selectable.
4. the Renderer rejects goals over 4,096 UTF-8 bytes even though the core Agent
   contract currently allows 16 KiB. Removing only the Renderer check would still
   fail later at the contract boundary.

`realtime-speech` reaches the default-setting command correctly, but
`ExactProviderCapabilityDefaults`, its strict Zod schema, snapshot refinement,
Registry capability iteration, and Renderer default catalog omit that capability.
The settings candidate therefore fails closed after the button is clicked.

## 3. Approaches Considered

### 3.1 Selected: typed request-level model policy

Add one versioned, optional model-overrides object to the Agent goal contract.
Utility resolves omitted values from one retained Provider snapshot, validates
explicit selections against that snapshot, gives the resolved policy to the
planner, and rejects a candidate that violates it.

This keeps the policy task-local, deterministic, recoverable, and bound into the
existing plan/context digests. Renderer state never becomes Provider authority.

### 3.2 Rejected: free-form model choices in `constraints`

Placing Provider identities in a generic JSON constraints object avoids a new
contract, but weakens type safety, makes errors imprecise, and permits a planner
to treat a user selection as advisory text. The requirement is a hard constraint,
so the policy must have a dedicated schema and deterministic validation.

### 3.3 Rejected: temporarily mutate global defaults

Changing global defaults before planning and restoring them afterward would race
with other tasks, leak task-local intent into Settings, and make crash recovery
ambiguous. A task must never mutate global Provider settings merely to express a
model preference.

## 4. Model Policy Contract

Introduce a nested `AgentModelOverridesV1` schema with its own
`schema_version: 1`. It is optional in existing Agent goal and internal planning
requests so persisted sessions without the field remain valid.

```ts
type AgentExecutionModelCapability =
  | "image"
  | "speech"
  | "text"
  | "transcription"
  | "video"
  | "vision";

interface AgentModelOverridesV1 {
  readonly schema_version: 1;
  readonly planning?: CapabilitySelection;
  readonly execution?: Partial<
    Record<AgentExecutionModelCapability, CapabilitySelection>
  >;
}
```

Every `CapabilitySelection` contains the exact profile, Provider, model, and
optional workflow identity. Unknown keys, unsupported capabilities, workflow
mismatches, disabled profiles, unverified models, and capability mismatches fail
closed. The object permits one override per capability; one multimodal model may
legitimately be selected for more than one capability.

The Renderer sends only explicit overrides. It does not copy displayed defaults
into the request. Utility retains an Agent-scoped Provider lease and resolves:

- planning: explicit planning override, otherwise `agent_defaults.planning`;
- execution capability: explicit override, otherwise the corresponding exact
  Provider default visible in the retained scope.

The resulting `AgentResolvedModelPolicyV1` is repository-owned planning context.
It is included in canonical context/request digests and is never accepted as an
execution command directly from Renderer input.

## 5. Availability And Catalog Projection

Agent availability must no longer require a configured global planning default.
It is available when the Agent-scoped Registry has at least one enabled, verified,
non-workflow Text model that can construct a planning port. The availability view
contains:

- the current optional planning default;
- exact defaults for supported execution capabilities;
- the existing redacted capability catalog;
- Provider alias, display name, profile ID, model ID, capabilities, and workflow
  display identity only; no endpoint, credential, path, or mutable authority.

This permits a user to recover from a missing planning default by choosing a valid
planning model in the task itself. Managed-tool choices are derived from the
effective planning selection, not from the old global-default fields.

Catalog changes revalidate every explicit selection. A stale selection is shown
as unavailable and disables Create; it is never silently replaced.

## 6. Planning And Validation Data Flow

```text
Renderer goal + explicit overrides
  -> strict Preload/Main IPC schema
  -> Utility retains one Agent-scoped Provider snapshot
  -> resolve planning selection and execution defaults
  -> assemble context with resolved model policy
  -> planning adapter proposes one typed execution request
  -> deterministic plan validator compares every used selection to policy
  -> reviewed plan bundle binds snapshot/context/model digests
  -> approval starts only the reviewed deterministic Pipeline request
```

An explicit selection is a hard constraint when its capability is used. An
omitted selection resolves to the Settings default and becomes equally binding.
If the selected pipeline does not use a capability, an override for that unused
capability does not force an extra Pipeline stage.

The Create button requires a non-empty goal, a valid effective planning model,
no stale explicit selection, no active operation, and a goal within the backend
safety ceiling. Execution capability availability is checked once the actual
typed plan reveals which capabilities it uses. A missing required execution
default identifies the capability and blocks approval/start.

Revising the current goal retains explicit overrides. Starting a fresh task resets
them. Overrides never write to global Settings.

## 7. Desktop Layout And Interaction

The Agent surface is ordered as follows:

1. task settings disclosure;
2. centered Agent composer immediately below it, with a maximum width near the
   current 920 px content measure;
3. suggestions when the goal is empty;
4. submitted conversation and plan review below the composer.

The conversation no longer reserves empty vertical space above the composer.
The composer remains the keyboard and visual focus near the top of the page.

Below the goal and context controls, add a collapsed-by-default **Model settings**
disclosure containing:

- Agent planning;
- Text;
- Vision understanding;
- Image generation;
- Video generation;
- Speech synthesis;
- Speech transcription.

Each native select uses Provider `<optgroup>` elements. A group label is the
profile alias when it is non-empty; otherwise it is the Provider display name.
The group label never concatenates both values. Options show the model display
name and workflow display name when applicable.

The empty option represents Settings default. When a valid default exists, its
label identifies that default model. When none exists, it says that no default is
configured. Explicit options include only enabled, verified exact selections.

Agent availability, validation errors, progress, Cancel, and Create share one
bottom action row. The separate `Agent planning unavailable` block is removed.
The Agent primary action and every manual-mode primary creation action use the
localized label **Create** / **创建**.

## 8. Goal Size Policy

Remove the 4,096-byte Renderer counter and its desktop-only validator. Increase
`MAX_AGENT_GOAL_BYTES` to 256 KiB UTF-8 and adjust enclosing safe-snapshot limits
so a maximum goal plus bounded request metadata can be represented.

The UI does not show a normal-use character counter or `maxLength`. It computes
UTF-8 size only to present an inline error and disable Create when the 256 KiB
safety ceiling is exceeded. Renderer, IPC, Utility, persistence, and planning
schemas enforce the same value. No layer truncates the goal.

Provider context-window limits remain Provider behavior. A Provider rejection is
normalized through the existing safe public Agent error path and does not expose
raw payloads or credentials.

## 9. `realtime-speech` Default Support

Add optional `realtime-speech` selection support to:

- `ExactProviderCapabilityDefaults` and its strict Zod schema;
- snapshot default refinement for one enabled, verified exact model;
- Registry capability iteration, scoped defaults, factory validation, and
  realtime port resolution;
- Provider settings default lifecycle when a profile is enabled, disabled,
  refreshed, or removed;
- Renderer capability-catalog defaults and entries.

The capability remains distinct from `speech`. No fallback or coercion between
TTS and realtime speech is allowed.

## 10. Failure Handling

- Missing planning default with no explicit planning override: disable Create and
  identify the missing planning model.
- Stale or mismatched explicit override: keep the displayed identity marked
  unavailable, disable Create, and require a new choice or default.
- Missing execution default used by a candidate: reject the candidate, name the
  capability, keep the goal and overrides editable, and do not start a task.
- Catalog refresh during planning: the retained snapshot and digest remain the
  authority for that plan; later approval drift follows existing stale-context
  handling.
- Goal over 256 KiB: show a local size error, disable Create, and never submit or
  truncate it.
- Provider or planning failure: retain task-local overrides for retry and expose
  only localized public errors.

## 11. Verification

Test-first coverage includes:

1. Agent model override schemas accept exact valid policies and reject unknown,
   mismatched, secret-bearing, stale, or over-bounded input.
2. Availability exposes catalogs without requiring a global planning default and
   resolves an explicit planning model safely.
3. Utility uses one retained snapshot, applies explicit-over-default precedence,
   and binds the resolved policy to validation digests.
4. Plan validation rejects a candidate that changes an explicit or resolved
   default selection and reports a missing required capability.
5. Renderer groups models by alias-or-Provider-name, shows defaults, preserves
   overrides during revision, resets on a fresh task, and enforces Create state.
6. Agent status and primary action share one row; the composer is above the
   conversation and centered near the page top.
7. Agent and manual primary actions both render **Create** / **创建**.
8. Goals above the former 4,096-byte boundary succeed, while values above 256 KiB
   fail at every trusted ingress without truncation.
9. `realtime-speech` defaults survive snapshot parse, Settings persistence,
   scoped Registry activation, Renderer projection, and exact port resolution.
10. Existing Provider credential masking, deterministic Pipeline authority,
    cancellation, recovery, approval, and secret-safety tests remain green.

## 12. Delivery Boundary

This change does not add a new execution path, persist task overrides as global
settings, expose Provider secrets, or allow Renderer-selected arbitrary Provider
URLs. It extends the existing Agent planning request, Registry snapshot, and
deterministic plan validator so the selected model policy is explicit and
auditable while every media effect still runs through the Pipeline kernel.
