# Native Project Output Publication Design

**Date:** 2026-08-13

**Status:** Approved

**Product:** onePix / 一素

## 1. Purpose

onePix tasks may use a selected project directory as context and may publish
completed artifacts into the managed `生成结果/<task_id>` directory. The
publication must not follow symlinks, escape the selected project, overwrite an
existing task directory, expose a partially committed artifact tree, or delete
unrelated user files during recovery.

Node.js and Electron expose path-based filesystem APIs but do not expose the
directory-handle-relative, atomic no-replace rename primitives needed to meet
that contract across supported desktop platforms. onePix will therefore add a
small standalone Rust executable that supplies only the missing operating-system
primitives. Task meaning, project selection, artifact validation, persistence,
and user-facing policy remain in TypeScript.

This design extends Task 6 of the Project Workspace Foundation plan. It does not
change the approved adaptive UI, project file projection, global workspace, or
JSON task-artifact authority.

## 2. Threat Model and Explicit Limits

### 2.1 Protected behavior

The implementation must fail closed when it encounters:

- path traversal, absolute artifact paths, reserved path segments, symlinks,
  reparse points, mount-point substitution, or unexpected file types;
- a changed project root, project revision, or project removal while a
  publication or project mutation is being committed;
- an existing `生成结果/<task_id>` entry, unless it is a recoverable publication
  carrying the exact durable onePix attempt identity and manifest digest;
- artifact size, count, digest, protocol, runtime, output, process, or recovery
  slot limits;
- replacement of a directory or file detected before the final native
  operation;
- a helper binary whose target, version, hash, permissions, or protocol version
  does not match the packaged manifest.

### 2.2 Security boundary

The design protects against accidental concurrency, stale onePix processes,
filesystem redirection, ordinary replacement races, malformed artifact data,
and untrusted Renderer or model input. It does not claim to defeat an actively
hostile process running continuously as the same operating-system user and
changing directory entries at every syscall boundary. POSIX does not provide a
portable "unlink this name only if it still has inode X" primitive.

Consequently:

- final publication uses a real atomic no-replace rename;
- every ambiguous or identity-mismatched cleanup is retained, never deleted;
- retained staging is bounded by fixed slots and made visible as a recoverable
  maintenance condition;
- automated cleanup is allowed only while the helper still owns a private slot,
  the recorded identities remain unchanged, and every handle-relative check
  succeeds; any error changes the outcome to retained;
- onePix never describes retained cleanup as proof against a malicious same-user
  actor.

This is the strongest coherent cross-platform contract available without adding
an operating-system privilege or sandbox boundary around the project directory.

## 3. User-Visible Contract

For a task whose immutable workspace uses `output_policy: "project"`:

1. onePix publishes the complete ordered artifact set to
   `<project>/生成结果/<task_id>`.
2. The task directory becomes visible as one atomic directory entry after all
   artifacts and the internal publication marker are durable.
3. onePix never replaces an existing `<task_id>` directory.
4. A publication conflict or unavailable project fails task finalization with a
   sanitized error; it never silently falls back to global output.
5. A retained staging slot produces a recoverable maintenance warning and an
   icon action that opens the already-bound project folder. No absolute path is
   sent to the Renderer.

Global tasks retain the existing behavior: artifacts remain in the repository-
owned global space and the native project-output executable is not invoked.

Project context and output destination remain separate. A selected project may
still use `output_policy: "global"`.

## 4. Architecture

### 4.1 Native executable boundary

Create one standalone executable named `onepix-fs-guard` under a focused native
workspace. It has two commands:

- `publish`: acquire a project mutation lease, anchor the canonical project
  root, construct and verify a private staging tree, then atomically publish it
  without replacement;
- `lease`: acquire the same project mutation lease while Main performs project
  relocation, removal, or another root-changing repository mutation.

The executable contains no Agent, Pipeline, provider, Renderer, project naming,
or task-planning logic. It accepts only a strict versioned protocol and validated
identifiers. It never invokes a shell or spawns descendants.

Rust is preferred over an N-API addon because a standalone process:

- does not share Electron's address space;
- does not depend on Node's native module ABI;
- can be given a minimal environment and hard process limits;
- has a smaller JavaScript-to-native interface;
- terminates and releases operating-system locks when its pipe closes.

### 4.2 TypeScript responsibilities

Utility remains responsible for:

