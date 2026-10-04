# onePix full-run creative resource integration

> Use superpowers:subagent-driven-development. This implements master-plan P1d/P4 and must integrate with the reviewed creator runner; a catalog-only implementation is not completion.

**Spec:** `docs/superpowers/specs/2026-09-07-interactive-agent-creation-design.md`, sections 12.1–12.10 and acceptance scenarios 4, 5, 10, 13, 17–18.

## Global Constraints

- Preserve existing style, knowledge, memory and skill entries, lists, detail/preview regions and operation paths. Do not add a new top-level resource page or relocate settings.
- Keep each resource type's typed content and owning validation/service. A common discovery/transaction interface must not introduce a second mixed-content authority alongside the existing owners.
- Model requests never supply trusted origin, actor, system protection, scope grants or allowed operations. Builtin protection comes from the backend catalog/namespace, including protection against a custom record with the same ID.
- Custom resources, including custom defaults, support autonomous scoped create/update/trash/restore/validate/enable/disable. Routine resource maintenance has no mandatory human approval.
- Project tasks may use/manage their project and relevant global resources; non-project tasks use global resources. No other-project writes. Resource access does not grant raw filesystem access.
- JSON resource revisions, default bindings and committed receipts are authoritative; indexes, compiled render bundles and UI caches are projections. Preserve immutable historical versions and source media.
- All resource tools remain available at safe decision boundaries throughout creation, not only during planning. Live disable/delete/revocation affects new calls; already started operations keep pinned versions and receipts.
- Domain/application/contracts remain free of SDK, React, Electron and concrete-storage dependencies. Media previews/rendering use the existing deterministic kernel.

## Inspected source facts

- `packages/library-management/src/records.ts` currently defines memory, knowledge collection/document and skill records with scope/revision/origin. The collection/document split is useful and should remain a knowledge subtype distinction.
- `LibraryManagementService` currently requires human approval for agent activate/delete/disable/restore and active upserts, refuses active agent skill creation, and permits packaged-record overlays. Delete physically removes a local record; restore restores a packaged overlay. These behaviors must be replaced, including obsolete approval-store/UI branches.
- `LibraryRecordRepository` has single-record CAS but no durable operation receipt, trash/version reads or catalog cursor. Materialization occurs after its commit and can compensate on failure; the new result must distinguish saved from indexed/enabled instead of conflating them.
- Styles have a separate `RenderStyleService`/`FsRenderStyleRepository`, a global `render-styles.json` index, and a mandatory base bundle. `RenderStyleSpecV2` already provides useful typed colors, typography, composition and media-fit rules. Upgrade these owners instead of storing a second generic style JSON in the library service.
- The current library tool read is a bounded summary list. The existing deletion-success adapter fix is reviewed, but it is not a durable resource lifecycle.
- Creator turns already carry a numeric catalog revision and resource changes. Applied resources have a distinct validated context channel; runner composition owns eligibility/digest verification. Generic tool payloads are capped at 256 KiB, and the actual model prompt at 512 KiB, so full libraries cannot be copied into each turn.

## Task 1: Shared resource metadata and typed owner transaction ports

**Files:** a narrow resource metadata module under `packages/domain/src/`; typed repository/commit ports under `packages/application/src/resources/`; focused tests and explicit exports. Avoid a dependency from these modules to library-management or Agent runtime.

Define shared identity, kind (`style`, `knowledge`, `memory`, `skill`), scope, immutable revision/digest ref, applicability, status, derived-from reference, default binding and commit receipt contracts. Descriptors expose backend-computed system_protected, allowed_operations and reasons; create/update inputs exclude those authority fields. Type-specific bodies remain the owners' types, parameterized through a repository port rather than an unvalidated JSON content blob exposed to the model.

The owner repository contract supports current/historical read, scoped stable pagination, mutation with expected revision and host-issued operation ID, recoverable deletion/restoration, a durable exact replay receipt, and default-binding updates with their own CAS. A commit can include the primary typed resource revision and explicitly requested dependent default changes under one recoverable commit boundary. The result separately records saved, validation, indexing/materialization and enabled status. Same operation ID and exact admitted command returns its original receipt after restart; changed payload rejects reuse. Receipts pin command identity and all resulting revisions, and deletion success does not require a live record.

