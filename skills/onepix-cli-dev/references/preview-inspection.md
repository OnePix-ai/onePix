# Inspect images, trace events and pending work

## Original image previews

Use the same scoped records as the desktop image viewer. Opening, zooming and fitting an image are local display actions. They leave candidate selection, approvals and work revisions unchanged.

| Image | Request |
| --- | --- |
| Shot candidate or review frame | Read `inspect` and match the candidate's **ID and revision** to the document artifact. Use `artifacts` to verify availability. Call `artifact-preview` with `schema_version: 1`, the original `task_session_id`, the current `document_revision` and the exact `artifact` object. |
| Library image or subject view | Find the exact `version` using `asset-list` and the view's `entry_id` using `asset-manifest`. Call `asset-preview` with `schema_version: 1`, the same `scope`, `version` and `entry_id`. |

For both commands, start at byte `offset` 0. Set `limit` to at most 1048576. Decode each `value.data_base64` separately and concatenate the bytes in order, using `next_offset` until null. Check `media_type`, `byte_count` and `sha256` before inspecting at original size or zooming locally. If a source is unavailable or its revision changed, refresh the listing before selecting another reference. Never guess a file path or reuse a desktop preview URL.

## Trace details

Call `inspect` with the original session and locate a record by sequence or event ID in `value.trace.events`. The desktop inspector groups the same public fields.

| Section | Returned fields |
| --- | --- |
| Parameters | `stage`, `document_revision`, `summary.operation`, `summary.tool`, `summary.context_budget`, input counts and limits from `summary.facts` |
| Result summary | `status`, measured counts, elapsed time and outcome from `summary.facts`, or bounded collaboration statistics |
| Failure reason | `summary.disposition`, facts of kind `error`, or `code`, `failure_stage` and `retryable` when supplied |

Share only the relevant trace receipts for diagnostics. Message bodies and raw tool inputs and outputs are outside this projection. A missing field is unknown. See [conversation pagination](requests.md#conversation-trace) for earlier events.

## Reopen pending work

Read `status` with the original run ID, for example

```json
{"schema_version":1,"task_id":"task_aaaaaaaaaaaaaaaaaaaaaaaaaa"}
```

Use `value.work_status` or `inspect` → `value.progress.work_status` when present. A session-only lookup targets the selected run. Match each `receipts[]` entry to `cloud_tasks[]` by `cloud_task_key` within that run. The desktop may keep an earlier successful version in the player and offer a shortcut to pending work.

| Recorded state | Follow-up |
| --- | --- |
| `waiting_cloud`, `verify` | Check the original receipt. Respect `next_action`, `issue` and `retry_after_ms`. For a status refresh use `cloud-tasks` with the same task ID, key and `refresh: true`. |
| `retrievable` | Use [recover-download](requests.md#recover-a-download) with the original task ID and key when asked. The desktop shows downloading during the active request. After interruption, reread the receipt. |
| `retrieved`, `failed` | Check the returned artifact or report the failure. A retrieved source remains separate from a delivered video. |
| `resume_edit`, `resume_confirmed` | The current work has a retained recovery proof. Follow the current `next_action` and use the original IDs and revisions for an authorized `resume` or `continue`. |
| `local_edit` | An independent local edit is available. Follow the separate local editing instructions in [download recovery](requests.md#recover-a-download). |
| `delivered` | Inspect the completed output for this run. Export only an eligible artifact. |

The work status is a read-only summary. Missing receipts, a status check or a failed download never authorize a replacement generation.
