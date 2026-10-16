# Style System Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make style parameters visibly effective, compose four typed style assets, and carry art/camera intent into verifiable generation requests without changing the creation workflow.

**Architecture:** Keep the existing `style` resource family and owner. Decode preserved V1 sources into the same rendering kernel; author V2 leaf assets and presets with exact dependencies. Resolve pinned selections before visual planning, persist the resolved effects with requests, and render previews through the production compiler.

**Tech Stack:** Strict TypeScript, Zod, pnpm, Vitest, React, existing JSON resource owners and deterministic media kernel.

**Spec:** `docs/superpowers/specs/2026-10-15-style-system-redesign.md`

## Global Constraints

- Preserve existing navigation, layout, style entry, picker, and one-click generation; no mandatory new approval steps.
- Preserve original files, generated media, immutable revisions and original UNKNOWN execution evidence.
- Domain/application/pipelines contain no Electron, React, provider SDK or concrete persistence dependencies.
- Four leaf types and presets use `kind: "style"`; a preset may reference only exact leaf revisions. Explicit null stops inheritance.
- Maximum 64 shots, 64 unique style revisions, 16 layers, 8 decorations, 4 art references, border 0–16 and radius 0–64 design pixels. Scale from width 1080 without raising media limits.
- Required effects fail before related paid calls when no accepted mechanism is available. Preferred effects report the actual supported mechanism or skipped reason.
- Browsing previews makes no model calls. No real paid sample generation is authorized by this implementation request.
- Run focused failing tests and direct regressions during implementation. After the final code change run `pnpm verify:task` once. Development verification is not release evidence.

## Review Focus

- A project preset references a private component from another project: reject it before reading bytes or paying a provider.
- A pinned preset or default is edited while a task is running: the original plan and request remain unchanged.
- A required art reference competes with locked character/first-frame references: retain original roles and fail on capacity, never replace them.
- A small or landscape canvas contains long Chinese/English text: preserve locked typography and report actual overflow.
- A model request succeeds while visual similarity is unassessed: report execution separately from visual quality; stale examples cannot prove the current revision.

---

### Task 1: Typed style assets and deterministic selection

**Files:** Create `packages/domain/src/style-assets.ts`, `packages/domain/test/style-assets.test.ts`; modify `packages/domain/src/index.ts`.

**Interfaces:** Produces `styleAssetBodySchema`, `StyleAssetBodyV2`, `styleSourceBodySchema`, `StyleSourceBody`, `styleSelectionSchema`, `StyleSelection`, `resolveStyleSelection`, `styleAssetDependencies`, `materializeStyleSource` and the effect/parameter contracts. V1 is a source decoder into one kernel, not a second runtime.

- [ ] Write tests for all five types, bounds, leaf typing, exact dependencies, project scope, explicit clear, precedence, duplicate/unknown shots and 64 unique revisions; observe failure with `pnpm exec vitest run packages/domain/test/style-assets.test.ts`.
- [ ] Implement bounded schemas, source normalization, origin tracking and parameter applicability. Separate brand family/color from layout size/geometry and art/camera from subject identity.
- [ ] Run the new tests plus `packages/domain/test/style-profile.test.ts` and `packages/domain/test/render-style.test.ts`; expect all passing, then commit.

### Task 2: V2 resource ownership and packaged assets

**Files:** Modify style owner, resource toolkit, settings contracts, resource sources/inventory and style source validator. Create owner/packaged V2 regression tests.

**Interfaces:** Consumes Task 1. Produces V2 source repositories and `readStyleDependencies(context, source, repository)` for exact verified components; preserved V1 revisions remain readable. Owners publish leaf dependencies through the common catalog.

- [ ] Add failing tests for preset dependencies, scope/type/digest mismatch, controlled attachment cloning and preserved source revision reads; run the smallest case.
- [ ] Extend shared owners/validators to V2; resolve exact leaves rather than trusting metadata. Generate distinct packaged layout/brand leaves and presets, preserve historical V1 sources and truthful names.
- [ ] Run style-owner, source-validation and packaged-inventory regressions; expect passing, then commit.

### Task 3: Effective local rendering and parameter evidence

**Files:** Modify style compiler, scene/render services, composition scene contract/graph and original scene authorities; extend compiler/media tests.

**Interfaces:** Consumes exact source snapshots from Task 2. `prepareStyleScene` compiles verified components into the existing text planes and bounded deterministic decoration layers. `styleParameterEffects` reports applicable consumers and invalidation.

