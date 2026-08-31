# Agent Harness Provider Defaults And Token Plan Request Authority Design

## Status

Approved direction: option A, with one real Agent planning call and one real
short-video generation using the credential already stored by onePix.

This design supersedes only the per-request Harness opt-in decision in
`2026-08-23-aliyun-token-plan-provider-design.md` section 7.2. The reviewed
Harness tool catalog, provider scope, budgets, trace sanitization, plan
validation, approval, deterministic Pipeline, and credential boundaries remain
unchanged.

## Problem

The Agent composer currently owns transient Harness selections and serializes
them into every goal request. This makes a provider capability look like a
task-specific model parameter, requires repeated configuration, and gives the
Renderer authority over a provider-managed default.

Real persisted Agent sessions also fail before credential resolution or network
I/O with `provider_configuration_invalid`. Both Token Plan planning paths build
their targets with `new URL(...)`, while the Node HTTP transport accepts only
targets minted by `composeProviderRequestTarget`. Consequently:

- ordinary Chat Completions planning fails during request snapshotting;
- Harness-assisted Responses planning fails at the same boundary;
- a valid encrypted credential and a verified model catalog cannot affect the
  outcome because neither is reached.

## Requirements

1. Harness tool selection and maximum calls are configured with the Agent
   planning default in provider settings, not in each task composer.
2. The planning model and Harness defaults are saved atomically under one Main
   process authority.
3. A Harness default is valid only when every selected tool is supported by the
   exact enabled, verified planning model.
4. Existing provider snapshots migrate without enabling Harness implicitly.
5. Task sessions persist the effective Harness selection before planning so
   replay and audit do not depend on later settings changes.
6. Renderer input cannot override the centrally configured Harness default.
7. Token Plan Chat Completions and Responses targets must be composed by the
   reviewed provider request-target authority before entering HTTP transport.
8. Credentials, prompts, provider bodies, and free-form upstream errors must
   not enter logs, test output, or public diagnostics.
9. The approved real acceptance run sends the prompt
   `给我生成一个小兔子的可爱视频。` to Alibaba Cloud Token Plan, approves the
   resulting plan, and performs one short-video generation. It may consume
   planning and video-generation quota.
10. Real acceptance is a temporary local operation. It must not add or retain
    repository scripts, environment-specific test cases, credential fixtures,
    network-dependent verifier steps, or changes to the normal development
    acceptance commands.

## Architecture

### Provider snapshot V6

The provider snapshot advances from version 5 to version 6. Agent defaults gain
an optional Harness selection alongside the existing planning selection:

```ts
interface ProviderAgentDefaultsV6 {
  readonly planning?: CapabilitySelection;
  readonly managed_tools?: AgentManagedToolsV1;
}

interface ProviderConfigSnapshotBodyV6 {
  readonly schema_version: 6;
  readonly revision: number;
  readonly profiles: readonly SafeProviderProfileV5[];
  readonly defaults: ExactProviderCapabilityDefaults;
  readonly agent_defaults: ProviderAgentDefaultsV6;
}
```

`managed_tools` requires `planning`. The selected profile and model must be
enabled, verified, Agent-interactive, Text-capable, and must advertise every
selected managed tool. Existing `AgentManagedToolsV1` invariants continue to
enforce unique tools, a maximum-call range of 1 through 8, and the web extractor
dependency on web search.

The V5-to-V6 migration copies profiles, direct defaults, Agent planning default,
and revision exactly, changes only `schema_version`, and omits
`managed_tools`. V1-to-V4 inputs continue through the existing migration chain
before the new V5-to-V6 step.

Disabling or removing the selected profile clears both Agent defaults. Model
refresh or profile update preserves Harness defaults only when the exact
planning model remains eligible and still advertises all configured tools.

### Atomic settings mutation

The existing `provider:agent-default-set` command gains optional
`managed_tools`. Provider settings presents the Harness controls immediately
under the Agent planning-model selector when the selected model advertises
managed tools. Unsupported models show no Harness controls and submit no
Harness selection.

The control owns a local draft only. Pressing the existing Agent-default save
button sends the exact model and Harness selection in one command. Main parses,
validates, prepares, persists, publishes, and rolls back them as one provider
settings mutation. An invalid combination returns the existing bounded
`PROVIDER_AGENT_DEFAULT_INVALID` failure.

The initial UI state reflects persisted defaults only when they belong to the
currently selected exact model. Changing the draft model resets incompatible
tool selections and the maximum-call draft to 1. Saving no selected tools
removes the provider Harness default.

### Authoritative goal resolution

The Agent task composer removes its Harness fieldset, tool-selection state, and
goal serialization. It continues to expose model overrides and Skills.

Before `AgentPlanningCoordinator.plan` creates the initial session, the Utility
Agent service asks `AgentRuntimeFactory` for the managed-tool default associated
with the effective planning selection. The factory reads the retained provider
snapshot and returns a frozen copy only when the effective selection exactly
matches `agent_defaults.planning` and remains compatible.

