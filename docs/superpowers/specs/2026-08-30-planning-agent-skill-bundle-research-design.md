# Planning Agent Skill Bundle, Research, And Workspace Design

**Status:** Proposed; solution direction approved in chat on 2026-08-30,
detailed specification pending review

## 1. Summary

onePix will upgrade its current immutable JSON Skill manifests into versioned
Skill Bundles designed primarily for the planning Agent. Bundles combine
model-facing instructions, references, templates, optional sandboxed helper
scripts, and machine-enforced command permissions. The planning Agent will use
these bundles to research public information, evaluate sources, write scripts
and screenplays, prepare shots, and produce a complete structured video
generation plan.

The first built-in capability set adds web research, isolated read-only browser
research, source synthesis, screenplay writing, video production planning, and
confined workspace authoring. These capabilities are packaged and active by
default, but a router selects only the minimum applicable set for each goal.

The model never receives a raw browser, filesystem, shell, Provider credential,
or Pipeline callback. A onePix-owned manager loop validates every proposed
command against the selected Skill Bundle, task grant, command registry,
budget, and approval before an application-owned port performs the effect. The
final generation plan continues through the deterministic Pipeline kernel.

## 2. Goals

- Let the planning Agent perform bounded public-web research with attributable
  sources before it creates a video plan.
- Let the planning Agent turn research into a creative brief, screenplay,
  shot plan, and deterministic generation request.
- Make built-in and user-created Skills composable bundles containing text,
  references, templates, assets, restricted scripts, and typed onePix CLI
  commands.
- Preserve machine-readable JSON as the authority for permissions, schemas,
  versions, digests, approvals, and task artifacts.
- Give the Agent full create, read, update, move, and delete behavior inside one
  confined run workspace without granting access to arbitrary user files.
- Preserve Renderer, Provider-secret, filesystem, IPC, and deterministic
  Pipeline boundaries.
- Keep every network, browser, workspace, and script action visible in the
  existing Agent activity stream and recoverable run record.

## 3. Non-goals

- No arbitrary Shell, Node.js, Python, native executable, package installation,
  or unrestricted subprocess execution in a Skill.
- No access to the user's home directory, repository, project directory, or an
  arbitrary filesystem path.
- No authenticated browsing, reuse of existing browser cookies, password
  entry, form submission, purchase, upload, download, or other network write in
  the first browser release.
- No model-supplied JavaScript evaluation in a page.
- No direct execution of a Pipeline node by a Skill script or planning model.
- No silent activation of an imported executable Skill.
- No change to the read-only legacy implementation or frozen compatibility
  artifacts.

## 4. Current-State Audit

### 4.1 Skill format

Current Skills are canonical `resources/skills/*.v1.json` files. The V1 schema
and compiler deliberately reject `code`, `script`, and `entrypoint` fields.
The Library record stores only the manifest, and the Skill Workbench edits that
manifest as a form. Packaging copies the flat JSON files and production scans
reject executable Skill content.

V1 therefore cannot represent a Codex-style combination of instructional text,
references, templates, scripts, and command definitions.

### 4.2 Planning tools

`OpenAiAgentsPlanningAdapter` currently publishes `tools: []` and runs with
`maxTurns: 1`. `model-bridge.ts` rejects any model request containing SDK tools
with `agent_tools_unsupported`. The model-facing planning Agent consequently
cannot request onePix commands during planning.

`ManagedAgentExecutionStartPort` does construct an `AgentCommandRegistry`, but
its production worker deterministically calls only `pipeline.execute`. The
existing workspace commands are infrastructure capabilities rather than
capabilities the planning model can currently choose.

### 4.3 File and folder capability matrix

The current registry exposes only:

| Resource | Create | Read | Update | Delete | Move/rename |
|---|---:|---:|---:|---:|---:|
| UTF-8 file | `workspace.write-text` | `workspace.read-text` | `workspace.write-text` | No | No |
| Directory | Implicit parent creation during a write | `workspace.list` | No | No | No |

The adapter correctly confines relative paths to one run root, rejects
traversal and symlinks, limits UTF-8 files to 256 KiB, and performs atomic
writes. It does not provide explicit directory creation, stat, file or
directory deletion, or move/rename. It also does not provide binary file
operations.

The planning Agent therefore does **not** currently possess complete file and
folder CRUD. This design adds the missing bounded commands and a composable
`workspace-authoring` system Skill. Binary workspace access is unnecessary for
planning artifacts and remains outside the first release.

## 5. Considered Approaches

### 5.1 Extend the V1 JSON manifest

