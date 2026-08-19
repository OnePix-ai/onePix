# Task 7 report — Utility ownership, strict IPC, and Preload API

Status: **DONE / READY**

## Scope

Added Renderer-safe managed-library contracts, correlated Utility transport,
trusted Main IPC routes, and the closed `OnePixApi.library` surface. Production
composition injects the one existing Utility-owned `LibraryManagementService`
into the runtime and does not construct a second service or write queue.

Controller-authorized minimal extensions synchronized the workspace lockfile,
the existing IPC/API exact-set tests and Renderer API fixtures, Utility
production injection, and Electron main/Preload source-only dependency sealing.
No Renderer production component, persistence implementation, legacy source,
or `progress.md` was changed.

## Contract and authority boundary

- Six strict human routes cover list, get, mutate, approve, deny, and history.
  Renderer mutations never accept actor, origin, approval proof, timestamps,
  audit digests, paths, roots, or storage namespaces. Utility derives the
  trusted `human` actor and record metadata.
- List queries are strict and cap pages at 100 records. Details and mutation
  results parse Memory content, Knowledge content, and declarative Skill
  manifests through the existing secret-safe managed schemas.
- Audit projection contains only actor, action, timestamp, result, and digests;
  it excludes record IDs, record bodies, event IDs, paths, and namespaces.
- Skill validation issues are reduced to the five stable reviewed codes. Unsafe
  internal diagnostics cannot cross the Utility event, IPC response, or
  Preload validation boundaries.
- Renderer packaged references are strict: IDs use the bounded library-record
  identifier and versions are valid contract versions capped at 64 characters.
  The same safe projection is used by drafts, details, summaries, and mutation
  results; absolute paths and oversized values fail closed.

## Correlation, lifecycle, and resource bounds

- `LibraryUtilityClient` uses fixed 30-second read timeouts and five-minute
  mutation/approval timeouts. It validates commands, retains issued IDs to
  suppress reuse, correlates exact success type or failure operation, rejects
  generation disposal, and ignores stale or duplicate events.
- Caller abort and timeout terminalize the Main promise and send the existing
  duplicate-command cancellation signal. Navigation/destroy invalidation
  aborts every sender-owned library request, suppresses late settlement, and
  returns only generic trusted-boundary failures.
- Main caps active pending requests at 64 before ID allocation or dispatch.
  Utility independently caps underlying active operations at 64 and holds the
  slot until the real service Promise settles. Duplicate cancellation only
  suppresses a response and cannot free a slot early or flood the serialized
  write queue.
- Utility retains at most 4,096 issued request IDs. Disposal removes listeners,
  timers, and pending ownership without allowing old-generation events to
  satisfy later requests.

## Singleton write ownership and release sealing

- Utility production constructs `LibraryManagementService` exactly once. The
  Agent library port and human runtime receive that same instance. Its existing
  service-level queue serializes `mutate`, `approve`, and `deny` across both
  callers.
- Main owns and disposes one correlated client. Preload validates every request
  before invoke and every response after invoke, with fixed domain-safe error
  text that never includes input, parser diagnostics, provider details, or
  filesystem data.
- Electron main and Preload bundle `@onepix/library-management`; the Preload
  source-only runtime closure also seals `@onepix/skills` and `@onepix/tools`.
  An independent electron-vite Preload-only build produced a 457,108-byte
  bundle with zero bare `@onepix/*` imports/requires; the only external module
  was Electron, matching the package policy that excludes `node_modules`.

## TDD and review evidence

- Initial absolute-Vitest RED: contracts failed 6/6 and the client module was
  absent. Contract/client GREEN reached 10/10; runtime ownership then moved from
  2/2 RED to 6/6 GREEN; Main IPC/Preload moved from five transport failures to
  152/152 GREEN.
- Production singleton wiring regression was RED, then passed with exactly one
  `new LibraryManagementService` and injection of that instance into runtime.
- Review-driven bounds RED reproduced four failures: unsafe packaged-reference
  drafts/details and unbounded 65th Main/Utility operations. The fix reached
  15/15 GREEN and additionally proves duplicate cancellation cannot release a
  Utility execution slot early.
- Release-seal RED/GREEN independently proved and closed each exact missing
  Preload/main source-only dependency: library-management, skills, and tools.
- Specification reviewer: **READY** after bounded re-review of safe packaged
  reference projections and all Task 7 requirements.
- Quality/security reviewer: **READY** after fixing both Important bounds
  findings and validating the complete Preload bundle closure. No Critical or
  Important finding remains.

## Fresh verification

- Task 7 exact suite: 7 files, 275/275 passed with one worker.
- Adjacent real `LibraryManagementService`, Utility library service, and
  correlated client suite: 3 files, 60/60 passed with one worker.
- Electron toolchain exact suite: 6/6 passed.
- Full workspace TypeScript through the established absolute compiler: exit 0.
- `git diff --check`: exit 0.
- The requested `pnpm vitest` command was attempted first. Offline dependency
  reconstruction retried registry access and failed with DNS `ENOTFOUND`, so
  the established absolute Vitest and TypeScript entries were used.
- A full desktop build reached 1,698 transformed modules but the M5A
  candidate-root guard correctly rejected the fallback `.pnpm` symlink into
  `/Users/wangyl/Code/onePix`; this is the same offline dependency-layout
  limitation, not a source compile failure. The Task 7-sensitive Preload target
  was built independently and scanned successfully as described above.
- Two broader Renderer tests remain stale outside Task 7 behavior: they expect
  Templates/Global files to be visible on the default task-only surface. The
  new `library` API exact-key assertion itself passes, and no Renderer
  production code was changed in this task.

This report does not modify the controller-owned `progress.md`.
