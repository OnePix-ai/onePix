# Provider capability and settings implementation plan

> **For agentic workers:** Use current-session implementation with focused TDD and one final independent review. Track completion below.

**Goal:** Replace model-name planning decisions with bound capability evidence and repair saved provider editing.

**Architecture:** Versioned capability observations live in ModelDescriptor; provider-adapters owns execution fingerprints and bounded protocol verification. Utility produces observations, Main serializes proof persistence through provider configuration transactions; Renderer receives safe status and an explicit verification action.

**Tech Stack:** strict TypeScript, Zod, pnpm, Vitest, React, Electron.

**Spec:** ../specs/2026-10-22-provider-capability-settings.md

## Global constraints

- Preserve user sources/media, existing settings layout and one-click generation.
- No paid calls on refresh/startup/save; no actual provider calls in this development session.
- Keep native credential/endpoint authority, exact snapshot integrity and stale checks.
- New behavior is tested first; only direct regressions plus necessary cross-module type/build/UI checks.

## Review focus

- Unknown model versus unsupported feature versus temporary connection failure.
- Proof returned for an older endpoint/credential/configuration cannot become current.
- Refresh/alias/concurrency edits preserve applicable proof without changing old snapshots.
- Renderer cannot manufacture evidence or initiate unrestricted model calls.
- Hidden model fields cannot disable unrelated settings updates.

## Task 1: Evidence and actual protocol verification

Files: packages/model-ports/src/provider/{capability-evidence,descriptor,index}.ts; packages/provider-adapters/src/{capabilities/*,llm/*,token-plan/*,core/registry.ts}; packages/node-engine/src/internal/utility/provider/host.ts; direct tests.
- [ ] RED: arbitrary model names do not establish structured capability; missing evidence is unknown; bound proof invalidates on route/credential changes only.
- [ ] Add `ModelCapabilityObservationV1` and `ModelDescriptor.capability_observations?`, with `modelCapabilityState(model,feature)`; source/feature/schema are explicit.
- [ ] Add provider-adapters `modelCapabilityFingerprint(profile,model)`, `resolveModelCapability(profile,model,feature)`, `normalizeModelCapabilityEvidence(profile)` and bounded one-call JSON Object verifier using existing protected transports.
- [ ] Remove the DeepSeek-ID restoration; allow provider-discovered descriptors to vary evidence independently from canonical template hints.
- [ ] Expose `UtilityProviderHost.probeModelCapabilities(profileId,modelId,signal)` returning exact source snapshot and an observation; no caller-supplied body or proof.
- [ ] GREEN focused kernel/host regressions; provide exported interfaces before integration.

## Task 2: Editable provider fields

Files: provider catalog/template field declarations; ProviderProfileCard.tsx; direct saved-card/owner tests.
- [ ] RED: saved built-in concurrency edits and hidden-placeholder unrelated saves.
- [ ] Add bounded concurrency declarations; preserve existing defaults and provider endpoint rules; fixed URL explanation.
- [ ] Validate saved card with the visible `profileEditorTemplate`.
- [ ] GREEN saved roundtrip, invalid bounds, custom/fixed/loopback URL and snapshot regressions.

## Task 3: Proof transaction, UI and shared eligibility

Files: packages/contracts/src/{utility,ipc}.ts; provider Utility client/runtime/supervisor; provider configuration coordinator/settings owner; preload; renderer provider card and Agent model controls; safe sanitizer and direct tests.
- [ ] RED: protected IPC exact IDs/authorization, one-call result freshness/atomic persistence, no startup calls; pending/default presentation.
- [ ] Wire `probeModelCapabilities` via closed IPC/Utility commands and current-snapshot transaction; only native result can update an observation.
- [ ] Normalize evidence on current owner load/config/credential edits; preserve matched observations on catalog refresh.
- [ ] Add compact explicit model+verify controls and safe localized statuses in existing card; retain user default and show pending capability.
- [ ] Use shared bound readiness at actual planning/runtime/adapters and pending-aware candidates in settings; plain text execution stays independent.
- [ ] GREEN direct integration regressions and formal typecheck.

## Task 4: Integration and delivery

- [ ] Review combined code and complete affected regression set after final changes.
- [ ] Build and inspect actual Electron settings/model states without real provider calls.
- [ ] Independent final review; fix actionable findings with targeted regressions.
- [ ] Commit, merge/push and local install using the existing delivery authorization; preserve old application/data and record evidence.
