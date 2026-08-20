# Render Style Management and Agent Capability Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add secure manual and Agent-assisted render-style CRUD, place `样式` below `模板`, shorten Chinese configuration labels, and make managed style revisions usable by the deterministic task renderer.

**Architecture:** Strict domain schemas and an atomic repository feed one `RenderStyleService`. The service compiles each managed revision from a verified built-in template into an immutable content-addressed bundle. Main and Utility use composite catalog/loader adapters. Agent support produces structured, revision-aware proposals only; confirmed proposals call the same service commands as the manual UI.

**Tech Stack:** TypeScript, Zod, React, Electron IPC, Vitest, Testing Library, OpenAI Agents SDK, pnpm workspaces.

**Spec:** `docs/superpowers/specs/2026-08-20-render-style-management-agent-capability-design.md`

## Global Constraints

- Follow test-first development for runtime behavior.
- Do not expose paths, Node APIs, arbitrary IPC, CSS, HTML, JavaScript, assets, or provider secrets to the renderer or Agent.
- Do not modify legacy source or bypass the deterministic pipeline.
- Preserve immutable historical bundle resolution after update or remove.
- Every mutation uses optimistic concurrency and the same service boundary.

---

### Task 1: Define render-style domain and transport contracts

**Files:**
- Create: `packages/domain/src/render-style.ts`
- Modify: `packages/domain/src/index.ts`
- Create: `packages/domain/test/render-style.test.ts`
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `packages/contracts/src/utility.ts`
- Modify: `packages/contracts/src/index.ts`
- Modify: `packages/contracts/test/ipc.test.ts`
- Modify: `packages/contracts/test/utility.test.ts`

**Steps:**
1. Write failing tests for strict tokens, record/create/update/remove schemas, proposal variants, unknown keys, unsafe colors/text, invalid revisions, and exact IPC/Utility envelopes.
2. Run the focused tests and confirm failures are caused by missing contracts.
3. Implement narrow schemas and exported types.
4. Add allowlisted render-style IPC channels and Agent proposal Utility command/event.
5. Run focused tests to green.

### Task 2: Add guarded persistence and user-data layout

**Files:**
- Create: `packages/persistence/src/render-style-repository.ts`
- Modify: `packages/persistence/src/index.ts`
- Create: `packages/persistence/test/render-style-repository.test.ts`
- Modify: `apps/desktop/src/shared/onepix-user-data-layout.ts`
- Modify: `apps/desktop/src/main/onepix-user-data-bootstrap.ts`
- Modify: corresponding layout/bootstrap tests

**Steps:**
1. Write failing repository tests for empty list, create, unique names, update revision, stale conflict, remove, corruption, and concurrent serialization.
2. Write failing layout tests for the new guarded root.
3. Implement the atomic active-record index using existing persistence primitives and process-root locking.
4. Add and prepare `renderStylesRoot`.
5. Run focused tests to green.

### Task 3: Compile and resolve immutable managed bundles

**Files:**
- Create: `packages/resources/src/node/managed-render-style.ts`
- Modify: `packages/resources/src/node/index.ts`
- Create: `packages/resources/test/managed-render-style.test.ts`

**Steps:**
1. Write failing tests for deterministic output, bounded CSS variables, manifest/file digests, immutable revision identities, blob collision rejection, composite catalog filtering, and historical loader resolution.
2. Implement a compiler that accepts parsed tokens and a verified base bundle only.
3. Implement atomic blob/manifest publication under the managed resource root.
4. Implement composite loader and catalog ports without leaking paths.
5. Run resource tests and existing bundle-loader tests to green.

### Task 4: Implement the render-style application service