The service constructs the authoritative goal as follows:

- discard any Renderer-supplied `managed_tools` value;
- add the provider-managed default when one resolves;
- otherwise omit `managed_tools`.

The coordinator therefore persists the effective selection in
`session.goal_request` before context assembly. Existing request, context,
runtime, trace, validation, replay, and approval paths then consume that
persisted value without consulting mutable settings again.

### Trusted Token Plan request targets

`buildTokenPlanChatRequest` and the managed Responses request builder must use
`composeProviderRequestTarget` with the fixed reviewed Token Plan origin, the
reviewed base path, and their exact operation suffix:

- `/chat/completions` for ordinary planning;
- `/responses` for Harness-assisted planning.

No caller may construct these targets with `new URL`. The returned composed
target is the only URL supplied to `CanonicalProviderHttpRequest`, so
`snapshotProviderHttpRequest` can recover the authority record and the
transport can proceed to credential leasing and network I/O. Existing fixed
host, Bearer placement, proxy policy, request bounds, JSON codec, and public
failure classification remain unchanged.

## Data Flow

```text
Provider settings Renderer
  -> provider:agent-default-set(model + optional Harness defaults)
  -> Main validates and persists Provider Snapshot V6
  -> Provider registry publishes immutable lease

Agent task Renderer (no Harness controls)
  -> goal + optional model overrides
  -> Utility resolves provider-managed Harness default
  -> authoritative goal persisted in Agent session
  -> planning request uses Chat or Responses
  -> composed Token Plan target passes HTTP authority snapshot
  -> encrypted credential lease -> Alibaba Cloud Token Plan
  -> plan validation -> approval -> deterministic video Pipeline
```

## Error Handling And Security

- Invalid settings fail before persistence and leave the prior snapshot active.
- A task-level planning override that differs from the configured planning
  default receives no Harness default; it does not inherit tools accidentally.
- A stale or incompatible central selection resolves to no Harness tools and is
  reconciled out on the next relevant settings mutation.
- Transport and provider failures keep the bounded diagnostics already exposed
  by the Agent runtime; raw response bodies and exception messages remain
  private.
- The real acceptance harness reports only bounded status, selected model IDs,
  task/session IDs, and final artifact metadata. It never prints the credential,
  authorization header, prompt payload, or provider response body.
- The real run uses an isolated application-data root containing only the
  provider configuration and encrypted credential material required by the
  production lease. Test sessions and artifacts never enter the user's normal
  onePix history. The encrypted credential is accessed only through the
  production credential lease path.

## Testing

TDD proceeds in independent RED-GREEN slices:

1. Token Plan Chat request can be snapshotted by the real HTTP transport.
2. Token Plan managed Responses request can be snapshotted by the real HTTP
   transport.
3. Provider Snapshot V5 migrates to V6 with Harness disabled.
4. V6 rejects missing planning selections, unsupported tools, duplicate tools,
   invalid budgets, and extraction without search.
5. Agent-default settings mutation persists model and Harness defaults
   atomically and reconciles incompatible updates/removal.
6. Provider settings renders supported Harness controls and submits the exact
   bounded selection.
7. Agent composer no longer renders Harness controls or serializes task-owned
   managed tools.
8. Agent Utility replaces Renderer input with provider defaults before the
   coordinator persists the goal.
9. Existing planning without Harness and planning-model overrides remain green.

After the final code change, run `pnpm verify:task` once. Full packaging,
release hardening, performance, stability, and supply-chain gates are omitted
unless the task verifier escalates because this is a development fix, not
Candidate evidence.

## Real Acceptance Run

After automated verification:

1. Build the current desktop runtime.
2. Create an isolated probe using the user's saved onePix provider profile and
   production encrypted credential lease.
3. Run provider connectivity and actual Agent planning for the approved bunny
   prompt.
4. Confirm the session reaches `awaiting_approval` and has a valid deterministic
   plan rather than `provider_configuration_invalid`.
5. Approve the plan under the user's explicit authorization.
6. Wait for the real Pipeline task to reach a terminal state.
7. Verify the produced video artifact exists, is non-empty, and passes the
   normal media probe. Report its safe path and metadata without exposing
   secrets or raw upstream payloads.
8. Leave the repository on its original deterministic acceptance model:
   `pnpm verify:task` and its existing impact map remain unchanged, and no
   temporary probe or real-call hook is present in the Git diff or committed
   tree. Temporary probe files live only under an isolated system temporary
   directory and are not part of the implementation.

The objective is not complete if only the provider connection test passes, if
planning succeeds but video execution is not attempted, or if an artifact is
reported without filesystem and media-probe evidence.

## Out Of Scope

- Changing the closed Token Plan Harness tool catalog or model/tool evidence.
- Making Token Plan available to Direct, Batch, scheduled, or untrusted
  Renderer-controlled invocation scopes.
- Storing Harness defaults in free-form provider profile config or a separate
  application settings file.
- Adding fallback from Token Plan to another provider.
- Logging or exporting the user's AK.
