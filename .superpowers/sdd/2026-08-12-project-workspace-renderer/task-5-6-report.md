# Renderer Tasks 5–6 report — File context, grouped History, and task resource status

## Scope

- Exact implementation base: `68c548d`.
- Implemented only Renderer plan Tasks 5–6 and the narrow TaskWorkspace/NewTask,
  Agent-document, typed fixture, and test seams required by the approved brief.
- Preserved the real project sidebar, both wide resize separators, medium/compact
  state, New Task authority, all six direct creation modes, Smart Agent planning,
  Template, History, Settings, localization, and Utility retry.
- No controller ledger, native, release, configuration-library, unrestricted IPC,
  or Foundation implementation file was edited.

## Delivered behavior

### Closed File context

- The wide context region now renders a real project/global File panel. Its title
  follows the resolving scope, and its right-aligned icon-only actions keep
  `FolderOpen` before collapse.
- Folder opening calls only `api.project.openFolder(scope)`. Root and nested
  listing use the closed `listFiles(scope, parentNodeId, cursor)` surface; the
  Renderer never receives or constructs an absolute root.
- Directories expand lazily, pages append explicitly, and `relative_path` remains
  display-only. Selecting or expanding never imports a file.
- Text uses React text content in `<pre>`. Image/video previews use only returned
  `onepix-project://` URLs. Unsupported, expired, failed, and unavailable states
  stay closed and do not mutate the New Task draft.
- Explicit reference is gated by current target ownership. Direct references need
  the current prepared task and compatible media type. Agent references ingest a
  bounded document view and appear in the visible Agent context.
- Agent context scopes are now insertion-stable and deduplicated directly from the
  returned document views. Project and global scopes therefore reach planning as
  `project:<project_id>` and `user:global` rather than an invented local scope.
- Agent file-reference targets are withdrawn during loading, planning, approval,
  start, or other active operations, so post-digest context cannot be injected.

### Controlled navigation and History

- Project and Other destinations control one central History surface. Project
  queries use the exact project group; Other uses the exact other group and alone
  exposes legacy import.
- Sidebar task selection opens the same controlled task detail centrally. Metadata,
  actions, search, filters, sort, pagination, save, export, delete, warnings,
  diagnostics, and facts remain central.
- Final media and frame media alone move to the context preview. It initially
  renders at most 24 frames and reveals fixed 24-frame batches, including for the
  strict 10,000-frame maximum.
- A task destination always owns the context region. Initial load, refresh error,
  and empty states render inside History context and never fall through to the
  global File panel.
- Concurrent media failures coalesce to one refresh per task. Deletion clears the
  selection and refreshes the controlled group. Removing a project preserves its
  selected task and moves its History group/status identity to Other.
- Template is a compact New Task action with a central catalog and context preview;
  the exact `TemplateEntryRequest` returns to New Task. Settings remains a central
  surface with its provider, language, and update behavior intact.

### Selected-task resource status

- A selected task renders one compact first row containing task title, resolving
  project display name (including missing/unreadable projects), generation request
  count, input/output tokens, first-response latency, active execution duration,
  and cache hit rate.
- `complete` token values are exact. `partial` non-null values use `≥`; partial null
  values and `not_applicable` use `—`. Missing first response uses `—`.
- Duration comes only from `active_execution_ms`; it is never inferred from task
  age. Cache percentage requires a positive eligible denominator and exposes the
  exact hits/eligible pair in the tooltip.
- Status state contains only `TaskResourceUsageV1`. It never projects prompts,
  Provider payloads, request/trace identifiers, prices, credentials, paths, or
  arbitrary maps.
- The selected task owns a `task.subscribe` listener. Each activity advances the
  controlled History/status refresh revision. Switching tasks disposes the old
  listener and invalidates its generation, so even a late retained callback cannot
  refresh or replace the current task.

## Request-generation and stale-result model

- File-list requests are keyed by scope identity, scope revision, parent opaque
  node ID, cursor, and request generation. A scope/revision change invalidates all
  branches and late pages before commit.
- File preview/reference requests carry target and scope generations. Late preview,
  reference, error, and previous prepared-task results are discarded.
- History uses its existing `RequestGeneration` owners for list/detail. Group and
  task changes reset page/detail ownership; the App accepts a detail only when its
  task ID matches the selected destination.