Define catalog changes as bounded ordered summaries with a monotonic commit revision, pagination and explicit expired/invalid-cursor handling. Default references and content origin are independent. A default can reference a system resource without making the reference immutable, and a custom default remains mutable. Deletion does not delete source files or cascade through knowledge collection documents. Dependencies/defaults outside allowed scope produce an actionable conflict rather than implicit rebinding.

Tests cover strict scope/identity/default contracts, authority-field rejection, typed deletion receipts, exact-version refs, bounded cursor/output and detached parsing. This task does not choose resource contents or activate skills.

## Task 2: Durable owner repositories and catalog commit recovery

**Files:** `packages/persistence/src/` owner repository implementations and a focused shared commit coordinator using existing guarded JSON/lease/publication helpers; direct real-directory tests; namespace registrations and exports.

Replace the owners' current mutable-only record/index persistence with immutable typed revision files, current pointers and durable scoped operation receipts. Resource bodies remain in their owner namespace and are validated with that owner's schema. The shared coordinator stores commit/default/change metadata and recovery intent, not a second mutable copy of the current content. Use a single commit lease/order for writes that affect catalog/default pointers. Reads from the public service recover or fence pending commits so a UI/Agent cannot observe half-published resource/default changes. Publish bounded immutable content before authoritative commit; reconcile interruption at every pointer/receipt publication boundary without repeating a materialization/provider side effect.

Keep stored records below the existing envelope-aware 1 MiB limit. Do not put every resource or an unbounded history into one JSON file. Pagination must bound returned data; state its actual disk-work behavior and avoid silently trusting a corrupt cache. Cross-process CAS, exact operation replay and namespace identity must use existing guards, not only an in-process queue. Preserve corrupt-vs-missing evidence and reject symlink/traversal escapes. Historical revisions remain readable after trash and restoration; same ID cannot be recycled to different content provenance.

Real-directory tests: simultaneous writers from distinct repository instances, stale revision, duplicate operation after restart, mismatched operation reuse, interruption between content/default/receipt publication, delete/restore/history, defaults with resource deletion, multiple pages exceeding 1 MiB aggregate, corrupt records and caller mutation during await. No model, browser or paid provider calls.

## Task 3: Upgrade library owners for autonomous knowledge, memory and skills

**Files:** `packages/library-management/src/{records,ports,service}.ts` and focused owner modules/tests; existing memory/retrieval/skills projection adapters as required by the new owner interfaces.

Replace old actor-in-command approval flows and packaged shadowing with trusted service context plus typed mutable commands. Protect packaged identities even when the request claims another origin. Add clone to a new custom ID with derived_from, versioned trash/restore, content-version restore as a separately named operation, validation/enable/disable, explicit default changes and owner durable reconciliation. Preserve the useful knowledge collection/document distinction, but prevent implicit collection deletion cascades.

Knowledge keeps source URL or scoped file/media refs, source digest/time, attribution/usage information when known, section/chunk identity and source revision. Search results carry citations and actual index status. A saved document whose index build failed remains readable and reports that it is not yet indexed; retry rebuilds the projection without adding a content revision. Do not mark downloaded material as licensed merely because it is accessible.

Memory keeps concise stable preference/constraint content, applicability and provenance/evidence distinguishing explicit user choices from inferred candidates. Current work, task TODOs and stage confirmations stay in CreationDocument/session/journal. Merge preserves source evidence and uses CAS; current explicit user instruction overrides a stored preference. Self-maintenance can save a candidate when evidence is insufficient without a forced approval flow.

Skills use validated Skill Bundle V2 method/reference content, declared required capabilities and applicable stages. Validation resolves dependencies and runs relevant examples when method behavior changes; failed changes preserve the previous effective revision and diagnostic candidate. Agent-created valid custom skills can activate within the existing granted tool/capability boundary. Updating a skill cannot expand management authority or install arbitrary executable code. Default/trust/protection is enforced by backend data, not SKILL.md content.

Tests execute full lifecycle for each library kind, custom defaults, builtin-ID spoofing/clone, failed skill validation with old effective content retained, autonomous activation, collection dependency conflicts, indexing failure/result semantics and durable replay. Replace obsolete mandatory-approval/overlay assertions; retain meaningful validation/isolation tests.

## Task 4: Upgrade the style owner and its real preview path

**Files:** `packages/domain/src/render-style.ts`, `packages/application/src/configuration/render-style-service.ts`, its typed persistence adapter and existing desktop style compiler/preview adapters/tests.

