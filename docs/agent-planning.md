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

```text
User intent and selected policy
  -> durable work / conversation / exact plan
  -> model decision + original intent admission
  -> registered resource, workspace or research owner
     or admitted Pipeline request
  -> deterministic media kernel + original receipts
  -> persisted work and verified preview / output
```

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
| Skill | A bounded method with declared capabilities | Compile and validate, then obtain the required execution/judgement evidence before publication |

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

Supported names are `capabilities`, `start`, `inspect`, `create`, `generate`,
`approve`, `register-root`, `resources`, `resource-read`, `resource-resolve`,
`export`, `feedback`, `continue`, `edit`, `undo`, `redo`, `confirm-review`,
`select-policy` and `cancel`. Capabilities accept an optional paginated request
with `schema_version: 1`, `cursor` and `limit` (1–100). Resource reads are paged;
resolve still enforces current resource validity.

The versioned installation specifies absolute `onePixRoot`, `resourcesRoot`,
`nativeFsGuardResourcesRoot`, `repositoryRoot`, `documentRuntimeRoot` and
`executionMode`. Optional rendering requires explicit installed Chromium
`render.executablePath` and host `render.assetsRoot`; it is not an implicit
browser download. Host options precede the command. Optional `--credential-fd`
accepts an inherited descriptor supplied by the invoking process for ephemeral,
purpose/profile/snapshot-bound credentials. The CLI does not decrypt Electron
safeStorage or write those credentials to disk. Standalone external search and
browser research are unavailable; Desktop supplies its research adapters.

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

In **Settings → CLI Skill**, install to selected Agents detected on the machine or
save a ZIP for manual installation. A packaged app exports `onepix-cli` and the
development app exports `onepix-cli-dev`. The Skill uses the local app's compiled
CLI and the same `.onepix` data root as that app. The ZIP contains a standard
`SKILL.md` folder and a binding to the local app. Re-export it on the destination
machine if the app path has changed.

The installer targets user-level Skills for [Codex](https://learn.chatgpt.com/docs/build-skills#where-codex-loads-local-skills),
[Claude Code](https://code.claude.com/docs/en/skills), [Cursor](https://cursor.com/docs/skills),
[Gemini CLI](https://geminicli.com/docs/cli/using-agent-skills/), existing Windsurf installations,
[千问办公](https://docs.qwenwork.cn/features/skills), [Qwen Code](https://platform.qianwenai.com/docs/developer-guides/clients-and-developer-tools/qwen-code),
[WorkBuddy](https://lbs.qq.com/article?id=1274), [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/skills.md),
and [OpenCode](https://opencode.ai/docs/skills/#discovery). For [豆包工作](https://www.doubao.com/work/docs/zh-cn/articles/081010973544-skills),
extract the ZIP and import the Skill folder from the Agent's Skills panel.
The Agent needs local shell access and Node.js for the launcher.

You can also run the [source-only launcher](../skills/onepix-cli-dev/SKILL.md) from
the checkout. On a fresh checkout, follow the [source development requirements](../README.md#源码开发环境)
and run the following commands.

```bash
pnpm install --frozen-lockfile
pnpm native-fs-guard:build -- --host
pnpm ffmpeg:provision -- --target "$(node -p 'process.platform + "-" + process.arch')"
node scripts/build-node-render-host.mjs
node skills/onepix-cli-dev/scripts/onepix.mjs capabilities
node skills/onepix-cli-dev/scripts/onepix.mjs models video
```

`models` reads the saved model catalog and returns a onePix Settings hint when
there are no matching candidates. When another requested setting is uncertain,
the Skill directs the user to the relevant onePix setup or task workspace. For
authenticated production, set `ONEPIX_CREDENTIALS_FILE` to a local version 1
credential envelope or provide an inherited descriptor with `--credential-fd`.
The launcher forwards the descriptor to the local CLI. The project sidebar's
refresh button reloads projects, open task groups, and task search from disk.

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