- Resource usage has a per-request generation over task ID plus refresh key. Detail
  and selected-task activity advance that key; late prior-task success/error cannot
  commit.
- File-reference target callbacks have their own generation. Cleanup invalidates
  retained Agent/direct callbacks before a new surface, prepared task, or active
  workflow can accept them.

## Test-first evidence

The implementation was developed with exact RED/GREEN slices:

- File tree/context began with missing-module RED, then reached `2 files / 9 tests`
  covering titles/action order, root/nested/pagination, stale scope/revision pages,
  display-only paths, safe preview states, and explicit reference gates.
- The narrow TaskWorkspace reference seam failed before target publication and then
  passed for Agent/direct prepared-ID/type behavior and visible form application.
- Task status began as a missing component and reached complete/partial/N/A/null,
  zero-cache, formatting, and stale-switch coverage.
- Grouped History and context preview failed before controlled groups/detail/media
  routing, then passed. The 10,000-frame regression RED rendered all 10,000 nodes;
  GREEN renders 24 and then 48 after one explicit Show more.
- App central routing initially failed while the prior stacked-page fixtures still
  assumed simultaneous surfaces. Fixtures were migrated to navigate before keeping
  their original functional assertions.
- Independent review produced five exact Important REDs: active Agent reference,
  selected-task activity refresh, missing-project identity, unbounded History
  frames, and task-context fallback. The focused RED was `5 failed / 93 passed`;
  the minimal fixes reached `3 files / 98 passed`.
- Review then proved the Agent planning scope mismatch. Its exact RED observed
  `user/local` instead of the referenced project/global scopes; the exact GREEN is
  `1 passed`, and the final Agent/NewTask/File/App focus is `4 files / 89 passed`.
- A test-only viewport leak was fixed by restoring the default width after each App
  test. The Template round-trip also waits for the controlled preview selection to
  commit before activation, removing a reproduced ordering flake without changing
  product behavior.

## Responsive and Electron verification

- The existing sidebar/context separators remain draggable and keyboard accessible.
  Wide uses three regions, medium keeps the sidebar with one central surface, and
  compact uses the top-bar focus actions without losing route state.
- The Electron fixture now exercises central navigation rather than the obsolete
  stacked layout. A wide content-width failure exposed an overly shallow CSS
  selector; a compact failure exposed top-bar flex overflow. Both were corrected
  and verified at their individual viewports before the full matrix.
- The final real Electron run covers both spec files and all configured compact,
  medium, wide, and large viewports: `2 files / 15 tests passed`.

## Independent review

- First bounded review: `0 Critical / 5 Important`; all five received exact tests
  and minimal fixes.
- Second bounded review: `1 Important` for the hardcoded Agent retrieval scope; it
  received an exact integration RED/GREEN and deduplicated scope derivation.
- Final bounded re-review verdict: `READY`.

## Final gates

- File panel: `2 files / 9 tests passed`.
- History/status/navigation/App: `4 files / 92 tests passed`.
- Project-file/resource/template services: `3 files / 43 tests passed`.
- Workspace state/shell/sidebar/New Task: `4 files / 54 tests passed`.
- Directly affected Foundation/Contracts/Preload/IPC: `11 files / 299 tests passed`.
- Final combined Renderer regression after all review fixes: `11 files / 161 tests passed`.
- `pnpm typecheck`: passed.
- `pnpm --filter @onepix/desktop build`: passed (Main 1,689 modules, Preload 182,
  Renderer 1,968); only the existing media dynamic/static import warning appeared.
- `pnpm test:renderer-layout`: `2 files / 15 tests passed`.
- `git diff --check`: passed.
- The brief's literal Renderer authority scan matched only existing lexical
  `profile:` substrings in Provider settings. A boundary-aware follow-up scan for
  Node/Electron imports, `"file:`, `root_path`, and `absolutePath` returned zero.

## Safety boundaries

- No direct Node/Electron/filesystem authority entered Renderer production code.
- No absolute/root path crosses the bridge, is reconstructed from labels, or is
  emitted by tests/fixtures.
- No generic IPC, filesystem path join, `file:` URL, blob authority, secret,
  Provider payload, or prompt payload was added.
- Missing projects, unsupported files, expired grants, API failures, and stale
  completions fail closed while leaving relocation/removal and draft recovery
  available.