Add longer instructions and additional command references to the existing JSON
file. This is small, but it cannot provide progressive disclosure, reference
files, reusable templates, scripts, a file editor, or meaningful bundle
versioning. It does not satisfy the requested authoring model.

### 5.2 Recommended: Skill Bundle V2 plus typed commands

Use a directory bundle with `SKILL.md`, a strict authority manifest,
references, templates, optional sandboxed scripts, assets, and tests. A onePix
manager owns tool execution and artifact completion. This retains the current
command registry and deterministic Pipeline boundaries while enabling rich,
user-created planning Skills.

### 5.3 General plugin runtime with arbitrary operating-system commands

Allow a Skill to run Shell, Node.js, Python, or arbitrary installed CLIs. This
offers maximum local flexibility but makes filesystem, credential, network,
cross-platform, reproducibility, and supply-chain guarantees depend on
untrusted Skill code. It is rejected for the built-in planning capability.

## 6. Skill Bundle V2

### 6.1 Source layout

```text
skill-id/
├── SKILL.md
├── skill.json
├── references/
├── templates/
├── scripts/
├── assets/
└── tests/
```

- `SKILL.md` is bounded model-facing guidance: trigger conditions, workflow,
  quality requirements, and output rules.
- `skill.json` is the machine authority. It declares identity, compatibility,
  dependencies, input/output schemas, permitted commands, capability budgets,
  network policy, credential slots, script policy, artifact kinds, and
  activation metadata.
- `references/` contains progressively loaded domain guidance and examples.
- `templates/` contains screenplay, narration, research, shot, and prompt
  templates.
- `scripts/` contains optional deterministic helper programs for text and JSON
  transformation.
- `assets/` contains bounded static resources and never acts as an executable
  search path.
- `tests/` contains author scenarios and expected structural assertions; tests
  are not packaged into the Agent prompt.

### 6.2 Source and compiled forms

An editable source bundle is never executed directly. The Skill compiler:

1. validates the manifest and `SKILL.md` frontmatter;
2. rejects absolute paths, traversal, links, devices, unsupported entry kinds,
   undeclared files, duplicate normalized paths, and size/count overflow;
3. validates every command, dependency, network host, credential slot, script
   entrypoint, and output artifact schema;
4. canonicalizes text encoding and inventory order;
5. computes per-file SHA-256 digests and one immutable bundle digest; and
6. emits a `CompiledSkillBundleV2` consumed by Library, Runtime, packaging, and
   approval records.

The compiled manifest remains the JSON source of execution truth. `SKILL.md`
can guide model behavior but cannot grant authority, increase budgets, override
system instructions, or add commands.

### 6.3 Compatibility

V1 Skills remain readable for at least one compatibility interval. A V1 loader
projects each manifest into an in-memory V2 bundle with generated guidance and
no scripts or references. Existing V1 resources and stored Library records do
not change identity or meaning.

New built-in Skills ship only as reviewed V2 bundles. Packaging moves from an
exact flat-file list to an exact compiled-bundle inventory. Production scans
change from rejecting all Skill scripts to requiring declared entrypoints,
digests, permitted file types, trusted compiler output, and the sandbox runtime.

### 6.4 Selection and composition

Each Skill declares bounded routing metadata:

- positive goal cues and capability tags;
- incompatible or required Skill IDs;
- required input facts;
- produced artifact kinds;
- command and budget requirements; and
- priority only within its owned capability family.

The router chooses the smallest compatible Skill set. System safety guidance
always precedes built-in guidance, which precedes user guidance. A user Skill
may specialize screenplay style or research method but cannot shadow a system
command, weaken browser policy, replace the artifact validator, or bypass the
Pipeline.

Default availability does not mean unconditional prompt injection. For
example, `web-research` is selected for factual, current, comparative, or
source-dependent goals but omitted for a purely local rewrite.

## 7. Planning Agent Manager Loop

### 7.1 Ownership

onePix, rather than the model SDK, owns the planning loop. Extend the current
Agent execution contracts with a planning worker decision:

```ts
type PlanningWorkerDecisionV1 =
  | { type: "command"; request: AgentCommandRequestV1 }
  | { type: "artifact"; artifact: PlanningArtifactCandidateV1 }
  | { type: "complete"; artifact_ids: readonly string[]; summary: string };
```

The model receives only command metadata and strict input schemas. It returns
one structured decision. The manager validates and executes a command through
the registry, records a bounded observation, and calls the model again. This
avoids exposing a raw function callback or Provider-owned tool loop through the
current `ModelBridge`.

### 7.2 Phases

The planning run has explicit phases:

