# Provider capability evidence and editable settings

Approved scope: the user's 2026-10-22 request to implement the preceding investigation and recommendation, continuously in the existing isolated worktree. Model names must not decide planning eligibility. Existing navigation, settings card surfaces and one-click creation remain.

## Capability contract

Track evidence separately from catalog identity `verified`. Feature states are unknown/supported/unsupported; features include json_object/json_schema/tools/vision and observations carry schema_version 1, source, timestamp, execution fingerprint and a safe reason. Missing metadata is unknown, never inferred from a model name or blindly copied from a template. The first delivered live verifier covers the JSON Object contract actually used by current planning transports; it must not claim JSON Schema/tool/vision support from that result.

Use one shared readiness rule for settings projection, Agent catalog, runtime and adapter checks. Catalog identity is also independent from user-configured text candidacy. Keep verified:false on custom descriptors; permit exact text candidates without granting unverified nontext capabilities. Explicit catalog_status:pending identifies product placeholders and blocks selection/probing without inspecting provider model names. Selection/default persistence is distinct from execution readiness: keep a configured model visible, label unknown as pending verification, and never silently replace it. Plain text execution does not require structured JSON.

Bind evidence to provider/profile, endpoint and API route/config, adapter/probe version, exact model identity and credential binding generation. Alias, unrelated defaults/catalog models, concurrency and timeouts do not invalidate it. Address/auth/request-affecting changes make old evidence inapplicable. Retained historical snapshots remain immutable. All real planning output remains strictly validated.

## Bounded verification

Add an explicit planning-capability action within the existing provider card, with an exact model choice and copy stating that it makes one small model call. No automatic paid calls during list refresh, startup or save. Use the existing native credential and network authority, one network submission, bounded output/time, no managed tools and a strict nonce/schema response. Authentication/rate-limit/timeout/cancel/general output errors retain unknown; only a clear feature-not-supported result may record unsupported. Never expose credentials, raw responses or provider error bodies to Renderer.

Main must accept profile/model IDs and explicit one-call authorization, not a Renderer-supplied proof. Utility creates the observation for its exact active snapshot. Persist only through the existing serialized prepare/persist/activate path with snapshot/fingerprint freshness checks. A stale or cancelled result cannot mutate a newer configuration.

## Editable settings

Expose bounded concurrency for applicable built-in providers (1..64, retaining existing defaults within the same range). Expose a bounded total timeout where the template's existing policy permits; preserve Token Plan's existing stronger limits and consistency of other timeouts. Keep custom, loopback and region URL editing enabled after save; keep fixed official origins and existing HTTPS/loopback/Azure/result-origin/credential policies. Explain fixed origins in the existing card rather than silently presenting an editable-looking locked control. Validate only the visible saved-card editor template so hidden model placeholders cannot block saving other fields; enable-time validity remains enforced.

## Acceptance

TDD focused regressions cover arbitrary model IDs; copied/absent capabilities; successful strict JSON probe; nonce/schema failure; auth/429/timeout/cancel; exactly one submission; endpoint/credential change and unrelated edits; refresh preserving matching evidence; default visibility; ordinary text eligibility; saved concurrency/URL roundtrip; hidden placeholder; invalid bounds; retained snapshots; IPC rejecting forged evidence and stale results. No real provider generation is performed by this development session. Formal typecheck/build, actual Electron views and a final independent review complete the task. Full release/performance/stability gates are out of scope.
