# Workspace root controls

Implement the user's explicit November 2 request in the existing file panel.

- Show the current project name (or global space) as the first directory row. The root uses relative permission path `""`; it is not a fabricated native file node. Root controls inherit through the existing path policy, including parent changes resetting descendant overrides.
- Keep preview and reference actions in the header. Remove the selected-file name/path block below the tree. Root selection cannot preview or import the entire workspace.
- New-task permissions are draft state scoped to the project/global root. Capture the selected rules with the task creation attempt, apply them through the existing native grant API before the first send/generation, and stop on failure. Switching scope never applies another scope's rules.
- Root read remains enabled and write disabled by default. Explicit human checkbox changes authorize writes; grants remain per task.
- Disable picture-in-picture on every renderer video element.
- Keep reference eligibility tied to a real input receiver: the earlier Agent planning surface accepts bounded text documents; direct task inputs accept the active workflow's media kinds. Inspection found the durable Agent composer bypasses the old text receiver. Withdraw that unused target to avoid false successful imports. Current durable Agent tasks can instead read granted workspace paths through tools. Do not broaden ingestion in this change.

Approach: reuse path grants and pre-execution grant updates, rather than add another permission store or change production contracts. This keeps authority in Main and avoids default root writes or hidden task creation when checking a box. Existing task grants remain authoritative.

Verification: focused renderer tests for root inheritance, no duplicated details, draft scope isolation, first-send/manual-start permission ordering, failure/retry, plus native permission regressions and video playback tests. No full E2E, packaging, release gates, or paid generation.