- [ ] Add failing tests proving accent paints a decoration, muted paints caption, fixed layout density is inapplicable, 1080-based scaling and bounded layer order; test three aspects and long text constraints.
- [ ] Implement finite rect/line/panel/border/image primitives using existing controlled media resources; keep actual render receipt verification and locked typography.
- [ ] Run compiler, style render/scene and composition graph direct regressions; expect passing, then commit.

### Task 4: Canonical task/shot selections and pinned plans

**Files:** Modify task source composition/contracts, creation resource selection, pipeline authoring/work bindings and style authorities. Create `packages/application/src/creation/resolved-style-plan.ts` and tests.

**Interfaces:** Consumes Tasks 1–3. Produces `ResolvedStylePlanV1` and one canonical preset/slot/shot selection; resource bindings are derived exact dependencies. Source arrays are decoded for preservation and no longer separately editable authority.

- [ ] Add failing tests for slot replacement, null inheritance, per stable-shot overrides, exact default pinning, immutable digest and cross-project rejection.
- [ ] Upgrade current selection and work contracts; pin resolved components through existing admission and execution owners. Preserve all three workflow approval policies.
- [ ] Run task/source/authoring/composition authority direct regressions; expect passing, then commit.

### Task 5: Actual generation request projection and effect receipts

**Files:** Modify standard setup/visual planning/services, node content/asset services, production request compilation and evidence checks. Add application/pipeline/provider projection tests.

**Interfaces:** Consumes Task 4. Compile art/camera effects with `local-render`, `local-motion`, `prompt-guidance`, `reference-conditioning` or registered `native-parameter`. Request digests and capability mapping versions bind the plan to actual inputs.

- [ ] Add failing tests showing changed art/camera changes submitted prompts; required unsupported fails before a provider call; existing media is inapplicable; locked references/shot duration remain intact; applied execution leaves visual assessment unassessed.
- [ ] Resolve before `plan_visuals`, include per-shot guidance in the planning request and append deterministic exact guidance to final media requests. Admit reference/native routes only for registered semantic capabilities; report unsupported routes. Preserve original retry/UNKNOWN records.
- [ ] Run affected pipeline and produced-input/output authority regressions; expect passing, then commit.

### Task 6: Production previews and restrained editor changes

**Files:** Modify representative scene/task/manifest contracts, owner/projection, settings data/editor/workbench, picker and localization; add preview/editor tests.

**Interfaces:** Consumes Tasks 1–5. Preview case identity includes component refs, compiler/font/source/mapping versions. Existing preview box separates local layout, saved generated specimen and current-task result with truthful freshness/mechanism status.

- [ ] Add failing tests for deterministic test cases (human/short, scene/long Chinese, English/numeric), three aspects, free cached browsing and stale/unavailable generated specimen labels.
- [ ] Add compact type metadata, type-specific fields, inactive-control reasons and case/aspect selectors within existing surfaces. Keep one preset selection and one-click action. Do not show generation effects as selectable unless their chain exists.
- [ ] Run representative owner/projection, resource editor and task picker direct regressions; expect passing, then commit.

### Task 7: Integrated simple-scene acceptance and documentation

**Files:** Add focused integration acceptance for image/explainer and a two-person one-scene three-shot plan; update design implementation status and user documentation.

**Interfaces:** Exercises all preceding tasks through Desktop/CLI shared services without paid model calls. Actual visual assessment remains explicitly unavailable until an authorized sample is generated.

- [ ] Prove request/receipt and local pixel/effect cases A1–A14 at the appropriate contract boundary, including local-only re-render with zero model calls, locked identities, preview no-spend and workflow policies; observe new test failures before filling gaps.
- [ ] Document implemented mechanisms, truthful unsupported paths, how to author styles and evaluate samples with an explicit bounded budget.
- [ ] Run only affected direct regressions; expect passing, then commit.

### Task 8: Independent review and task verification

**Files:** Review entire branch against plan/spec; fix concrete findings with focused RED→GREEN regressions.

- [ ] Request one fresh whole-branch reviewer using `superpowers:requesting-code-review`; resolve correctness/scope findings.
- [ ] After the last code change run `pnpm verify:task` once, inspect its result and follow only verifier-requested escalation. Expect PASS; if a code repair is required, explain invalidation and rerun the required verification for the repaired code.
- [ ] Record executed/omitted checks, unavailable paid visual evidence and final branch/commit. Leave the concrete changes reviewable; do not merge, push or publish without authorization.
