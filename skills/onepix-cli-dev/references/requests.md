# onePix CLI requests

The launcher takes one JSON request file per command. `capabilities`, `projects`, `tasks`, and `production-catalog` can run without a file. `validate <command> <request.json>` checks the command envelope. Use `preflight` for installed production requirements.

## Projects and new Agent tasks

`projects` accepts `{ "schema_version": 1, "search": "title or part of title" }`. `tasks` accepts `schema_version: 1` and optional `project_id`, `kind`, `phase`, `search`, `page_size`, and `cursor`. Use `project_id: null` for global tasks and `next_cursor` to continue.

`files` takes `schema_version: 1` and `scope` with `kind: "project"` and its `project_id`, or `kind: "global"`. Supply `relative_path` to list a subfolder. Pass the returned `cursor` with the same scope and path to fetch the next page. Paths are relative to the selected workspace.

To prepare a local pipeline input, call `file-reference` with the same scope, a `relative_path`, `kind: "pipeline"`, and the `task_id` and `workspace` intended for `start`. For HappyWan, add `"purpose": "happywan"` to admit its supported local images (30 MiB), audio (15 MiB), and videos (200 MiB). For a Wan 2.7 or Wan 3.0 source video use `"purpose": "wan-video"` (100 MiB). For Seedance use `"purpose": "seedance-video"` (200 MiB). Local clips use the configured temporary video host or the available HappyWan native uploader. For asset-based video analysis, pass the same `analysis_selection` (provider, profile and model) used in the production request. With beacon.host enabled, supported Qwen vision models can use local MP4/MOV assets up to 128 MiB. Video generation can also take a public video URL directly in `media`. Use the returned `resource` as the pipeline's resource reference. For an existing Agent task, use `kind: "agent"` and its `task_session_id`. Add the returned `file_reference` to the task's `agent_composition.file_references`.

To register a user-selected existing project folder, run `register-root` with `{ "schema_version": 1, "path": "/absolute/project/folder", "display_name": "Project name" }`. Save `value.project_id`.

For `create`, use this envelope after replacing the example title, message, and IDs. Generate distinct IDs using `task_session_` or `task_session_operation_` followed by 26 lowercase letters or digits. Preserve them when inspecting or retrying the same operation.

```json
{
  "kind": "agent",
  "request": {
    "schema_version": 1,
    "task_session_id": "task_session_0123456789abcdefghijklmnop",
    "idempotency_key": "task_session_operation_0123456789qrstuvwxyzabcdef",
    "display_title": "Project video",
    "initial_message": "Create the video described by the user.",
    "output_policy": "global"
  }
}
```

For project output, set `output_policy` to `project` and add the exact `project_id` to `request`. `inspect` takes `{ "schema_version": 1, "task_session_id": "…" }`. `generate` also takes `expected_revision` from the current task and a new `idempotency_key`. For plan review, `approve` takes `{ "request": { …same revision fields… }, "expected_plan_id": "…", "expected_bundle_digest": "…" }` using the specific plan approved by the user. Use project or task setup in the UI for any unidentified setting or stage requirement.

## Task model settings

For an Agent task, place the model choices in `request.agent_composition` when creating it. A composition uses `schema_version: 3` and `source_selections`, for example `{ "knowledge": [], "skills": [] }`. Add `model_overrides` with `schema_version: 2`. Use `planning` for the planning model and `execution` for task capabilities such as `text`, `image`, `speech`, or `video`. Each explicit choice uses the exact `provider_id`, `profile_id`, and `model_id` from `models`, and the selected `workflow_id` where applicable. Omitted choices use the desktop defaults.

For an existing Agent task, use `inspect` to read the current composition and revision. Send `update` with `schema_version: 1`, `task_session_id`, `expected_revision`, a new `idempotency_key`, and the complete updated `agent_composition`, preserving its other selections. When work has already been admitted, use `new-intent` with the current revisions, updated composition, message, and the task's execution authorization. The new intent applies the changed settings at the same boundary as the desktop. Use the task workspace if a model, revision, or authorization is unclear.

## Direct pipeline and export

`start` takes `task_id`, `workspace`, and `input`. Generate a new task ID as `task_` followed by 26 lowercase letters or digits. `workspace` accepts `display_title`, `output_policy`, and the applicable `project_id`. `input` is the typed pipeline request with `schema_version: 1`, `pipeline_id`, `pipeline_version`, and the pipeline's own `input`. For development, the repository contracts are `packages/agent-execution/src/cli.ts`, `packages/contracts/src/ipc.ts`, and the relevant domain or application schema. `standard` pipeline inputs can be normalized with `createStandardInput`.

`production-catalog` defaults to pipeline IDs, versions, and request schemas. Supply `schema_version: 1` and `section` of `models`, `workflows`, `voices`, or `templates` for the other installed choices. Use `limit` and the returned `next_cursor` for paging. `preflight` takes the same JSON as `start`, checks model and resource readiness, and returns `ready` and structured `issues` without dispatching production.

`status` takes `{ "schema_version": 1, "task_session_id": "…" }`. Its compact result includes `state`, `reason`, `next_action`, revisions, and runs. Use `inspect` for review and planning details. Use `reject` with the current metadata revision, an operation ID, and a reason to reject a proposed plan. Use `resume` with the original run's `task_id` and owning `task_session_id` when resuming that pipeline run is appropriate.

`artifacts` takes `schema_version: 1`, `task_session_id`, and an optional `document_revision`. Use the exact artifact and revision for `artifact-preview` or `export`. `artifact-preview` accepts byte `offset` and `limit` (256 KiB by default, at most 1 MiB). Decode `value.data_base64` and continue at `value.next_offset` until it is null. For a larger response, redirect the command's JSON to a local file. `export` publishes to the task workspace and returns `output_absolute_path`, `output_path`, and SHA-256.

## Provider authentication

The installed and compiled desktop CLI reads the same local provider settings and encrypted credentials as onePix. Task requests carry model IDs and settings. Resolve missing authentication through **onePix → Settings → Providers**.

The standalone Node runtime and separate development data roots support an explicitly supplied local credential envelope via an inherited descriptor. See `packages/node-engine/src/credentials.ts` in a developer checkout for the envelope contract.
