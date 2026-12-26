# Agent creation and resources

onePix preserves manual one-click creation and the existing plan-review-approve
path, and adds interactive creation within the current forms, conversation and
preview surfaces. Desktop Utility and the delivered CLI use the same
`@onepix/node-engine` host, creation services, JSON stores, resource owners and
deterministic media kernel. Agent decisions are admitted above that kernel.

## Creation policies and work

| Policy | User interaction | Execution boundary |
| --- | --- | --- |
| Direct | Submit an outcome and receive completed work, with no mandatory plan or stage review | Execute within the admitted request and finite allowance |
| Plan review | Review or revise a concrete saved plan, then approve that exact revision and bundle | Run the approved scope continuously without adding mandatory stage confirmations |
| Interactive | Review previews and give repeated feedback at the stages selected by the review policy | Confirm the current task/document/review identity before advancing a required review |

Manual parameters and Agent direct are distinct entrances with the same media
owners. Shared versioned work documents retain the brief, script, shots,
timeline, artifacts, source links and selected resource pins. Feedback, edits,
undo/redo and continuation use expected revisions. A permitted policy change
preserves existing work, artifacts and receipts; it does not manufacture a
confirmation or automatically create a new video.

Ordinary conversation can perform authorized resource, file and research
maintenance during a waiting script review, at a matching current rough-cut
review, and after completion. It retains the current work/review and sends the
actual tool result into the next model turn. Stage confirmation and feedback
remain guarded by the current task/document/review and selected run; policy,
composition edits and other settings retain their own activity guards.

## Shared architecture

![onePix architecture. Desktop Utility and the local CLI share project and task services. Knowledge and creation Skills inform Agent orchestration. Authorized assets and versioned styles feed the deterministic pipeline. Model adapters, isolated rendering, FFmpeg and local persistence support both entry points.](images/onepix-cli-architecture-color.png)

The desktop UI sends typed requests through preload to Desktop Utility. A
third-party Agent invokes the local compiled CLI through its Skill and can
run production with the desktop window closed. Both entry points assemble
the same `@onepix/node-engine`, task services, resource owners and deterministic
media kernel. The CLI and desktop share a native worker for rendering templates
and transparent text planes. FFmpeg composites these images on the timeline.
Rendering needs no browser executable or display server.

The CLI installation binds to the desktop user's `.onepix` data root. The two
entry points read and write the same project bindings, task records, work
documents, revisions and artifact references. Use the same data root to open
a CLI-created task in the desktop UI and continue with the existing task state.

Project and task services own request admission and task state, including
review. One-click jobs submit typed pipeline inputs. Agent jobs retrieve task
context, plan and call registered tools, then hand authorized production
requests to the same media kernel. onePix creation Skills guide that
orchestration. The external CLI Skill supplies invocation instructions for the
third-party Agent. Scoped source references can add media to the Agent's
task context or supply input directly to a pipeline. A task binds its selected
style revisions for the run. Art and shot styles can guide supported visual
generation, and layout and brand styles govern local rendering and composition.
[Style execution and versioning](style-system.md)

The runtime adapters resolve model calls with locally held credentials,
render templates in a dedicated native worker, and call FFmpeg for media
processing and composition. Local persistence records task state and stores
verified outputs in the associated workspace.

Domain, application, pipeline, model-port and Agent contracts do not depend on
Electron, React, provider SDKs or concrete storage. Renderer uses typed preload
ports and cannot access Node, arbitrary IPC, Provider secrets, unrestricted
files or FFmpeg. Host adapters supply those services to the shared Node engine;
models receive bounded capabilities and results rather than host authority.
JSON task artifacts remain the source of truth.

A bounded manager/worker command graph is an execution mechanism for admitted
plans, rather than a mandatory review entrance for every creation or ordinary
message. Pipeline internals become commands only through a stable schema and
an owned application port. Capability and resource catalogs are versioned,
filtered and paginated; their counts are not a product contract.

## Resource roles

