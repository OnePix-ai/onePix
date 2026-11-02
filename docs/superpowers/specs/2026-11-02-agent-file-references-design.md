# Agent file references and file-panel height

Implement the user's November 2 follow-up directly on the existing surfaces.

- Remove the former inline-preview divider and tree height cap. The tree alone scrolls inside the available files pane; retain the existing draggable files/output splitter and library details layout.
- Use the conversation's Puzzle skill icon for configuration navigation, including its collapsed popup.
- Enable file references in new and existing durable Agent conversations. A human click captures an opaque native receipt for the exact source root, identity and digest; the renderer never supplies source bytes or filesystem paths as authority.
- Save selected references in the current task composition. At the first real model context after initialization, materialize the exact captured source into the original task's owned resources/artifacts. Refuse changed, missing, foreign or revoked sources. Later contexts reuse and verify the owned immutable snapshot.
- Put bounded real text content into CreationTurn; put exact authenticated media refs and explicitly unassessed media metadata into the turn. Existing analysis/generation tools must be able to consume those media bytes. Merely displaying a filename is insufficient.
- New tasks stage references without creating hidden tasks. Existing tasks persist changes with the existing metadata revision checks. Resource/model setting changes preserve references. Show compact removable references in the composer.
- Scope switches and navigation cannot attach late results to another task. Unsupported binaries/folders stay disabled; known text, image, audio and video formats have finite native limits. References grant no extra filesystem, model or spending authority.

Approach: share one native reference owner and the existing creation context path. Avoid routing durable conversations through the earlier planning-document UI receiver, and avoid inventing model observations or workspace action receipts.

## Implemented context limits and lifecycle

- At most 16 selected files. Supported text files are limited to 256 KiB each; supported image/audio/video files to 16 MiB each. Folders and unsupported binaries remain disabled.
- Capture records the exact native source identity and digest without creating a hidden task. The first real context materializes the source into the actual task owner. A source changed or removed before that point is rejected; subsequent contexts use the verified immutable task snapshot while rechecking current read authorization.
- Conversation turns include up to 32 KiB per text file and 128 KiB in total, with explicit truncation and the bounded `creation.files.read` command for the remaining snapshot bytes. Paging preserves UTF-8 byte offsets, including BOMs and multibyte characters.
- Planning has no paging loop, so it receives complete selected text up to 128 KiB in total. A larger selection fails with the existing typed context-budget diagnostic before calling the planner, rather than silently losing constraints.
- Media references carry exact task-owned resource/artifact identities and remain explicitly unassessed until an analysis tool inspects their bytes. Their native capture origin is independently verified by analysis, source authoring, composition and publication admission.
- New-task selections remain in the draft until task creation. Existing-task changes use the existing revision-checked composition update. Scope changes and navigation invalidate late callbacks, and changing skills/models preserves selected files.

Verify with narrow browser geometry cases, renderer new/existing conversation reference regressions, native snapshot/ownership tests and a controlled actual model request containing the referenced content. No full suites, packaging, paid generation or broad release gates.
