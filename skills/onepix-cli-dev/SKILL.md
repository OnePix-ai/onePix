---
name: onepix-cli-dev
description: Use to manage onePix assets, knowledge and skills, run local video production, inspect tasks or export results through the onePix CLI Skill.
---

# onePix CLI

Run `node <skill-directory>/scripts/onepix.mjs [options] <command> [request.json]` on the onePix desktop machine. Use the directory containing this `SKILL.md` as `<skill-directory>`. A Skill installed or downloaded from **onePix → Settings → CLI Skill** includes `runtime.json`, which selects the local formal CLI or the current development build. If the local app has moved or the binding is unavailable, guide the user to reinstall from that panel. For a source-only copy without `runtime.json`, use the launcher in the source checkout or set `ONEPIX_REPO` to its path.

When a required choice or setting is missing or uncertain, explain what is missing and guide the user to the relevant onePix UI. Use **Settings → Providers** for provider authentication and model verification, **Global model settings** for defaults, **Settings → CLI Skill** for installation, and the project or task workspace for task model choices, project binding, source files, styles, and reviews. Continue after the user's choice is clear.

## Check the local setup

- Run `capabilities` for the command catalog. Its host flags describe the Node process used for queries, validation and local management. Use `preflight` to check production readiness with the installed desktop renderer and credentials. For source-only setup, see `docs/agent-planning.md` in the checkout.
- If `DESKTOP_SESSION_REQUIRED` is returned, use onePix or an authorized desktop session for that operation. After `CLI_PROCESS_INTERRUPTED`, check the existing task or operation before retrying. An interrupted response can leave the outcome unknown.
- Before a task that needs providers, run `models <capability>` for each needed capability. Use `text` for Agent planning and use the task's requested modalities for production. The result lists configured model candidates and whether the provider uses authentication. Runtime readiness is determined by onePix when it executes the request.
- For `MODEL_CONFIGURATION_REQUIRED`, `MODEL_CONFIGURATION_UNREADABLE`, or a model-selection error reported by the task, tell the user to open **onePix → Settings → Providers**, configure and verify a compatible model, and save the relevant default under **Global model settings** if needed. Name the missing capability, then recheck. In Chinese, use **onePix → 设置 → 服务商** and **全局模型设置**.
- The desktop CLI uses the provider credentials saved in onePix on the same machine and user profile. Run it without authentication flags. Keep credentials out of request JSON, prompts, chat, and displayed output. If authentication is unavailable, ask the user to check the provider in **onePix → Settings → Providers** and confirm the Skill points to their current desktop installation. For a source-only copy, build the desktop CLI to use its credential store.

For direct Alibaba Cloud Model Studio narration or transcription, check [workspace models, voices and audio limits](references/requests.md#model-studio-speech-and-transcription) before choosing a model.

## Manage the libraries

Use [Library requests](references/requests.md#libraries) for the complete command list, examples and recovery steps. These operations use the desktop user's library without creating a task. Start with `asset-list`, `knowledge-collections` or `skill-list` in the intended scope. Use only the files and changes the user authorized. Keep the original request and operation ID before writing. Inspect the exact version, default, collection or deletion impact first. A saved candidate can still require validation. Use the effective reference when selecting an available resource.

If a write is interrupted, look up the original operation before retrying. If the version changed, read it again and preserve unrelated edits. Ask the user about overlapping edits. Use the existing Settings panel for provider setup or installation of this external CLI Skill.

## Long episodes

Keep internal sections in one release episode. Inspect `plan.episode_plans` in the returned task details before approval. Consult [episode timing and original sound](references/requests.md#episode-timing-and-original-sound) when preserving audio, reducing paid work or resuming an episode.

## Run a task

To [reference library assets in a conversation](references/requests.md#conversation-assets), search each relevant scope with `asset-list`. Copy the selected `value.items[].version` objects into `creation_authorization.assets.references` for `create` or `new-intent`. Global and current-project auto-discovery stays available.

1. Match the user's request to onePix's existing workflow. For a typed one-click production request, use `start`. The top-level fields are `task_id`, `workspace`, and `input`, where `input` is the versioned pipeline request. For a natural-language planning task, use `create` with `kind: "agent"` and an `initial_message`, then `generate` with the returned session ID and revision when a plan is needed. Use `approve` or `confirm-review` according to the task's chosen policy and the user's authorization.
2. Use `projects` and `tasks` to find existing projects and tasks. Use `files` and `file-reference` to select authorized workspace files. For multiple bindings, use `file-references` and retry only the keys reported as retryable. To add a local project folder at the user's request, use `register-root`. For a task without a project, use `output_policy: "global"`. The launcher defaults to the desktop user's `~/.onepix`.
3. Read [Request formats](references/requests.md) to build request files. For Agent tasks, use `agent_composition.model_overrides` for explicit model choices, `update` to save changed settings, and `new-intent` to use changed settings in the next intent after earlier work was admitted. For one-click production, use `production-catalog` for pipeline fields and installed choices, then `preflight` with the same request as `start`. Use the returned issues to identify any missing setup before dispatch.
4. Save the original IDs before dispatch. Exit `10` awaits plan approval, `11` awaits stage review, `12` is pending, and `13` is unknown or interrupted. Query `status` or `inspect` with the original `task_session_id` or just the original `task_id` when the session is missing. For interrupted Agent work, [look up the exact instruction](references/requests.md#recover-an-agent-operation). Follow `next_action` for the original run. A `publication_only` recovery verifies an existing video locally. A `local_composition` recovery resumes the existing edit. Wait only while an owner is active, use `resume` with both IDs when indicated, and stop for upstream verification on `reconcile`. Never submit another generation merely because a response was lost.
5. After a timeout or failed media download, [look up the original job](references/requests.md#recover-a-download) with `cloud-tasks`. Follow `next_action` for that exact key. Use `refresh: true` to check the provider and `recover-download` to retrieve or reconcile a result. A local timeout leaves the cloud outcome uncertain. For an older run missing its saved ID, the user can supply the original provider job ID for local verification. Never start or resume production to retry a download.
6. Use `artifacts` to discover current results and `artifact-preview` to read verified media bytes within the current revision. Export with the exact artifact reference and revision. Check video `media_info` for measured frames, duration and audio. Give the user the committed absolute path and SHA-256 returned by `export`.

For `start`, supply the model selections supported by that pipeline. Use `creation_authorization` when the task requires explicit model or tool call limits.

For image editing, check `production-catalog` with `section` set to `models`. Look for `reference_image` in `image_input_roles` and read the matching route in `production_capabilities` for reference counts, file types and byte limits. Missing metadata means the limit is unknown. Use `image_configuration` for output dimensions.

Report the project or global location, task ID, and completion state. In an open desktop, use **Refresh projects and tasks** in the project sidebar and find the task by its title.
