# Global Agent Model Settings and Automatic Selection Design

**Status:** Approved for implementation on 2026-09-01

## Context

onePix currently stores execution defaults and the Agent planning default in the
provider snapshot as application-wide data, but renders their controls inside
each provider card. This makes the ownership appear provider-scoped and places
the provider Save button next to Agent Harness controls that it does not save.
Users can therefore select Harness tools, click Save provider, and later see the
selection disappear because only the separate Set Agent planning model action
persists those values.

Task-level model overrides currently have only two representable states:
inherit the application default by omitting a selection, or select an exact
model. The UI resolves an omitted value to the default before rendering the
select, so it cannot offer a distinct Automatic choice that suppresses a global
default for one task.

The plan review also renders raw `cost_microunits` and `time_ms` estimates with
labels that do not make their estimated, model-authored nature clear.

## Goals

- Move every application default model control above the provider list into one
  Global model settings section.
- Keep provider cards responsible only for provider identity, credentials,
  endpoints, limits, catalogs, enablement, and removal.
- Persist the global planning model and its provider-managed Harness tools
  together, so reopening settings restores the exact checked tools and call
  limit.
- Provide Automatic for every global model setting and every task model
  selector.
- Let the host choose a planning model deterministically when planning is
  Automatic, then let that planning Agent choose models for execution
  capabilities marked Automatic.
- Preserve existing persisted provider settings and Agent sessions.
- Label planning cost and time as estimates and explain that provider billing
  and measured execution can differ.

## Non-goals

- Do not add a routing model or make a network request merely to choose the
  planning model.
- Do not introduce provider price tables, currency conversion, or actual-cost
  accounting in this change.
- Do not allow provider-managed Harness tools to execute onePix commands or
  mutate files.
- Do not change direct task forms outside their consumption of the existing
  application-wide capability defaults.

## User experience

### Global model settings

The provider settings page starts with a bordered Global model settings section
above Add provider and the provider list. It contains selectors for:

- Agent planning
- Text
- Vision
- Image
- Video
- Speech
- Transcription
- Realtime speech

Every selector starts with `Automatic`. Exact models are grouped by configured
provider alias so two profiles exposing the same model ID remain distinguishable.
The current application-wide exact selection is shown when one exists;
otherwise Automatic is shown.

The planning selector additionally shows provider-managed Harness tools when
the exact selected model advertises them. Harness checkboxes and their call
limit are part of the same global draft and the same Save global model settings
operation. Choosing Automatic planning clears the Harness draft because no
stable exact provider/model capability exists to authorize those tools.

Saving is atomic: either the complete global default set and Harness policy are
validated, persisted, activated in Utility, and returned to the renderer, or no
part of the current configuration changes. Provider Save never changes global
defaults.

### Task model settings

Each Agent task selector supports three states:

1. **Inherited exact default** — initial UI value when a global exact default
   exists; no task override is serialized.
2. **Automatic** — an explicit task override that suppresses the global default
   for that capability.
3. **Exact model** — an explicit exact profile/provider/model selection.

When no global exact default exists, the initial task value is Automatic without
needing a redundant task override. Chips show `Capability · Automatic` for an
automatic effective selection rather than omitting the capability.

### Plan estimates

The review labels become `Estimated cost (micro-units)` and `Estimated time`
in English, with equivalent Chinese copy. A short note explains that these are
planning-model estimates; actual charges come from the provider bill and actual
time comes from task execution.

## Persistence and IPC

Provider snapshot schema V6 already owns:

- `defaults`: application-wide exact capability defaults; an absent capability
  means Automatic.
- `agent_defaults.planning`: the application-wide exact planning model; absence
  means Automatic.
- `agent_defaults.managed_tools`: Harness policy bound to the exact planning
  model.

No provider snapshot migration is required. The renderer-safe provider settings
response will expose those global fields separately from sanitized profiles.
The renderer sends one strict global-settings replacement command containing
the complete exact-default maps; missing keys mean Automatic. Main validates
every exact selection against one enabled, verified, configured model and
validates Harness tools against the exact planning model before preparing the
snapshot. The existing two-phase settings/Utility activation path makes the
replacement atomic.

The internal prepared-settings record may retain an anchor profile solely for
the existing mutation transaction result; the public global settings response
does not project that implementation detail.

Legacy provider upsert, provider editing, credential attachment, and catalog
refresh may preserve valid global defaults or clear defaults that have become
invalid. They must never populate or replace a global default implicitly.

## Versioned task model policy