- resolving the immutable task workspace and current project record;
- loading the ordered `ArtifactStore` records and bytes;
- validating portable relative paths, artifact count, byte budget, and digests;
- starting one helper under a global no-queue publication permit;
- re-reading the project record after the helper reports that its lease is held;
- streaming a strict manifest and bounded artifact chunks;
- translating closed native failures into sanitized task finalization failures;
- recording the durable publication attempt and success receipt.

Main remains responsible for project picker, creation, relocation, removal, and
folder-open actions. Relocation and removal acquire the native `lease` command
before reading and mutating the project repository. This linearizes root-changing
operations against publication without sharing paths or raw handles with the
Renderer.

Application continues to buffer `pipeline.completed` until the completion port
returns. Exactly one durable terminal event is published, including mixed
completed-event followed by failed or cancelled execution outcomes.

### 4.3 Cross-process project lease

The native executable locks a repository-owned, fixed-name lock file derived
only from a validated `project_id`. POSIX uses an advisory exclusive file lock;
Windows uses `LockFileEx`. Main and Utility both use this mechanism.

Publication ordering is:

1. Utility reads the project record and starts `onepix-fs-guard publish` with the
   trusted canonical root, expected project revision, task ID, attempt ID, and
   repository-owned lease directory.
2. The helper acquires the project lease and opens the project root without
   following a link or reparse point.
3. The helper reports `lease-acquired` with the opened root identity.
4. Utility re-reads the project record. A changed revision, root, or missing
   project aborts before artifact streaming.
5. The lease stays held until publication succeeds, safely aborts, or the helper
   exits.

Project relocation and removal acquire `lease`, then re-read the record before
applying their expected-revision mutation. A parent crash closes the control
pipe; the helper exits and the operating system releases the lock.

### 4.4 Lease liveness and mutation fence

The `lease` command uses protocol `1.1`. After `lease-acquired`, the TypeScript
client sends one strictly sequenced `keepalive` frame every 500 milliseconds and
waits for the matching `lease-alive` frame before scheduling the next one. There
is never more than one keepalive in flight. Publication remains on the same
protocol version but does not emit keepalive frames because its existing frame
stream already proves parent liveness.

Keepalive traffic resets only the helper's two-second idle-frame deadline. It
does not reset the ten-minute whole-process deadline. Pipe closure, a malformed
or missing acknowledgment, an idle or total timeout, or helper exit permanently
marks the opaque lease authority lost. The client stops its timer, aborts a
lease-bound signal, waits for the actual child exit, and releases the global
permit exactly once. It never reports a lost lease as released.

Durable publication intents record protocol `1.1`. A pre-existing `1.0`
development intent is treated as a foreign binding and fails closed; it is not
rewritten, adopted, or used to infer filesystem ownership.

The Main wrapper receives a runtime-opaque lease guard containing only the
aborted signal and an asynchronous `verifyActive()` fence. `verifyActive()` is
serialized with the automatic keepalive loop and succeeds only after a fresh
native `lease-alive` acknowledgment. Relocation verifies the guard after the
folder picker, after canonicalization, after the repository re-read, and
immediately before the repository mutation. Removal verifies after the
repository re-read and immediately before its mutation. A lost guard causes a
sanitized failure with zero new repository mutations or file-grant
invalidations. The operation is still awaited; lease loss is never implemented
as `Promise.race`, so an abandoned picker or mutation cannot continue outside
the wrapper's ownership.

This is a liveness fence, not an operating-system transactional fence around the
TypeScript repository call. It proves that the native helper held the lock when
the final acknowledgment was produced and closes all deterministic timeout and
observed-exit paths. An unobservable process failure in the instruction window
after that acknowledgment and before the repository mutation remains outside
the cross-process protocol's guarantee; moving the repository mutation into the
native helper would be a separate architecture change.

## 5. Native Filesystem Protocol

### 5.1 Transport

The parent launches the packaged executable directly with `shell: false`, a
minimal scrubbed environment, closed extra descriptors, bounded stdin/stdout,
and no inherited `NODE_OPTIONS`, `NODE_PATH`, provider credentials, or user
shell configuration.

Communication uses newline-delimited JSON with:

- an exact `protocol_version` of `1.1`;
- exact key allowlists for every frame;
- monotonically increasing frame sequence numbers;
- exact artifact index, relative path, byte count, and digest binding;
- a maximum line size and maximum aggregate helper output;
- bounded base64 chunks no larger than 256 KiB decoded;
- a single terminal `committed`, `retained`, or `failed` frame.

Unknown keys, duplicate phases, missing indexes, reordered chunks, inconsistent
metadata, trailing frames, malformed UTF-8/JSON, or early success close the
session and fail publication.

