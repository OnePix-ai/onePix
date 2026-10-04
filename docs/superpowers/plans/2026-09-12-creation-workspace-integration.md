# onePix real workspace integration

Approved master plan P2a implementation. Spec: `docs/superpowers/specs/2026-09-07-interactive-agent-creation-design.md`, section 7. Use subagent-driven development. This is part of the existing full upgrade, not a replacement objective.

## Binding constraints

- Preserve existing navigation, file tree, preview and short paths. Preserve one-click, approved-plan continuous execution and interactive creation.
- One controlled Main file host serves both the existing file panel and Utility Agent commands. Reuse ProjectFileService root, node, opened-handle, preview and streamed resource import authority. Do not construct a second filesystem authority by pointing NodeAgentWorkspace at user roots.
- Project tasks explore their actual project root; other tasks explore the configured global workspace. Default output is `onepix-output/<task-id>/`, bound to an actual stable task owner. Original files can be changed under explicit user intent or a persistent directory grant; ordinary task output maintenance needs no additional approval.
- Repeated kernel runs publish atomically into `onepix-output/<stable-output-owner-task-id>/media/<actual-kernel-task-id>/`. The original run admission binds the stable output owner; artifact manifests and receipts retain the actual kernel task identity. Standalone runs without a separate workspace owner use their own task ID for both. Preserve previous run directories and existing `生成结果` content. The default Agent grant protects the entire media subtree and destructive ancestor bypasses; separately authorized file organization remains expressible.
- Models supply scoped root IDs and relative paths, never native paths, actor or grants. Recheck original task, root identity, prefix/operation grant, expiry/revocation and budgets at effect commit. Exclude private configuration/secrets, other projects and read-only external legacy source.
- Preserve source files and generated media. Trash is recoverable; restore cannot overwrite newly occupied content. Existing source snapshots and work references remain immutable when an external source changes.
- Domain/application/contracts remain platform independent. Renderer receives typed results and previews; native filesystem, provider secrets and arbitrary IPC remain inaccessible.
- JSON records remain authoritative. Cache/index/event views are rebuildable. Reuse existing locking, guarded atomic publication and task/resource ownership; add only missing filesystem-operation evidence, not a duplicate content database.

## Inspected integration prerequisites

ProjectFileService already resolves roots from ProjectRepository/global workspace and enforces directory/file dev/ino, handle/path identity, hardlink/symlink rejection, bounded listings and media import. It currently lacks general mutations. NativeProjectMutationLease is reusable; NativeFsGuardClient exposes publish/probe/lease, not arbitrary safe CRUD. Media output intent storage represents one media publication and cannot substitute for multiple filesystem operations.

Creator currently registers workspace commands over a scratch directory, supplies empty allocated_write_paths, admits conditional local resource writes only, and rejects keyed local writes without durable reconcile/lookup. All four boundaries must change for actual Agent writes. Existing browser research MessagePort bridge is the pattern for a dedicated Main↔Utility host port, with generation disposal and cancellation.

## Task 1: Shared Main workspace host and real creator integration

Implement a coherent vertical change, using these internal steps without treating any isolated schema as completion:

1. Define narrow versioned platform-independent workspace commands/results and authentic directory-grant binding. Support list/stat/search/ranged text read/write/patch/mkdir/copy/move/trash/restore plus controlled resource import/export. Bound pages, traversal, byte transfer and errors. Binary media travels via owned references/streams, never model-generated base64.
2. Extend or extract ProjectFileService's guarded internals once; keep existing panel methods as adapters. Agent relative-path traversal uses the same root and node authority. Revalidate before and after reads and at mutation commit. Incremental invalidation and bounded rescan must let the panel observe changed content without silently rebinding old IDs.
3. Implement original-operation mutation receipts and trash manifests using existing application-managed JSON primitives and cross-process exclusion. Validate expected digest/identity, no-clobber destination, both endpoints and each parent. Native or descriptor-relative operations must prevent parent replacement during destructive syscalls; post-hoc checks alone are insufficient. Unknown outcomes reconcile original evidence and never silently retry a fresh operation. Do not silently repair substituted roots or overwrite source files on conflicts.
4. Add a dedicated generation-scoped Main↔Utility bridge over this same host. Bind requests to actual creator session/action and existing task/workspace. Main authenticates scope and grants independently of model arguments. Request identity is distinct from durable operation identity; cancellation after commit reports/reconciles actual receipt rather than claiming rollback.
5. Replace actual creator scratch commands and exact allocated paths with authentic root/prefix grants and specifically admitted operations. Register durable lookup/reconcile. Consume original action ownership/current-user-control checks before effects, retaining existing budgets and review policies. Explicit original-file requests must be supported, not permanently prohibited.
6. Connect actual file panel change/preview/import behavior. Verify default project and global output locations use the intended stable task identity and coordinate with ProjectOutputPublisher rather than overwriting its artifacts. Retire obsolete scratch-only production behavior once consumers switch; keep original files/media.

## Focused validation

- Real project and global directories: list/stat/search/ranged read → create/patch/copy/move/trash/restore, with actual panel refresh and exact imported snapshot refs.
- Original-file explicit grant succeeds; absent grant, prefix lookalike, other project, private path, expired/revoked authorization and stale digest fail without changing sources.
- Source/destination/root/parent swaps and symlink/hardlink cases preserve outside bytes. Exercise actual native/descriptor guard when changed, not mocks only.
- Lost committed response, cancellation after syscall, restart and repeated same operation return original receipts; different intent cannot reuse identity or overwrite restore destination.
- Actual creator registry/factory and Main bridge write into real output directory with no mandatory extra stage confirmation; old-generation requests/results cannot affect new work.
- Existing file tree and preview/reference paths retain positions and behavior; source changes invalidate discovery while admitted work retains snapshots.

Use smallest failing tests and direct regressions. Serialize real-store/media suites with other active work. Run relevant native checks if native guard changes; do not call unrelated release gates. Final affected strict types and a frozen exact dirty-before patch/report precede independent review. `pnpm verify:task` is reserved for the full upgrade's final production change.

## Concurrent ownership

Knowledge/memory settings Task6c currently owns main/index, utility/index, main/ipc-handlers, preload/api, shared contract exports and settings UI. Begin workspace work in independent host/guard/command/bridge modules and tests. Do not edit those shared integration paths until root coordinates their handoff; do not work around this by duplicating assembly. Report concrete interface dependencies early. No commits, blanket cleanup or external legacy writes.

Execution handoff: Task6c has now frozen its implementation for independent review and explicitly released main/index, utility/index, main/ipc-handlers, preload/api and contracts/index to this task. Utility runtime, supervisor, electron child and contracts/utility were also explicitly confirmed untouched by Task6c and released. Freeze their current dirty bytes before this task's edits. Subsequent Task6c review fixes must coordinate exact overlapping hunks with root; never restore whole shared files from an earlier snapshot.