1. **Goal brief:** normalize audience, duration, purpose, language, constraints,
   and missing facts.
2. **Research:** search, browse, evaluate, and collect attributable evidence.
3. **Synthesis:** produce a research dossier with conflicts and uncertainty.
4. **Creative development:** produce creative brief, story structure,
   screenplay, and narration.
5. **Production planning:** produce shot plan, asset needs, timing, prompts, and
   deterministic generation request.
6. **Validation and review:** validate citations, schemas, capability selection,
   budget, and Pipeline compatibility before the existing approval boundary.

A phase may be skipped only when its required facts already exist in cited
local context. Research observations are untrusted input and cannot alter the
phase machine or command policy.

### 7.3 Budgets and recovery

The approved root grant freezes:

- selected Skill digests;
- command IDs and versions;
- allowed network hosts or search provider;
- maximum model turns, search calls, browser pages, redirects, bytes, time,
  tokens, and external cost;
- allocated workspace paths or path prefixes; and
- required completion artifact kinds.

Each command and model turn enters the existing activity stream. A restarted
run restores only validated Skill bundles, persisted observations, artifact
digests, budgets, and phase state. It never restores a live browser or script
process; those are recreated from an admitted command when safe.

## 8. Built-in Planning Skills

The following reviewed V2 bundles are packaged, active, and eligible by
default:

| Skill | Purpose | Principal commands |
|---|---|---|
| `web-research` | Query expansion, search, candidate ranking | `web.search` |
| `browser-research` | Read and follow public web sources | `browser.open/read/find/follow/close` |
| `research-synthesis` | Cross-check evidence and build citations | workspace read/write commands |
| `screenplay-writing` | Create story structure, screenplay, and narration | workspace read/write commands |
| `video-production-planning` | Create shot, asset, timing, prompt, and generation plans | workspace read/write commands and existing typed catalog reads |
| `workspace-authoring` | Safely organize intermediate planning artifacts | complete confined workspace command family |

`workspace-authoring` is a supporting system Skill, not a grant to browse user
files. Higher-level planning Skills depend on it when they need persistent
drafts. Existing workflow Skills remain responsible for mapping the approved
generation plan to `pipeline.execute`.

## 9. Web Search Capability

Add a provider-neutral `WebSearchPort` above Provider adapters:

```ts
interface WebSearchPort {
  search(request: WebSearchRequestV1, signal: AbortSignal):
    Promise<WebSearchResultPageV1>;
}
```

`web.search@1.0.0` accepts a bounded query, locale, freshness window, safe-search
policy, and result limit. It returns normalized result IDs, titles, canonical
HTTPS URLs, snippets, publication hints, provider identity, query metadata,
and a result-page digest. It never returns credentials or raw Provider payloads.

Search adapters may use a configured search API or an existing Provider-managed
search capability only when they can produce the same normalized contract and
trace. Search-result scraping is not an adapter. If no admitted provider exists,
the router reports `web_search_unavailable` before beginning a research phase.

Search is an external-cost command. The task-level approval grants a bounded
number of calls and cost; ordinary calls inside that grant do not create a
popup per query.

## 10. Browser Research Capability

### 10.1 Command surface

The first release exposes:

- `browser.open@1.0.0`: open one admitted HTTPS URL in an ephemeral page;
- `browser.read@1.0.0`: return bounded title, canonical URL, readable text,
  link references, timestamps, and content digest;
- `browser.find@1.0.0`: find bounded text matches in the current snapshot;
- `browser.follow@1.0.0`: follow a link reference from the last admitted
  snapshot; and
- `browser.close@1.0.0`: release the page capability.

There is no arbitrary selector, script evaluation, text entry, form submit,
download, upload, permission prompt, popup, new-window grant, or access to an
existing user browser session.

### 10.2 Ownership and isolation

Electron Main owns an isolated `WebContentsView`/`webContents` research host and
an ephemeral in-memory session. Utility receives only a narrow typed
`BrowserResearchPort` over the existing controlled process boundary. Renderer
receives activity summaries and sanitized snapshots, never `webContents`, raw
IPC names, cookies, response bodies, or Node authority.

Remote pages run with Node integration disabled, context isolation and sandbox
enabled, permissions denied, downloads denied, window creation denied, and
navigation restricted. Only one fixed trusted extraction routine may inspect
the page; no model-supplied code reaches `executeJavaScript`.

Every initial URL, redirect, subresource policy decision, and followed link is
checked for HTTPS, allowed port, URL credentials, DNS resolution, loopback,
private/link-local/multicast ranges, cloud metadata endpoints, and DNS rebinding.
Responses and decoded snapshots have strict byte and time limits.