### 5.2 Platform primitives

All traversal begins from an opened root handle and rejects symbolic links,
reparse points, and unexpected types.

- **Linux:** `openat`/`mkdirat`/`fstatat` with no-follow rules and
  `renameat2(..., RENAME_NOREPLACE)` for the final directory entry.
- **macOS:** `openat`/`mkdirat`/`fstatat` with no-follow rules and
  `renameatx_np(..., RENAME_EXCL)` for the final directory entry.
- **Windows:** directory handles opened with reparse-safe flags, identity checks
  through file ID information, and a handle-based rename request whose replace
  flag is false. Unsupported filesystems or semantics fail closed.

Every artifact is created exclusively inside the private staging slot, streamed
once, flushed, reopened, and checked for type, size, digest, and single-link
status. Directories are flushed from leaves to the staging root where the
platform supports it. The helper then performs one no-replace rename of the
complete staging directory to `<task_id>`.

The no-replace rename is the publication linearization point. No fallible
post-commit check may cause rollback or deletion of the now-public task
directory. After that syscall succeeds, the helper reports `committed`; a lost
response is recovered from the durable attempt marker rather than by deleting or
overwriting the final directory.

## 6. Durable Attempt and Recovery Model

Before starting the helper, Utility writes a repository-owned publication intent
containing:

- schema and protocol version;
- `task_id`, `project_id`, and expected project revision;
- a cryptographically random attempt ID;
- the canonical manifest digest, artifact count, and total bytes;
- the fixed recovery slot number;
- state `prepared`, `committed`, or `retained`.

The intent is internal Persistence data and never enters Renderer contracts.
The staging tree contains an internal marker with the attempt ID and manifest
digest. The marker is not treated as authority on its own; it must match the
repository-owned intent.

The project output directory contains a fixed private staging parent with 32
atomically reserved slots. Reservation uses exclusive slot creation under the
anchored output handle. The cap is therefore atomic across onePix processes.

Recovery rules are:

- a committed final directory with an exact current intent and exact manifest
  may complete a lost-response replay without overwriting it;
- an existing final directory without that exact intent is a conflict;
- a private slot whose attempt and identities are exact may be cleaned while
  still under a live helper's exclusive control;
- any mismatch, timeout, protocol error, uncertain process termination, failed
  cleanup syscall, or changed identity changes the intent to `retained`;
- retained slots are never automatically adopted by prefix or content and are
  never automatically recursively deleted on a later run;
- when all 32 slots are occupied, new project publication fails closed with a
  maintenance error and the project folder-open action remains available.

This bounds automatic recovery authority and prevents onePix from deleting a
user-created lookalike directory.

## 7. Process Lifecycle and Resource Bounds

A module-global, cross-instance, no-queue permit limits concurrent native
publication helpers. The default is four, and tests inject smaller limits. A
request above the limit fails before opening the project, reading artifacts, or
starting a process.

The permit covers helper spawn, lease acquisition, artifact streaming, native
commit or retention, child exit, and durable intent update. It is released once
and only once.

Timeout and cancellation use a cooperative abort frame first. If the helper does
not exit within the short shutdown deadline, the parent terminates the single
helper process and waits for its exit. Because the helper has no descendants,
there is no orphan worker that can mutate after the permit is released. A forced
termination marks the attempt retained.

The helper independently enforces:

- maximum artifact count: 16,384;
- maximum decoded artifact chunk: 256 KiB;
- maximum aggregate publication bytes: the existing ArtifactStore publication
  budget, never a caller-supplied larger value;
- maximum relative path bytes: 4,096, with each segment at most 255 UTF-8 bytes;
- maximum runtime and idle-frame interval;
- maximum protocol input and diagnostic output;
- exactly one active project lease and publication attempt per process.

## 8. Agent Batch Rollback

Agent Batch workspace binding is fixed in the same foundation task because a
partial bind can otherwise leave an immutable workspace that blocks the same
deterministic task ID.

The binder retains an opaque aggregate ownership receipt until every root and
child workspace is either accepted or deleted. On create failure it:

1. attempts every owned deletion in reverse order;
2. records which receipts were consumed and which remain retryable;
3. preserves the original creation error as the primary failure;
4. attaches a sanitized cleanup failure classification without exposing paths;
5. prevents overlapping or double use of the aggregate receipt;
6. allows an exact later retry to finish only the retained owned cleanup.

Cleanup failure is never swallowed and ownership authority is never replaced by
plain task IDs.

