# Task 10 report — configuration acceptance and full regression gate

Status: **IMPLEMENTED / TASK-SCOPE READY; REPOSITORY GATES HAVE DOCUMENTED EXTERNAL FAILURES**

## Scope

Extended the deterministic real-Electron fixture and added the two Task 10
acceptance specifications for managed libraries, themes, persisted panel
widths, and pinned configuration navigation. The final acceptance covers all
nine flows in the brief, including real Agent-actor fixture actions, cited
Knowledge retrieval, active Skill catalog resolution, restart persistence,
width clamping/no-clobber, and wide/medium/compact long-project layouts.

The controller authorized these minimal Task 1-9 defect corrections when the
acceptance gate exposed them:

- `LibraryWorkbench` clears a stale detail error after a later selected-detail
  read succeeds.
- `KnowledgeWorkbench` supports local document create/edit/delete and CAS
  conflict retry, inherits the parent collection scope, requires equal scopes
  for the retrievable projection, and uses a native modal dialog with initial
  focus, Escape/cancel, Tab wrapping, and trigger-focus restoration.
- `SkillWorkbench` restores a disabled packaged projection instead of offering
  another disable action.
- Compact drawer CSS keeps only the left drawer's outer overflow hidden so its
  project list scrolls below pinned configuration navigation; the right drawer
  retains its own scrolling.
- The direct component/CSS tests and necessary English/Chinese labels were
  updated. Existing Provider and Update Electron specs now enter the fixed
  Settings navigation surface before retaining their original assertions.

No transport, persistence, Main IPC, Preload `OnePixApi`, packaged resource,
or controller-owned `progress.md` implementation was changed.

## Deterministic fixture and security boundaries

- Agent Memory upsert/delete and Skill draft/activate are initiated only by a
  fixed Electron test-host control channel. Human Renderer mutation calls are
  never re-labeled as Agent calls. Approval denial leaves the Memory record and
  revision unchanged; Skill activation remains unavailable until approval.
- A bounded test-host-only diagnostic projection reports Agent audit summaries,
  cited retrieval chunks, and active Skill IDs. It is sent to the test runner's
  Main-process hook and is not added to `window.onePix`; no Node, filesystem,
  path, credential, or arbitrary IPC authority is exposed to the page.
- Fixture list/mutation/draft/settings ingress rejects unknown keys, invalid
  enums/scopes/revisions, secret-bearing nested keys or strings, over-limit
  UTF-8 text, malformed manifests, and unsafe JSON. The exact 32,768-byte
  Memory boundary is accepted while 32,769 bytes is rejected.
- Portable Skill schemas mirror the production 256 KiB, 8,192-node,
  256-key, 1,024-array-item, raw-depth-192, semantic-depth-64 limits and the
  supported keyword/type/dialect/format/regexp/required/enum/bounds/
  properties/items rules. Unknown Pipelines and unsupported retrieval scopes
  receive stable issues and fail closed at activation and active-catalog
  projection.
- Packaged Knowledge and Skill fixture data has exact JSON parity with the
  repository resources. The test runner reads original resource bytes before
  and after disable/restore and compares the Buffers; file bytes and paths are
  never projected into the Renderer.

## Acceptance mapping

1. Human global/project Memory create, edit, search, filter, and confirmed
   delete are exercised in real Electron.
2. A test-host Agent upsert appears as `Agent added`; Agent delete creates a
   bounded approval summary, denial preserves the exact record, and audits
   retain the Agent actor.
3. All three packaged Creative briefing documents return deterministic cited
   chunks; local override, disable/removal from retrieval, and exact restore
   are asserted.
4. Local Knowledge collection/document CRUD and a concurrent CAS conflict keep
   the local draft through explicit retry.
5. Agent Skill unknown-Tool validation, human correction, Agent activation
   request, human approval, and active-catalog entry are asserted. Unknown
   Pipeline and invalid retrieval scope records cannot activate or resolve.