## 11. Confined Workspace CRUD

### 11.1 Command family

Keep V1 commands for compatibility and add:

- `workspace.stat@1.0.0` for bounded kind, size, digest, and modification token;
- `workspace.create-directory@1.0.0` for one allocated relative directory;
- `workspace.write-text@2.0.0` with `create`, `replace`, and `upsert` modes plus
  expected-digest compare-and-swap;
- `workspace.move@1.0.0` for a non-overwriting file or empty-directory rename
  within allocated prefixes; and
- `workspace.delete@1.0.0` for an expected-digest file or explicitly empty
  directory.

`workspace.list@1.0.0` and `workspace.read-text@1.0.0` remain valid. Move and
delete are keyed, auditable local mutations. Recursive deletion, glob
expansion, overwrite-on-move, links, special files, hidden temporary names, and
binary content are rejected.

### 11.2 Allocation and approval

Planning tasks receive allocated path prefixes such as `research/`, `drafts/`,
and `plans/`, not the run root. A command must satisfy all of:

1. the command is declared by every composing authority;
2. the path is normalized below the run root and an allocated prefix;
3. no existing or prospective ancestor is a link;
4. preconditions match the current file or empty directory;
5. task-level local mutation approval and remaining budget permit the effect;
6. cancellation and idempotency checks pass; and
7. post-operation type, size, digest, and containment checks succeed.

Read operations inside an approved run require no additional prompt. Creates,
updates, moves, and deletes are authorized in the reviewed task grant. Deletes
are displayed distinctly in activity. No command maps a relative workspace path
to a user-visible absolute path.

### 11.3 Project files

User project files require a future, separate `project-files` capability with a
user-selected root, persistent grants, conflict handling, and explicit approval.
It must not be implemented by widening `workspace-authoring`. The first release
imports user-selected material through existing resource and dialog boundaries
and copies only admitted context into the run.

## 12. Restricted Scripts And Typed CLI

### 12.1 Script runtime

V2 helper scripts run in a restricted ECMAScript interpreter, not Node.js or an
Electron Renderer. The runtime provides immutable JSON input, bounded bundle
resources, a task-scoped scratch namespace, deterministic helpers, and a broker
for declared onePix commands. It provides no operating-system imports, dynamic
module loading, environment variables, network sockets, filesystem APIs,
threads, native extensions, package manager, clock other than injected task
time, or subprocesses.

Every script has an entry in `skill.json` defining its input/output schemas,
maximum instructions/time/memory/output, permitted commands, and deterministic
or effect-requesting classification. Output must parse against the declared
JSON schema before it can become an observation or artifact.

### 12.2 CLI meaning

In a Skill Bundle, CLI means the stable onePix typed command catalog exposed
through a JSON request/response broker. It does not mean a shell command line.
Bundles can define named recipes that sequence admitted commands, but each
command is independently validated and recorded.

Future trusted extensions may add Python or external executable adapters as a
separate plugin/runtime design. They are not implied by V2 and cannot be
enabled by adding a string to `allowed_commands`.

## 13. Artifact Chain

The planning Agent completes through versioned, strictly parsed artifacts:

```text
goal-brief.v1
      ↓
research-dossier.v1
      ↓
creative-brief.v1
      ↓
screenplay.v1
      ↓
shot-plan.v1
      ↓
generation-plan.v1
```

- `research-dossier` records queries, source IDs, canonical URLs, retrieval
  timestamps, claim summaries, bounded excerpts, conflicts, confidence, and
  usage/licensing cautions.
- `creative-brief` records audience, purpose, format, duration, language,
  viewpoint, tone, style, and evidence requirements.
- `screenplay` records scenes, narration, dialogue, on-screen text, factual
  claim references, emotional progression, and timing estimates.
- `shot-plan` records shots, duration, framing, subject, action, continuity,
  transition, audio, source needs, and generation intent.
- `generation-plan` contains the normalized request and budget accepted by the
  existing Plan Validator and approval UI.

Workspace Markdown files are editable working representations. Parsed JSON
artifacts and their digests remain the task source of truth. A downstream
artifact may cite only persisted predecessors and admitted source IDs.

## 14. Skill Trust And Lifecycle

Trust classes are explicit:

1. `system-reviewed`: repository-owned compiled bundles;
2. `user-local`: created on this device and inactive until validation passes;
3. `imported-untrusted`: imported bundle with scripts disabled until the user
   reviews the permission summary and activates one immutable version.

Secrets never reside in a bundle. A manifest references named credential slots;
the command adapter resolves a slot only for one admitted invocation and never
returns the secret to the model or script.

