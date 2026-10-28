# Clean short-drama styles implementation

Spec: `docs/superpowers/specs/2026-10-28-clean-short-drama-styles-design.md`.

1. Add failing tests for implicit-rule removal, portrait/landscape defaults, hidden titles, short-edge scaling, caption safety and retained custom decorations.
2. Remove synthetic packaged/curated/brand rules. Add optional layout visibility/scaling fields and implement them in `prepareStyleScene`; retain exact source validation and normal custom behavior.
3. Define built-in portrait/landscape presets and an adaptive system fallback in the packaged resource inventory. Advance affected immutable source revisions and compiler readiness policy.
4. Run affected compiler/domain/inventory tests and direct readiness regressions, then type checking. Inspect local rendered samples without external model calls.
5. Obtain a scoped code review, commit, merge the verified result to main and push as previously authorized.

Verification: 66 directly affected unit/regression tests pass. Standard repository TypeScript checking and diff checks pass. Local Chromium renders of portrait and landscape scenes pass the actual `measureTextFields` logic with loaded fonts, visible unclipped captions and no synthetic rules/title. A separate real-store review probe confirms global/project default CAS refresh and idempotent reinitialization. Full E2E, model/media generation, packaging and release verification are omitted because this change concerns local style definitions, rendering and default pointers.