| Resource | Purpose | Publication and use |
| --- | --- | --- |
| Style | Presentation and supported per-shot authoring recipes | Validate the current style/recipe, then resolve the exact selected resource revision |
| Knowledge | Source evidence, reusable project guidance and reviewed lessons | Validate the source-backed resource and retain provenance with its content |
| Creation Skill | A bounded method with declared capabilities | Compile and validate, then obtain the required execution/judgement evidence before publication |
| Media assets | Authorized images, audio and video from the project workspace or managed asset library | Bind the selected source to the task scope and verify the reference before use |

Existing Styles, Knowledge and Skill settings entries share the same
owners as Agent commands. Authorized conversation can read full paginated
content, create and update custom resources, manage clone/trash/restore and
select defaults through the current typed lifecycle. A candidate, a validated
published resource, an enabled default and a resource actually used by a work
are distinct states. Publication and enablement still require the corresponding
validation and authority; a model saying that validation succeeded is not proof.

System resources are read-only. Built-in Skill visibility does not imply
protected execution is enabled: its immutable package reference needs the
required original protected trial proof. Skills do not carry arbitrary scripts,
entrypoints or new permissions. Project/global scopes, revision conflicts and
historical selected pins remain enforced. A later default affects eligible new
work without rewriting an already confirmed document. History can derive a
typed creation preset from a similar task; it is not another mutable template
resource authority.

## Versioned authority and budgets

Every effect binds the original task/work, user message or approved plan,
request digest, model decision, continuation, operation and receipt. Host
admission validates the latest permitted intent and owner before dispatch and
again at commit. Conversation journals persist before effects. Nested tools and
auxiliary Skill execution/judgement share their original cumulative parent
allowance; adding a message or restarting does not replenish it.

Current v2 active-time policy records original dispatch reservations. A
workspace action's fixed deadline derives from its unique original
`execution.time.reserve` timestamp and reserved duration, matched against its
call/tool/continuation/accounting and recorded policy. It is not a new
`now + timeout` grant. Execution and commit require a still-valid unsettled
reservation; lookup may read the original settled or retained record without
reserving or dispatching a new effect. Existing records without that v2 policy
keep their recorded deadline semantics. Waiting for a stage review pauses active
execution accounting; resuming starts the next interval without charging the
review wait.

UNKNOWN outcomes retain their original operation identity and reserved charge.
Recovery performs original lookup/reconciliation only, with no duplicate
submission, new allowance or invented successful terminal. Original model,
Provider snapshot, resource selection, root identity and receipt bindings stay
attached to the task. Explicit cancellation is a separate authorized action.

For video revisions, the model can bind a narration or music clip using a
source handle from the current work or an audio attachment materialized for
the current scope. The host resolves the exact artifact and revision, applies
the timing and gain, and checks protected tracks. Formal plans inherit the
request's budget, capability limits, constraints, pipeline and intended outputs.
The host validates the resulting plan and reports the affected shot and field
when a native continuity requirement is missing.

The conversation groups observations of the same original operation into one
status card. Expanding the card shows its observations. Opening a task can
also settle an original composition whose final checkpoint and published media
survived an interruption. The host checks task ownership, the current work
revision, cancellation, the receipt and the media before adopting that export.
Series tasks show available episode videos and the last recorded count of
retained motion shots.

## Production assistants

The creation runner exposes the same authorized operations to an Agent task from the desktop composer or CLI. These commands run through the existing decision, reservation and observation journal. A Skill does not receive code execution or delegation grants.