6. Packaged Skill manifest JSON matches the real resource and its original
   bytes remain unchanged across disable/restore.
7. System theme follows OS light/dark; fixed Light/Dark do not; preference
   restores after restart.
8. Sidebar/context widths restore after restart, clamp on a smaller viewport,
   and preserve simultaneous language/theme writes.
9. Configuration navigation stays pinned while a long project list scrolls at
   wide, medium, and compact layouts.

## TDD and review evidence

- Library stale-detail correction: RED 1/6, then GREEN 6/6.
- Knowledge local document/CAS behavior: RED 2/10, then GREEN 10/10.
- Disabled packaged Skill restore: RED 1/10, then GREEN 10/10.
- Compact drawer isolation: RED 1/15, then GREEN 15/15.
- Knowledge scope/modal accessibility regression reproduced before the focused
  Knowledge suite returned 10/10.
- Agent test-host diagnostics first failed by timing out with no snapshot; the
  Memory Electron flow then passed after the fixed host control was added.
- Nested `auth`, `private_key`, and `access_key` settings were first accepted
  (`false, false, false`) before normalized recursive rejection made the
  Memory Electron flow pass.
- Unsupported portable schema and Skill semantic tests first failed 2/2:
  `root_path` was accepted and unknown Pipeline upsert returned `applied`.
  After the bounded semantic implementation, both Electron tests passed 2/2.
- Independent specification bounded re-review: **READY**, no remaining proven
  Critical/Important findings.
- Independent quality/accessibility/security bounded re-review: **READY**, no
  remaining proven Critical/Important findings.

## Fresh task-scope verification

- Prescribed library/theme suites plus the direct workspace CSS suite:
  16 files, 163/163 tests passed.
- Configuration/Theme/Provider/Update real-Electron acceptance: 8/8 passed in
  35.1 seconds. The six Task 10 cases include the nine brief flows; the two
  migrated existing specs retain Provider and Update coverage.
- Full workspace TypeScript through the established absolute compiler: exit 0.
- Agent Skill artifact check: `AGENT_SKILLS_CHECK_PASS manifests=7`.
- Migration self-contained policy scan: exit 0; output contains only recognized
  repository process-artifact reports.
- Fixture syntax check: exit 0.
- `git diff --check`: exit 0.
- The exact production authority/secret scan from the brief: no matches
  (`rg` exit 1).

## Complete repository gate classification

The standard `pnpm typecheck` entry was attempted and allowed to finish. Before
TypeScript ran, pnpm's supply-chain check retried the offline npm registry for
29 minutes and failed: 612 lockfile entries were scanned and 458 could not be
verified because of `ENOTFOUND`. The established absolute compiler subsequently
passed, as reported above.

The full absolute Vitest run completed in 562.02 seconds:

- files: 349 passed, 26 failed, 2 skipped;
- tests: 6,566 passed, 282 failed, 50 skipped.

Failures were classified with isolated reruns rather than attributed to Task
10: worktree dependency realpaths outside the M5A candidate root; sandbox
`listen EPERM` in Provider/HTTP/Update/Download/Comfy tests; missing/invalid
FFmpeg inventory; dirty-candidate/M9 evidence gates; existing stale M4 Linux,
task-start workspace, M8 supply-chain/scan, and renderer-layout media-selector
expectations; plus two aggregate-pressure timeouts. The two pressure failures
passed in isolation (`renderer-app` 65/65 and `project-file-service` 29/29).
A broad desktop isolation run passed 116 files and 1,614 tests with only the
same project-file-service five-second aggregate timeout remaining.

The absolute desktop build transformed all 1,703 modules, then the existing
M5A build-input policy rejected
`/Users/wangyl/Code/onePix/node_modules/.../json-dup-key-validator/index.js`
because that shared offline dependency is outside this worktree's candidate
root. No Task 10 source or test error preceded that environment boundary.

This ignored report does not modify the controller-owned `progress.md`.
