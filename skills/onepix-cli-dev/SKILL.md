---
name: onepix-cli-dev
description: Use when a user wants to run local onePix video production, inspect tasks, or export results through the onePix CLI Skill.
---

# onePix CLI

Run `node <skill-directory>/scripts/onepix.mjs [options] <command> [request.json]` on the onePix desktop machine. Use the directory containing this `SKILL.md` as `<skill-directory>`. A Skill installed or downloaded from **onePix → Settings → CLI Skill** includes `runtime.json`, which selects the local formal CLI or the current development build. If the local app has moved or the binding is unavailable, guide the user to reinstall from that panel. For a source-only copy without `runtime.json`, use the launcher in the source checkout or set `ONEPIX_REPO` to its path.

When a required choice or setting is missing or uncertain, explain what is missing and guide the user to the relevant onePix UI. Use **Settings → Providers** or **Global model settings** for models, **Settings → CLI Skill** for installation, and the project or task workspace for project binding, source files, styles, and reviews. Continue after the user's choice is clear. Keep local CLI authentication separate and let the user supply it locally.

## Check the local setup

- Run `capabilities` to check the local host. Check `host.render` for tasks that need template rendering. The launcher can discover a local Chromium browser or read `ONEPIX_CHROMIUM`. If the current CLI cannot provide a needed feature, direct the user to the corresponding onePix workspace or setting. For source-only setup, see `docs/agent-planning.md` in the checkout.
- Before a task that needs providers, run `models <capability>` for each needed capability. Use `text` for Agent planning and use the task's requested modalities for production. The result lists configured model candidates and whether a credential source is needed. Runtime readiness is determined by onePix when it executes the request.
- For `MODEL_CONFIGURATION_REQUIRED`, `MODEL_CONFIGURATION_UNREADABLE`, or a model-selection error reported by the task, tell the user to open **onePix → Settings → Providers**, configure and verify a compatible model, and save the relevant default under **Global model settings** if needed. Name the missing capability, then recheck. In Chinese, use **onePix → 设置 → 服务商** and **全局模型设置**.
- For models that need authentication, use a local `ONEPIX_CREDENTIALS_FILE`, `--credentials /absolute/path/to/credentials.json`, or an inherited `--credential-fd 3`. These carry the onePix version 1 credential envelope through a file descriptor. The orchestrating environment supplies it locally. Keep credentials out of request JSON, prompts, chat, and displayed output. Model settings saved in the desktop are shared. The CLI requires its own local credential source for encrypted desktop credentials. See `packages/node-engine/src/credentials.ts` in the checkout for the envelope.

## Run a task

1. Match the user's request to onePix's existing workflow. For a typed one-click production request, use `start`. The top-level fields are `task_id`, `workspace`, and `input`, where `input` is the versioned pipeline request. For a natural-language planning task, use `create` with `kind: "agent"` and an `initial_message`, then `generate` with the returned session ID and revision when a plan is needed. Use `approve` or `confirm-review` according to the task's chosen policy and the user's authorization.
2. Read [Request formats](references/requests.md) to build request files. Use exact model and resource IDs. For an already typed one-click pipeline request, run `validate start <request.json>` and then `start` under the user's requested scope. If the pipeline-specific fields cannot be confirmed, direct the user to onePix task setup.
3. Bind the task to the user's existing `project_id` when known. To add a local project folder at the user's request, use `register-root` and take `project_id` from the response. For a task without a project, use `output_policy: "global"`; it appears under **Other** in the desktop sidebar. The launcher defaults to the desktop user's `~/.onepix`. Use `--data-root` only for an explicitly chosen data root, such as an isolated source test.
4. Keep the request IDs before dispatch. Check JSON `status` as well as the exit code. Save the returned `value.task_session_id` and use `inspect` to read current status or revision. Exit `10` awaits plan approval, `11` awaits stage review, `12` is pending, and `13` is unknown or interrupted. Inspect the original session after an unknown result. If `start` used no explicit session ID and returned none, derive it from `task_session_` plus the first 26 lowercase hex digits of the SHA-256 of `JSON.stringify(task_id)`. When a completed artifact is available, `export` accepts its current artifact reference and document revision and returns the committed output path and digest.

The CLI uses direct defaults for `start`. Use Agent `create` with `creation_authorization` when the task requires explicit model, tool, or cost limits.

Report the project or global location, task ID, and completion state. An open desktop may need a fresh sidebar read. Search by task title or collapse and expand the existing project. Reopen the desktop to load a newly registered project.