## 9. Packaging and Supply Chain

The native workspace uses a repository-pinned Rust toolchain and committed
`Cargo.lock`. Dependencies are limited to the platform FFI crates required for
system calls; all versions and features are exact and included in license and
SBOM generation.

Build outputs are placed in a target-specific repository cache and never in the
application ASAR. `electron-builder` packages exactly one helper under a fixed
resources path for:

- macOS x64;
- macOS arm64;
- Windows x64;
- Linux x64.

The release manifest records target, helper protocol version, byte size, and
SHA-256. Utility and Main resolve only the expected packaged resource through
one shared trusted desktop client. They verify the manifest and digest before
spawn and reject missing, unexpected, wrong-target, group/world-writable POSIX,
or unsafe Windows ACL/reparse-point binaries. Owner-writable application
resources are not treated as hostile because the explicit threat model does not
claim protection from a continuously malicious same-user process. macOS
signing/notarization and Windows signing include the helper. Linux gains an
explicit build and verification lane before Linux is declared a supported
release target.

The repository commits the native source policy and manifest schema, not hashes
for foreign-platform binaries. Each protected target build generates one
canonical target manifest from the exact binary it built; that manifest and
binary are packaged and signed together, then recorded in release evidence.

Development tests may inject an explicitly trusted helper path through a narrow
test-only dependency. Production code cannot accept a path from IPC, settings,
environment variables, task JSON, or Renderer state.

## 10. Testing Strategy

### 10.1 Rust tests

Native unit and integration tests cover:

- strict protocol decoding and exact frame state transitions;
- segment validation, traversal rejection, link/reparse rejection, and root
  identity checks;
- exclusive slot reservation and the 32-slot cross-process cap;
- artifact size/digest/type/link validation;
- atomic no-replace final publication;
- existing-target conflicts and lost-response recovery;
- normal cleanup versus retained ambiguity;
- lease exclusion between publish and relocate/remove;
- cooperative abort, forced termination, and lock release.

Platform-specific tests run on their native CI runner and use deterministic
hooks immediately before the final no-replace syscall and before cleanup
operations.

### 10.2 TypeScript tests

Desktop tests use a controlled fake native executable and real platform helper
tests where available. They cover:

- binary target/hash/protocol verification and scrubbed environment;
- exact parent receive-state machine, artifact indexes, frames, and timeouts;
- global no-op behavior and no helper spawn;
- project revision recheck after lease acquisition;
- relocation/removal exclusion;
- permit denial before filesystem, artifact, or process work;
- retained intent on timeout, malformed frames, forced kill, and ambiguous
  cleanup;
- committed replay without overwriting;
- task finalization ordering and exactly one durable terminal event;
- Agent Batch partial creation and partial cleanup retries.

### 10.3 Packaging tests

Each release target verifies:

- exactly one correct helper is packaged outside ASAR;
- the packaged bytes match the signed release manifest;
- the executable starts with an empty/minimal environment and reports protocol
  `1.1`;
- a smoke publication succeeds on the runner filesystem;
- an existing target remains unchanged;
- license, SBOM, signing, and target evidence include the helper.

## 11. Error Handling and Observability

Native errors cross the boundary only as a closed versioned code and bounded
diagnostic category. User-facing messages distinguish:

- project moved or changed;
- existing output conflict;
- retained recovery requiring attention;
- recovery capacity full;
- unsupported filesystem semantics;
- unavailable or invalid native helper;
- generic publication failure.

No absolute path, artifact contents, environment value, file identity, native
error string, or provider secret enters task events or Renderer IPC. Internal
logs use the existing redaction and bounded-output rules.

## 12. Acceptance Criteria

The native publication extension is complete when:

- project artifacts become visible only through one atomic no-replace final
  directory publication;
- project relocation/removal and publication are mutually excluded by the same
  cross-process lease and revalidate revision after acquisition;
- a pre-existing task directory is never replaced or deleted;
- no helper follows a symlink/reparse point or escapes the opened project root;
- ambiguous cleanup is retained and bounded instead of deleting a replacement;
- helper timeout or parent failure cannot leave a descendant process mutating;
- global output never invokes the helper;
- Agent Batch rollback retains exact retryable ownership and does not swallow
  cleanup failures;
- macOS x64/arm64, Windows x64, and Linux x64 native tests and packaging
  verification pass;
- focused Application, Utility, Main, Persistence, release, typecheck, desktop
  build, and diff checks pass;
- an independent security review reports no remaining Critical or Important
  findings within the explicit threat model.
