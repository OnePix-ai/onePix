---
name: workspace-authoring
description: Create and revise bounded text artifacts inside an allocated onePix Agent workspace.
---
# Workspace authoring

Use this Skill to organize research notes and author planning artifacts such as briefs, scripts, storyboards, and shot plans.

- Work only in the relative paths allocated to the active worker. Never use absolute paths, traversal, symlinks, application data, project source files, or user home folders.
- Inspect existing entries before overwriting, moving, or removing them. Preserve useful user content and avoid unrelated changes.
- Use UTF-8 text files and keep each artifact within the command byte limits. Prefer stable Markdown for prose and strict JSON for machine-consumed plans.
- Create directories only when they clarify artifact ownership. Moving, deletion, and writing require the exact approved command and allocated path.
- Treat deletion as exceptional: remove only superseded files created for the current run, and never delete source evidence merely to hide a conflict.
- Report the relative output paths and content digests when completing the task.