- `creation.review.delegate` assigns 1–5 distinct read-only specialists to research, asset selection, writing, direction, camera, design, editing, sound, continuity, feasibility, quality or recovery. Use `question` for the common brief and optional `assignments` for individual tasks and narrower read access. `parallelism` defaults to 2 and accepts 1–3. Optional `cross_review` adds one peer round if at least two specialists submit advice.
- `creation.asset.analyze` can compare candidate videos within a shared frame allowance. Audio intervals can expose caption and signal mismatches. Unobserved frames, perceived voice similarity and lip sync remain outside this evidence.
- On macOS `creation.compute` uses DSH local subprocesses and a deny-by-default Seatbelt profile for short inline calculations. It is available in an unchanged auto-review or full-access session. Refuse unavailable interpreters or sandboxing. There is no fallback to a normal terminal.
- With session search enabled, the project reader uses DSH event filters on existing validated user messages for explicit project settings and removals. It checks the project and preference again before projecting the most recent values with provenance. These hints are independent of the model's rolling summary. They grant no authority or media locks.

See [CLI examples and limits](../skills/onepix-cli-dev/references/requests.md#production-assistance-inside-agent-tasks).

### Specialist sessions and feedback

DSH creates an in-process child session for each role. Its native tool runtime dispatches approved reads and limits concurrent work. The child gets the task's pinned text model and excerpts chosen by onePix for that role. A researcher can compare observed sources, and an editor can read the current findings and measurements. Neither can call a browser, open arbitrary files, modify media or delegate further. A director, cinematographer or screenwriter receives the matching creative skill from the current task's applied pages or DSH discovery of an eligible active revision within the user's selections and current stage. Verify usage in the role's `skill` field.

Each successful first-round specialist can send its public opinion to the others through DSH's `sendMessage`. The second round uses the same child session, the same evidence and the delivered opinions. It does not re-read tools. The main Agent weighs the advice and explains what it used. Changes still go through the existing approval, locking and execution paths.

Budget one shared text call per role per requested round and at least one more for the main Agent to continue. Each call is reserved before dispatch. On recovery, retain recorded advice and never repeat a reserved request. The tool returns `reviews` and, when requested, `cross_reviews`. Check `unavailable_roles` and `unavailable_cross_reviews` for gaps. If no first-round advice survives, the operation fails.

In the conversation, expand **Agent collaboration** for each task and opinion. The **Trace** dialog filters activity by agent and excludes assignment, advice and source text from copied reports. CLI clients use `tasks`, then `inspect`. Match `value.trace.collaborations[].action_event_id` to `value.conversation[].creation.action_event_id` and read `payload.collaboration`. The same session can receive a `feedback` message beginning with `@role#action_event_id` and a question for a successful specialist. This starts a fresh read-only follow-up with earlier answers linked by `reply_to`. Send plain feedback for the main Agent. See [requests and examples](../skills/onepix-cli-dev/references/requests.md#agent-collaboration).

## Files and research

The model chooses a useful operation; workspace/resource owners decide whether
it is permitted. Typed workspace operations cover list/stat/search/read,
write/patch/mkdir, copy/move, trash/restore, import and export. Grants constrain
registered roots, native root identity, readable/writable/protected prefixes,
operations, deadlines and byte/operation limits. Paths are normalized; traversal,
absolute paths, symlinks, devices and unallocated writes are refused. Text
commands are bounded UTF-8 operations, with expected digests for mutation and
original byte/digest receipts. Media uses task artifact/publication owners.

Registered `web.search` and browser owners can search, open/read/follow or click
sanitized observations, capture screenshots, import permitted downloads and
close a task-scoped page. Collected bytes become task resources and scoped
workspace imports with SHA, source URL and rights/provenance status. A failed
expected digest is a typed failure fed to the following model; it does not turn
an unverified import into success. Collected provenance and a source URL actually
shown in the final conversation reply are separate facts.

The desktop CLI supports journal-bound `web.search` and `web.fetch` grants on Agent creation and new intents in the default profile. Standalone Node uses no desktop search credentials. The DSH fetch service uses a public HTTPS provider with IP pinning and metered transfers. Browser actions require the desktop research host. See [search authorization](../skills/onepix-cli-dev/references/requests.md#authorized-research-in-a-creation-task).

Users configure connector credentials in Settings → Search services. Renderer
cannot read them back; they do not enter Skill text or model context. Research
uses admitted connector/browser capabilities and bounded source observations,
not a Provider's implicit managed browser. Arbitrary downloads, non-public
network destinations, popups, permissions and Node access remain denied.
Permitted downloads go through the registered import owner and its validation.
When authentication is required, the user alone enters credentials in the
isolated visible research page. Ephemeral authenticated state is cleared on
close/cancellation and is not restored across an app or Utility restart.

## Completion and recovery

A model's completion reply is not sufficient media evidence. The original
kernel, resource and publication owners validate actual outputs and receipts;
preview/output references retain task, artifact and digest identity. Material
request dimensions respect the admitted Provider capability separately from the
final video output dimensions. Supported per-shot recipes are prepared into the
draft before its review; final production preserves that reviewed document and
its locks instead of silently replacing it with later defaults.

Current recovery restores the original task, checkpoint, request, Provider
snapshot and receipt owner. A successful intermediate media receipt plus a
nonterminal checkpoint is distinct from reopening a completed video. Accepted
work and native children are joined at their original close boundary; an early
exit or a missing callback cannot be relabelled as successful drain. Corrupt,
unknown or incompatible local records and user source/media are preserved;
startup does not replace them with fabricated empty success.

## Delivered CLI

The repository entry uses the shared host through strict current creation
command schemas. Validation reads a bounded request without host effects:

```bash
pnpm agent:cli validate create path/to/create-request.json
pnpm agent:cli validate inspect path/to/inspect-request.json
```

`create` wraps `{ "kind": "agent" | "manual", "request": ... }`; the inner
request is the current typed creation contract. `approve` additionally binds
`expected_plan_id` and `expected_bundle_digest`. Other requests use their current
command-specific schema and expected revisions, not the obsolete
`AgentRunRequestV1` CLI shape.

With an explicitly configured installation, actual commands execute through
current services:

```bash
pnpm agent:cli --host path/to/installation.json capabilities
pnpm agent:cli --host path/to/installation.json inspect path/to/inspect-request.json
```

Supported names include `projects`, `tasks`, `files`, `file-reference`,
`production-catalog`, `preflight`, `status`, `artifacts`, `artifact-preview`,
`start`, `inspect`, `create`, `update`, `new-intent`, `generate`, `approve`,
`reject`, `register-root`, `resources`, `resource-read`, `resource-resolve`,
`export`, `feedback`, `continue`, `resume`, `edit`, `undo`, `redo`,
`confirm-review`, `select-policy`, and `cancel`. `capabilities` accepts an optional paginated request
with `schema_version: 1`, `cursor` and `limit` (1–100). Resource reads are paged;
resolve still enforces current resource validity.

The CLI also manages the asset, knowledge and skill libraries without a task.
See the [library request reference](../skills/onepix-cli-dev/references/requests.md#libraries).
The desktop event adapter and CLI share `DesktopTaskResourceService`, including the
user's workspace checks, typed resource owners, validation and material lifecycle.
Keep non-Settings UI features and CLI operations in sync. Update the request
reference, command schemas and [library parity tests](../packages/agent-execution/test/cli-library-parity.test.ts)
when adding a library action. File selectors become explicit paths and a material
folder is represented by the exact publication manifest and verified file reads.

The versioned installation specifies absolute `onePixRoot`, `resourcesRoot`,
`nativeFsGuardResourcesRoot`, `repositoryRoot`, `documentRuntimeRoot` and
`executionMode`. The verified document runtime includes the style worker and
native canvas binding. Build it for the target platform. A missing asset or bad
digest makes `host.render` unavailable. Rebuild or reinstall the matching
runtime when this check fails.
Host options precede the command. The packaged and development
desktop CLI use the existing encrypted provider store for the desktop user's
data root. Provider authentication is resolved inside onePix. For the standalone
Node runtime or a separate data root, optional `--credential-fd` accepts an
inherited descriptor for ephemeral, purpose/profile/snapshot-bound credentials.
Use an authorized Agent task in the desktop CLI or UI for search. Interactive
browser research and downloads use the desktop UI.

| Status | Exit code |
| --- | --- |
| Ready / completed | 0 |
| Awaiting exact plan approval | 10 |
| Awaiting stage review | 11 |
| Pending | 12 |
| Unknown / interrupted observation or incomplete drain | 13 |
| Invalid request / conflict / unavailable / failed | 2 / 3 / 4 / 5 |

Without `--host`, execution reports unavailable, including `capabilities`.
Validation remains available. Unknown is an observation outcome, not permission
to redispatch the original operation. See the
[current CLI schemas](../packages/agent-execution/src/cli.ts) and
[standalone installation contract](../packages/node-engine/src/standalone.ts).

## Third-party Agent Skill

Open **Settings → CLI Skill** in the onePix client that should run production.
Choose **Install** to select from detected local Agents that support one-click
installation. Use **Download** to save a ZIP for manual installation. The ZIP contains a standard
Skill folder with `SKILL.md`, request examples, a launcher, and `runtime.json`
with the local executable and data root.

| onePix client | Skill name | CLI invoked |
| --- | --- | --- |
| Installed application | `onepix-cli` | CLI in the local installed onePix application |
| Development client | `onepix-cli-dev` | CLI in the locally compiled desktop build from the current checkout |

Both versions run on the onePix machine under the same user account as the
desktop app. The Agent needs local shell access and Node.js for the launcher.
Install or export the Skill again from **Settings → CLI Skill** if the app
location, development checkout or machine changes.

The installer targets user-level Skills for [Codex](https://learn.chatgpt.com/docs/build-skills#where-codex-loads-local-skills),
[Claude Code](https://code.claude.com/docs/en/skills), [Cursor](https://cursor.com/docs/skills),
[Gemini CLI](https://geminicli.com/docs/cli/using-agent-skills/), existing Windsurf installations,
[千问办公](https://docs.qwenwork.cn/features/skills), [Qwen Code](https://platform.qianwenai.com/docs/developer-guides/clients-and-developer-tools/qwen-code),
[WorkBuddy](https://lbs.qq.com/article?id=1274), [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/skills.md),
and [OpenCode](https://opencode.ai/docs/skills/#discovery). For [豆包工作](https://www.doubao.com/work/docs/zh-cn/articles/081010973544-skills),
extract the ZIP and import the Skill folder from the Agent's Skills panel.

### Development from source

On a fresh checkout, follow the source development requirements and build the
desktop CLI before running the development launcher. [Source development requirements](../README.md#源码开发环境)

```bash
pnpm install --frozen-lockfile
pnpm electron:install
pnpm native-fs-guard:build -- --host
pnpm ffmpeg:provision -- --target "$(node -p 'process.platform + "-" + process.arch')"
pnpm build
node skills/onepix-cli-dev/scripts/onepix.mjs capabilities
node skills/onepix-cli-dev/scripts/onepix.mjs models video
```

The Skill launcher uses Node for validation, queries and local management.
Desktop builds include the Node entry in `agent-cli-runtime`. The host flags
in `capabilities` describe this Node process. Use `preflight` to check the
desktop production environment. The launcher selects the compiled desktop
CLI for operations using desktop credentials, including creation with an initial
Agent message. In restricted macOS Codex sessions these operations return
`DESKTOP_SESSION_REQUIRED` before Electron starts. If a process exits on a
signal, inspect the original task before retrying an interrupted operation.

A source copy of the Skill outside the checkout can locate the repository through
`ONEPIX_REPO`. The standalone Node fallback uses the same style worker. Supply a
local credential envelope via
`ONEPIX_CREDENTIALS_FILE` or an inherited `--credential-fd`.

### Running production

Set `ONEPIX_SKILL_DIR` to the folder containing the installed `SKILL.md`. For
example, run these discovery commands before creating a request.

```bash
node "$ONEPIX_SKILL_DIR/scripts/onepix.mjs" capabilities
node "$ONEPIX_SKILL_DIR/scripts/onepix.mjs" projects
node "$ONEPIX_SKILL_DIR/scripts/onepix.mjs" models text
node "$ONEPIX_SKILL_DIR/scripts/onepix.mjs" production-catalog
```

`models` lists saved candidates for a capability. `production-catalog` returns
the direct pipeline input schemas and accepts sections for models, workflows,
voices, and templates. For direct production, use `files` and `file-reference`
to select authorized project media. Run `preflight` with the same request file
as `start`. It checks the pipeline input, model and local credential readiness,
task-bound assets, FFmpeg, and applicable render requirements without dispatching
production.

```bash
node "$ONEPIX_SKILL_DIR/scripts/onepix.mjs" preflight ./production-request.json
node "$ONEPIX_SKILL_DIR/scripts/onepix.mjs" start ./production-request.json
node "$ONEPIX_SKILL_DIR/scripts/onepix.mjs" status ./task-session-request.json
```

For an Agent task, use `create` with `kind: "agent"`, then `generate` when a
plan is needed. Use `inspect` for the current revision and any pending review.
Use `approve` for the exact plan approved by the user or `confirm-review` for
the selected stage review. Preserve the original task and operation IDs when
checking an interrupted or unknown result. Use `artifacts` to find verified
output references and `export` to publish the selected artifact to the task's
workspace. Report the committed path and SHA-256. The task can be found by title
in its desktop project or in the global task group. In an already open desktop,
**Refresh projects and tasks** in the project sidebar reloads the list.
[Skill JSON request examples](../skills/onepix-cli-dev/references/requests.md)

### Local settings and credentials

Run the installed or compiled desktop CLI without authentication flags. onePix
resolves credentials from the encrypted provider store on the same machine
and account. Task requests carry model IDs and settings. Agent tasks inherit
global model defaults for omitted choices and can define explicit selections
in `agent_composition.model_overrides`. Use `update` to save changes and
`new-intent` to apply changes to the next intent after earlier work was admitted.
For direct pipeline requests, supply the model selections required by the
selected input schema.

If a provider or model is missing, open **Settings → Model providers**, configure and
verify the relevant capability, and save its default in **Global model settings**
when needed. Use the onePix project or task workspace to confirm uncertain
project bindings, source files, model choices, styles, or reviews. Continue
once the intended settings are clear. Enter credentials in onePix.

### Short drama and series production

The shared Agent creation flow supports `short-drama` and `series-production`.
For a single episode, prepare a video task with the required character and
voice continuity in the onePix task workspace, then have the Agent verify that
the plan selects `short-drama` before approving it.
For a series, create an Agent task in a registered project with project output
and `series-production` as the sole production capability in
`creation_authorization.capabilities`. Use `generate` and the
task's approval policy, then inspect the original task for episode progress
and delivery details. Use the desktop task workspace and History for specialized
operations such as human acceptance, episode recovery, and supplemental delivery.

`production-catalog` and the CLI `preflight` cover Standard, Asset-Based,
Digital Human, Image-to-Video, and Action Transfer. The CLI end-to-end production
test currently verifies a Standard task through export and desktop visibility.
Short drama and series still need a dedicated CLI end-to-end run.

## Verification

To compare task cohorts, use the [offline journey report](../scripts/quality/agent-creation/journey.md).
It reads the original journals and media and reports observed interruptions,
recovery time, verified delivery and the evidence available for duplicate charges.

During development, run the smallest causal failure and its direct regression
set, strict TypeScript and a necessary current build when runtime changes.
Focused real entry evidence uses controlled external seams while retaining the
actual app, stores, owners, kernel, receipts and playback. This proves only that
recorded boundary, not general-model reasoning, public DNS/TLS, billing,
Windows, one-minute visual quality or release acceptance. Fixture switches are
restricted to their development/test admission and ignored by packaged builds.

Production scans continue to reject Agent SDK imports outside the runtime
adapter, executable Skill manifests, and execution authority outside Utility.
The complete clean-candidate gate remains `pnpm agent-creation:gate`.
