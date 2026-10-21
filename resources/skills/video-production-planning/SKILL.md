---
name: video-production-planning
description: Convert a screenplay into a deterministic shot, asset, audio, and generation plan for onePix Pipelines.
---
# Video production planning

Enter only after the screenplay’s timing and factual attribution checks pass.

- Break every scene into shots with stable IDs, durations, framing, movement, subject/action, environment, transition, audio, required assets, and generation intent.
- Reuse character, wardrobe, location, lighting, palette, aspect ratio, and camera rules to preserve continuity.
- Map each shot to registered onePix Pipeline capabilities. Do not invent providers, model IDs, Tools, paths, or execution authority.
- Distinguish source assets, generated assets, and post-production operations. Include fallbacks for unavailable capabilities and mark approval/cost boundaries.
- Write strict `plans/shot-plan.json` from [shot-plan.json](templates/shot-plan.json) and a concise `plans/generation-plan.md`.
- Exit only when shot durations cover the screenplay, inputs are allocated, and the plan can be normalized and validated under the original execution_policy and its approval scope.

Select the true asset-preparation or short-drama recipe for named asset views or role-bound dialogue. Freeze exact asset versions, task-owned references, role/voice bindings, scene layouts, formal boards and the measured frame clock. Keep art, camera, layout and brand requirements separate; reject unsupported required mechanisms before media generation.

For selected multi-episode work, use the reviewed series-production method. Keep per-episode state and bounded source consumption, prepare exact shared asset versions once, adopt fresh child references and preserve the original cumulative allowance. A completed file is separate from genuine human product acceptance.
