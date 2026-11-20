# onePix CLI requests

The launcher takes one JSON request file per command. `capabilities` takes no file by default. Run `validate <command> <request.json>` to check the command envelope before dispatch. Production additionally validates the selected model, resources, and pipeline input.

## Projects and new Agent tasks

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

## Direct pipeline and export

`start` takes `task_id`, `workspace`, and `input`. Generate a new task ID as `task_` followed by 26 lowercase letters or digits. `workspace` accepts `display_title`, `output_policy`, and the applicable `project_id`. `input` is the typed pipeline request with `schema_version: 1`, `pipeline_id`, `pipeline_version`, and the pipeline's own `input`. For development, the repository contracts are `packages/agent-execution/src/cli.ts`, `packages/contracts/src/ipc.ts`, and the relevant domain or application schema. `standard` pipeline inputs can be normalized with `createStandardInput`.

`export` takes `{ "schema_version": 1, "task_session_id": "…", "document_revision": 0, "artifact": { … } }`. Use the actual current document revision and exact published artifact reference from the task. The result returns the committed path and SHA-256.

## Local credential envelope

The launcher accepts an inherited descriptor or can open a locally provided envelope as a read-only descriptor. The envelope is `{ "schema_version": 1, "records": [ … ] }`. Each record contains `credential_ref`, `purpose`, and `secret`. Use the local provider binding for `credential_ref` and the required purpose. An HTTP entry uses `purpose.kind: "provider-http"`, the configured `provider_id` and `profile_id`, and `authorization: "bearer"` or `"api-key"` according to the provider. A developer checkout contains the full contract in `packages/node-engine/src/credentials.ts`. If the provider binding or purpose is uncertain, guide the user to the onePix provider settings and their local credential source. Do not solicit the credential in chat.
