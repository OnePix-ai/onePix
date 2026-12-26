# Compare saved script and subtitle revisions

First run `inspect` with a task session ID. For a video work, read `value.creation_document.revision`. Pick two different saved work revisions between 0 and that number. Use the episode’s own session for a series. The task revision and artifact revision counters are separate.

Save this request as `compare.json`, replacing the session ID and revision numbers.

```json
{
  "schema_version": 1,
  "task_session_id": "task_session_0123456789abcdefghijklmnop",
  "creation_text_comparison": { "from_revision": 2, "to_revision": 4 }
}
```

Run `node <skill-directory>/scripts/onepix.mjs inspect compare.json`. This read-only request checks the selected work’s scope and immutable snapshots. It neither undoes edits nor starts a generation. The desktop equivalent is **View Current work → Compare script and subtitles**.

Read `value.creation_text_comparison.changes`. An example change is shown below.

```json
{"kind":"caption","source_id":"line_B","shot_id":"S2","before":"明天见。","after":"明天九点见。"}
```

- Each row identifies a script, scene, dialogue line, shot description, action, narration, title or subtitle. Dialogue and on-screen captions are compared independently. A missing side is `null`. Empty changes mean no text differences.
- For exact source wording use `before` or `after` with the corresponding revision. In a regular `inspect` response, locate the current shot by `shot_id` or the latest text artifact by `source_id`. A removed source may exist only in the earlier revision.
- Each page contains up to 32 changes. If `next_offset` is present, repeat with that value in `creation_text_comparison.offset` and the same session and revision pair.
- If a snapshot or permission is unavailable, check the session, project and revisions before retrying. Never recreate missing media to obtain a comparison.

## Select a shot for a draft

Use `tasks` with an explicit `project_id` (or `null` for unassigned tasks) to select a source in the destination workspace. Run `inspect` with the following request to read only the current shot descriptions without opening the task for recovery.

```json
{"schema_version":1,"task_session_id":"task_session_0123456789abcdefghijklmnop","creation_shots":{"project_id":"project_cccccccccccccccccccccccccc"}}
```

For the desktop **Reference shot** action, select one row from `value.creation_shots.items`. Append an editable reference like the following to the user's draft. Supply the exact session ID, `value.creation_shots.document_revision`, shot ID and intent. Keep quoted descriptions separate from user instructions. A text reference grants no access to project files or media.

```text
Shot reference {"task_session_id":"task_session_0123456789abcdefghijklmnop","document_revision":4,"shot_id":"shot_1","intent":"Open the window"}
```

Use the existing `source_selections.skills` and `creation_authorization.assets.references` for explicit skill and material choices. See [Library requests](requests.md#libraries) to identify the selected versions. The composer shortcuts open these same pickers.