Evolve the style profile to combine visual description/reference refs with executable colors, fonts, subtitle safe-area, layout/media-fit/layer rules and motion preferences. Reuse useful V2 typed values. A style's optional layout recipes may use existing template bundles, but a mandatory base bundle/category must no longer choose every shot's media strategy. Output dimensions/fps/duration come from the CreationDocument. Locked visual rules and flexible references are distinguished.

Implement the same scoped lifecycle/default/clone/receipt semantics through the style owner and shared commit port, preserving its typed validation and compiled preview projection. Style preview compiles representative actual shots; compiled bundles are derived artifacts, not a second style authority. Validate dimensions/text metrics and show explicit unsupported directives instead of claiming that a prompt alone applied a visual effect. Keep the existing style page and creation selection entry.

Tests cover independent style/media-strategy selection, custom-default edits, builtin cloning/protection, CAS/trash/restart, failure of compilation without losing committed content, and real preview identity/actual title/size. Actual final-video application also remains covered by the P3 composition plan.

## Task 5: Common discovery/tools and trusted creator resource context

**Files:** `packages/tools/src/` resource tools, library-management discovery facade over the owners, `apps/desktop/src/utility/agent/` composition and the actual creator runner resource resolver; strict contracts and focused integration tests.

Register list/search/read/create/update/clone/delete/restore/validate/set_enabled/set_default/changes through the existing command registry. Expose accurate portable input schemas and side-effect classes. Writes use owner durable operation receipts/reconciliation; no reliance on the registry's memory cache. Scoped context and actor come from trusted composition. Model inputs use typed content/field commands, not arbitrary JSON Patch, raw disk paths or claimed protection fields.

List/search return meaningful bounded descriptors and stable next cursor, including applicability and computed operations. Reads load exact typed content or explicit section/range pages; long knowledge and skill references can be fully read over multiple calls without truncation or invalid Unicode slicing. Cursor binds query, scope and revision, so mutation cannot silently skip/duplicate pages. Default resolution follows explicit task selection, project default, global default, then eligible automatic candidates, and reports the source.

At every safe creator decision boundary, consume changes and resolve active/current eligible candidates, verifying exact version and digest before applied content. Registered active skill methods are method guidance; knowledge remains evidence. Disabled/trashed resources disappear from new automatic context immediately while historical work references remain immutable. Separate discovered/read/adopted usage records; adopted evidence requires actual work bindings/receipts, not model text.

Runner integration tests use actual owner services and persistence: more than one catalog page, reading all sections of a chosen resource, AI writes then reads each kind in the same continuing task, external UI-style write visible at next boundary, restart/catalog recovery, disabled skill removed from active guidance, builtin write and other-project access rejected, and locked work not silently rebound after a resource update.

## Task 6: Existing four-page integration and obsolete flow retirement

**Files:** existing library/style contracts, main/preload/utility routes, current style/knowledge/memory/skill pages and configuration Agent entry. Use the reviewed owner/gateway methods for both user and AI writes.

Retain navigation and primary list/detail/preview/action locations. Add compact scope/version/origin/default/validation/index status, actual change receipts and history/trash controls in existing surfaces. Refresh from catalog changes with event deduplication; UI must not say enabled/indexed/adopted before the corresponding service evidence. Keep the existing configuration conversation useful by routing its resource actions through the same toolkit as the main creator.

Remove superseded blanket-approval, packaged-overlay and duplicate storage/composition branches after all live callers are switched. Retire incompatible old owner state non-destructively with explicit import/recovery paths; preserve source files and generated media. Do not keep a hidden old runtime fallback.

Validate all four page flows plus full section 12.10 acceptance against actual tools/services, including unchanged core positions and short action paths. Then execute applicable aggregate verification after integrated code changes; none of the earlier contract/store tests alone completes P1d/P4.

## Execution status

Tasks1–4 are implemented and independently reviewed within their contract/store/typed-owner and style-component scopes. Task4 includes semantic profiles independent of template category/canvas, actual measured renderer and supervised video/thumbnail previews, private scene adapters and exact historical preview/default recovery; final evidence is recorded in the SDD final report/review. Tasks5–6 remain required: actual common Agent resource tools/context/packaged catalog and existing four-page cutover. Timeline production composition/adoption integration also remains open. Full v0.7 scope and the acceptance tracker remain authoritative; component tests do not prove live workflow completion.
