# File context search and compact picker implementation plan

> Execution: implement inline in the current suitable checkout.

**Goal:** Put compact import/reference actions in one footer row and provide
keyword search above the shared file tree in the context picker and right pane.

**Architecture:** Reuse the existing native-indexed, paginated `listFiles` port.
Search discovers metadata in unopened directories, retaining opaque node IDs,
scope/revision checks and the existing permission/selection path. Cache complete
branches during a search; cancel discovery on close/scope changes and invalidate
on file notifications. Filter names/relative paths case-insensitively, preserve
ancestors, and restore the normal lazy tree when the query is cleared.

**Constraints:** No new filesystem or IPC access, dependencies, mandatory user
steps, automatic preview, or changes to reference permissions. Keep other resource
pickers unchanged. Search, heading and footer stay outside the scrolling tree.

- [x] Add failing renderer tests for unopened/paginated matches, clearing and
  cached query changes, stale scope/revision, file invalidation and failed search.
- [x] Add a focused Electron layout check for compact footer alignment, visible
  search controls, tree scrolling and viewport bounds.
- [x] Implement sequential metadata discovery through the bounded native port and shared search
  input in `ProjectFileTree`, with concise loading/error/empty states.
- [x] Add a context-only popup class and compact action footer; localize labels.
- [x] Run affected renderer tests, the focused layout checks, TypeScript and
  desktop build. Omit full E2E, paid generation, packaging and release gates:
  this change only affects file selection/search and its presentation.
- [x] Independent review, including supplied-revision and API-replacement cache
  regressions. Both issues reproduced with failing tests and fixed.

Integration uses the existing user authorization to commit, merge and push.

## Verification evidence

- Final affected renderer checks: 5 files, 116 tests passed. An earlier parallel
  attempt lost a worker; the unchanged final source passed with one worker.
- Focused Electron checks: 4 passed, covering 390px/1280px picker geometry and
  right-pane scrolling with/without output. Screenshots inspected. The fixture
  enables durable tasks so this checks the current picker, not the import fallback.
- Strict TypeScript and desktop build passed. Independent final review and
  `git diff --check` clean.
- Development verification only; no Candidate/trusted release evidence claimed.