**Files:**
- Create: `apps/desktop/src/main/render-style-service.ts`
- Create: `apps/desktop/test/main/render-style-service.test.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `apps/desktop/src/utility/index.ts`

**Steps:**
1. Write failing service tests for built-in listing, trusted-base admission, create/compile/publish order, update history, conflict, remove retention, abort, and sanitized errors.
2. Implement `RenderStyleService` against repository, compiler, built-in catalog, and active managed catalog ports.
3. Compose the service and composite loader/catalog in Main.
4. Compose the same composite loader in Utility so previews and tasks resolve managed bundles.
5. Run service, rendering, and template compatibility tests to green.

### Task 5: Add structured Agent render-style proposals

**Files:**
- Create: `packages/agent-runtime/src/render-style-agent-adapter.ts`
- Modify: `packages/agent-runtime/src/index.ts`
- Create: `packages/agent-runtime/test/render-style-agent-adapter.test.ts`
- Create: `apps/desktop/src/utility/agent/render-style-planner.ts`
- Modify: `apps/desktop/src/utility/agent/service.ts`
- Modify: `apps/desktop/src/utility/agent/runtime-factory.ts`
- Modify: `apps/desktop/src/utility/runtime.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Modify: `apps/desktop/src/main/agent-utility-client.ts`
- Modify: Agent Utility tests

**Steps:**
1. Write failing adapter tests for no tools/handoffs, strict structured output, abort, invalid output, trusted target verification, and unavailable providers.
2. Implement the one-turn proposal adapter with bounded snapshot/instruction input.
3. Add the Utility command/event, service routing, provider lease selection, and client correlation.
4. Verify proposal generation performs no mutation and returns only validated proposal data.
5. Run Agent runtime, Utility service, supervisor, and client tests to green.

### Task 6: Expose render-style IPC and preload API

**Files:**
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `apps/desktop/src/preload/api.ts`
- Modify: `apps/desktop/test/ipc-handlers.test.ts`
- Modify: `apps/desktop/test/preload-api.test.ts`

**Steps:**
1. Write failing handler tests for list/create/update/remove/propose, sender lifecycle abort, conflict projection, and malformed requests.
2. Write failing preload tests for exact methods and channel allowlisting.
3. Implement handlers that delegate to `RenderStyleService` and trusted Agent snapshot construction.
4. Implement the narrow `renderStyles` preload namespace.
5. Run focused tests to green.

### Task 7: Build the style workbench and navigation

**Files:**
- Create: `apps/desktop/src/renderer/src/features/render-styles/RenderStyleWorkbench.tsx`
- Create: `apps/desktop/src/renderer/src/features/render-styles/RenderStyleDialog.tsx`
- Create: `apps/desktop/src/renderer/src/features/render-styles/RenderStyleAgentDialog.tsx`
- Create: `apps/desktop/src/renderer/src/features/render-styles/index.ts`
- Create: `apps/desktop/src/renderer/src/features/render-styles/render-style.css`
- Modify: `apps/desktop/src/renderer/src/features/workspace/workspace-state.ts`
- Modify: `apps/desktop/src/renderer/src/features/projects/ProjectSidebar.tsx`
- Modify: `apps/desktop/src/renderer/src/App.tsx`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Modify: renderer tests

**Steps:**
1. Update sidebar tests first to expect `模板`, `样式`, `记忆`, `知识`, `技能`, `设置`.
2. Write failing component tests for built-in copy, managed edit/remove, conflict recovery, Agent query, mutating proposal confirmation, preview, and use-in-task.
3. Add the `styles` destination, icon, labels, and compatibility routing from the former render-style destination.
4. Implement a responsive workbench with bounded fields and accessible actions.
5. Route task creation's style entry to the workbench and preserve `onUseTemplate` behavior.
6. Run renderer tests to green.

### Task 8: Full verification, UI smoke test, commit, and direct main push

**Files:**
- Modify: Electron layout fixture/tests only if required for the new route.

**Steps:**
1. Run formatting/lint/type checks available in the repository.
2. Run all directly affected Vitest suites, then the full test suite.
3. Run production template verification and the renderer build.
4. Run the Electron layout smoke test and inspect screenshots for sidebar order, dialog sizing, catalog/editor alignment, and narrow-window behavior.
5. Review `git diff`, verify no generated or unrelated files are included, and commit intentionally.
6. Fetch `origin/main`, prove it is an ancestor of the feature HEAD, then push non-force with `git push origin HEAD:main`.
7. Confirm local HEAD and remote main match.