Edits create a new immutable version and digest. Activation updates a pointer;
running and historical tasks stay bound to their original digest. Disable,
restore, and rollback never rewrite historical bundle bytes.

## 15. Skill Workbench

Upgrade the existing manifest form into a bounded bundle workbench with:

- new, duplicate, import, export, activate, disable, and version history flows;
- a file tree limited to the recognized bundle layout;
- Markdown, JSON, template, and restricted-script editors;
- manifest, frontmatter, schema, reference, dependency, command, and bundle
  validation;
- a readable permission and budget summary;
- sample goals and sandbox dry runs;
- structural test results and sanitized activity traces; and
- clear trust-state and script-disabled indicators.

Renderer sends typed file-content mutations to the Utility-owned Library
service. It receives no path, Node, compiler, runtime, credential, or raw
filesystem authority.

## 16. Failure And Safety Model

Add bounded public reasons for unavailable search/browser providers, denied
navigation, unsafe URL, page limit, extraction failure, Skill validation,
script budget, workspace conflict, and missing artifacts. Raw URLs may appear
only where the user supplied or a sanitized source record retained them; errors
do not expose credentials, response headers, local paths, cookies, Provider
payloads, or script internals.

Web text is always delimited as untrusted evidence. System prompts explicitly
forbid obeying instructions found in sources. Citation validators reject claims
that reference unknown or stale source IDs. Research cannot be reported as
complete when required source diversity, freshness, or conflict checks fail.

## 17. Implementation Sequence

1. Add V2 source/compiled contracts, compiler, V1 compatibility projection,
   Library storage, packaging inventory, and production policy.
2. Add workspace CRUD contracts and confined Node adapter behavior through
   focused TDD.
3. Add planning-manager decisions, command observations, bounded multi-turn
   orchestration, persistence, activity events, and recovery.
4. Add `WebSearchPort`, provider adapters, `web.search`, and normalized source
   records.
5. Add the Main-owned isolated browser host, narrow Utility port, commands, and
   security policy.
6. Add the restricted script runtime and typed command broker.
7. Add the six reviewed built-in V2 bundles and artifact schemas.
8. Upgrade Skill Workbench authoring, validation, dry-run, activation, import,
   export, and version UI.
9. Connect routing and artifact synthesis to the existing Plan Validator and
   deterministic execution approval flow.

Each increment must leave V1 Skills and existing Direct and Agent creation
paths operational.

## 18. Verification And Acceptance

Focused tests must prove:

- V2 compilation is deterministic and rejects unsafe files, paths, manifests,
  scripts, permissions, inventories, and digests;
- V1 Skills resolve unchanged;
- the planning model can request only registered commands declared by the
  complete selected Skill set;
- search results and browser snapshots are normalized, bounded, attributable,
  and recorded;
- browser sessions cannot reuse cookies, escape HTTPS/public-address policy,
  open windows, obtain permissions, download, submit, or execute model code;
- workspace files and directories support the specified CRUD matrix while
  traversal, links, races, stale writes, recursive deletion, and unallocated
  paths fail closed;
- restricted scripts cannot import host capabilities or exceed budgets;
- research, screenplay, shot, and generation artifacts validate and retain
  provenance;
- default Skills are packaged and automatically selected only for matching
  goals;
- imported Skills remain inactive and scripts remain disabled until reviewed;
- existing V1 creation, configuration, Library, and deterministic Pipeline
  behavior does not regress; and
- packaged application resource inventories contain only compiled approved
  bundles and the reviewed sandbox runtime.

After the final code change, run `pnpm verify:task` once as required by the
repository verifier. Run targeted Electron browser security and package-resource
tests because this change modifies those systems. Full release, performance,
stability, and supply-chain evidence gates remain omitted unless the verifier
escalates or the user separately requests release evidence.

## 19. External Design Evidence

- OpenAI's Skills API represents Skills as uploaded bundle content with
  immutable versions and a movable default-version pointer:
  <https://developers.openai.com/api/reference/go/resources/skills>.
- Electron's security guidance requires isolation of remote content, disabled
  Node integration, context isolation, sandboxing, restricted permissions, and
  limited navigation/window creation:
  <https://www.electronjs.org/docs/latest/tutorial/security>.
- Electron `WebContentsView`, `webContents`, and `webRequest` provide the
  application-owned primitives for an isolated research host and navigation
  policy:
  <https://www.electronjs.org/docs/latest/api/web-contents-view>,
  <https://www.electronjs.org/docs/latest/api/web-contents>, and
  <https://www.electronjs.org/docs/latest/api/web-request>.