Existing `AgentModelOverridesV1` and resolved-policy V1 remain readable for
persisted sessions.

New task submissions use `AgentModelOverridesV2`:

```ts
interface AgentModelOverridesV2 {
  readonly execution?: {
    readonly image?: AgentExactModelSelectionV1 | null;
    readonly speech?: AgentExactModelSelectionV1 | null;
    readonly text?: AgentExactModelSelectionV1 | null;
    readonly transcription?: AgentExactModelSelectionV1 | null;
    readonly video?: AgentExactModelSelectionV1 | null;
    readonly vision?: AgentExactModelSelectionV1 | null;
  };
  readonly planning?: AgentExactModelSelectionV1 | null;
  readonly schema_version: 2;
}
```

For V2, absent means inherit the global setting, `null` means explicit
Automatic, and an exact selection means task-specific override.

New planning runs persist resolved-policy V2. Its planning selection is always
exact because the host resolves Automatic before invoking the planning model.
Its execution map contains locked exact selections, while
`automatic_execution` explicitly lists capabilities the planning Agent may
choose from the trusted capability catalog. This prevents a missing exact value
from ambiguously widening authority.

## Automatic resolution

The provider registry projects only enabled, verified catalog entries. It sorts
them by profile ID, model ID, then workflow ID.

- Exact task planning override wins.
- Explicit task Automatic ignores the global planning default.
- Otherwise an exact global planning default is inherited.
- If planning remains Automatic, the host selects the first sorted non-workflow
  text entry. This choice is deterministic and is persisted as the exact
  resolved planning policy before model invocation.
- Exact task execution override wins.
- Explicit task Automatic suppresses the global execution default and adds the
  capability to `automatic_execution`.
- Otherwise an exact global execution default is inherited.
- A capability with no global default is also listed in
  `automatic_execution`.
- For an automatic execution capability, the plan validator accepts the
  planning Agent's selection only when it exactly matches an enabled, verified
  entry in the trusted capability catalog and advertises the required
  capability.
- For a locked execution capability, the plan validator continues to require
  the exact resolved selection.

Provider-managed Harness defaults are applied only when the resolved planning
selection is the same exact selection stored in global settings. Explicit task
Automatic does not inherit Harness tools even if its deterministic result later
equals that model.

## Failure and drift behavior

- A global save containing a stale, disabled, unverified, wrong-capability, or
  unsupported Harness selection fails without partial persistence.
- A task exact override that disappears before planning fails closed as an
  unavailable model.
- Automatic selection uses a retained provider snapshot, so catalog choice and
  plan validation see the same immutable registry state.
- If no eligible planning model exists, Agent availability/planning remains
  unavailable rather than silently selecting an invalid provider.
- No renderer response exposes credentials, endpoints beyond existing safe
  metadata, or provider SDK objects.

## Testing

- Contract tests cover V1 compatibility, V2 inherit/Automatic/exact parsing,
  conflicts, and resolved-policy V2 automatic capability bounds.
- Runtime tests cover deterministic automatic planning selection, inherited
  exact planning, explicit task Automatic, automatic execution policy, exact
  locks, and Harness non-inheritance for explicit Automatic.
- Validator tests prove automatic Agent choices must exist in the trusted
  catalog and exact locks still reject drift.
- Settings service/coordinator/IPC tests cover atomic global replacement,
  clearing to Automatic, invalid selection rollback, and safe projection.
- Renderer tests reproduce the reported Harness workflow: select tools, save
  global settings, reload/switch, and observe the exact checked state and call
  limit.
- Renderer tests cover global Automatic, grouped exact choices, task inherited
  defaults, explicit Automatic, exact overrides, chips, and localized estimate
  copy.
- The final change runs focused regression tests during TDD and one
  `pnpm verify:task` after the last code change.

## Acceptance criteria

1. Harness selections saved from the global settings section reappear exactly
   after reload and provider switching.
2. No default or Harness control remains inside a provider card.
3. The global section is above the provider list and can persist exact or
   Automatic values for all listed capabilities.
4. Saving, enabling, disabling, or refreshing a provider never silently assigns
   a global default; invalid referenced defaults are cleared safely.
5. Every Agent task model selector offers Automatic in addition to the current
   inherited default and exact models.
6. Automatic planning is deterministic and recorded as exact before planning;
   automatic execution selection is made by the planning Agent within the
   trusted catalog.
7. Existing V1 sessions and provider snapshot V6 data remain readable.
8. Plan review clearly labels cost/time as estimates and warns that actual
   billing and duration can differ.
