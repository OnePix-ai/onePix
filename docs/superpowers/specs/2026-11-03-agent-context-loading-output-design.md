# Agent directory context, workspace loading and output correction

Implement the user's November 3 follow-up within existing task/composer/file-tree surfaces.

- Both new and existing Agent tasks can select a workspace directory from Add context or reference it from the right file tree. The selected directory becomes model-visible context, with lazy, permission-checked enumeration and file reads; never recursively inject an unbounded tree into a model turn.
- Preserve external file import and explicit knowledge selection. Context attachments follow Add context; explicit knowledge selections follow Add knowledge. Preserve stored selections through navigation and settings changes.
- Show the first validated task page before draining all history and artifact pagination. A display-only page confers no mutation authority; actions continue to require a complete, consistent current snapshot. Preserve cancellation, revision and task-switch boundaries.
- Normalize only an explicitly proposed, previously absent continuity section with host schema version 1 and empty omitted pin inventories; preserve provided values and existing pins, and reject unresolved references through full document validation. For genuine wrong types and semantic conflicts, provide finite expected-type and continuity guidance through the existing bounded, budgeted correction attempt.
- Preserve source files/media, existing creation workflows and current native permission inheritance. No renderer filesystem access or legacy runtime changes.

Approach: extend the current opaque native file-reference path for scoped directories, reuse authorized directory/file tools, distinguish display hydration from authoritative detail, and enrich the existing structured correction protocol. A recursive upload of all directory content and permissive acceptance of invalid decisions would break bounded context and execution guarantees.

Verification: meaningful failing tests first; direct native/context, renderer lifecycle, parser/runner regressions; TypeScript; actual browser interaction for new/existing directory selection. Then rerun the full development suite requested previously on a frozen final tree. Earlier interrupted full-suite logs remain partial evidence only.
