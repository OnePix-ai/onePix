# onePix User Data and Installer Isolation Design

**Status:** Approved for implementation planning

**Date:** 2026-08-17

**Product:** onePix (`ai.onepix.desktop`)

## Decision Summary

onePix will store every authoritative user setting and all application-owned
runtime data below one fixed, lowercase directory in the current operating
system user's home directory:

- macOS: `/Users/<user>/.onepix`
- Windows: `C:\Users\<user>\.onepix`

The application will not treat Electron's default `userData` directory as an
authoritative onePix data source. Electron may continue to use its own
`userData` directory for framework-owned Chromium state, but clearing that
directory must not remove onePix settings, provider profiles, credentials,
tasks, or cache.

The installation directory is program-owned and replaceable. `~/.onepix` is
user-owned. Installation, upgrade, rollback, reinstall, and uninstall must not
create, overwrite, merge, rename, move, or delete anything below `~/.onepix`.
Only the running application may change that directory in response to an
explicit user action or an application operation initiated by the user.

This is a zero-to-one storage design. It provides no compatibility with the
current Electron `userData` layout, no migration, and no alternate-case path
lookup.

## Goals

1. Give all onePix-owned user data one stable cross-platform root.
2. Separate configuration, durable task data, and recreatable cache.
3. Make the installer lifecycle incapable of damaging user-owned data.
4. Keep provider credentials encrypted and separate from non-secret settings.
5. Centralize path derivation so Main and Utility cannot invent competing
   storage locations.
6. Fail closed without resetting or silently relocating invalid data.
7. Prove lifecycle preservation on real macOS and Windows package artifacts.

## Non-goals

- Migrating or importing files from Electron's current `userData` directory.
- Reading legacy `settings.json`, `providers.json`, `credentials.bin`, or
  `provider-credentials.bin` paths.
- Deleting ignored legacy data that happens to remain on a machine.
- Preserving manual edits made inside the application installation directory.
- Introducing SQLite as the task or settings source of truth.
- Adding a user-selectable data root.
- Designing a future settings-schema migration mechanism.

## Current State

The current Desktop process resolves `app.getPath("userData")`. It stores
`settings.json`, `providers.json`, `provider-credentials.bin`, and the legacy
`credentials.bin` directly at that root. Electron and Chromium also place
framework state at the same root.

The Utility process separately derives `onepix/tasks`, `onepix/batches`,
`onepix/media-workspaces`, `onepix/agent`, and
`onepix/workflow-mappings.json` below that root. Main independently derives
some of the same paths. A legacy settings-and-credential migration still runs
at startup.

This mixes configuration with framework state, splits onePix state across two
levels, duplicates path authority, and retains compatibility behavior that is
outside the zero-to-one scope.

## Authoritative Layout

The only authoritative onePix tree is:

```text
~/.onepix/
├── config/
│   ├── settings.json
│   ├── providers.json
│   ├── credentials.bin
│   └── backups/
│       ├── settings.json.previous
│       └── providers.json.previous
├── data/
│   ├── tasks/
│   ├── batches/
│   ├── agent/
│   └── workflow-mappings.json
└── cache/
    └── media/
```

### `config/`

- `settings.json` contains application settings such as locale and execution
  preferences.
- `providers.json` contains provider instances, aliases, selected models,
  defaults, endpoints, and non-secret editable configuration.
- `credentials.bin` contains only system-encrypted credential records.
- `backups/` contains the previous valid non-secret settings files. It is not a
  general version-history system.

Secrets must never appear in either JSON file or its backup. Credential
deletion is an explicit user action; removed secrets must not remain in a
persistent backup.

### `data/`

- `tasks/` remains the JSON task-artifact source of truth. It contains task
  runs, checkpoints, events, provider snapshots, artifact manifests, imported
  resources, intermediate durable artifacts, and final outputs.
- `batches/` contains batch summaries.
- `agent/` contains Agent sessions, traces, documents, and memory.
- `workflow-mappings.json` contains user workflow mappings.

### `cache/`

- `media/` contains recreatable media workspaces and temporary media results.
- The application may add or replace cache entries while carrying out a
  user-initiated task.
- Cache deletion requires an explicit user-confirmed command. There is no
  automatic eviction in this scope.
- Cache cleanup must never traverse into `config/` or `data/`.

## Electron Boundary

Electron's default `userData` directory remains framework-owned and
non-authoritative. onePix services must not persist settings, provider state,
credentials, task artifacts, Agent data, workflow mappings, or onePix media
cache there.

Clearing Electron `userData` may remove Chromium caches or window-framework
state, but onePix must still load all authoritative state from `~/.onepix`.
The installer retention rule for `~/.onepix` does not depend on Electron's
`deleteAppDataOnUninstall` implementation; that option remains disabled as an
additional guard.

## Path Authority

Desktop Main owns a single storage-layout module. In production it obtains the
current process user's home directory from the operating system and appends the
literal lowercase name `.onepix`. `~` is documentation shorthand and is never
passed to a filesystem or shell API.

The module returns one immutable layout object containing every path in the
authoritative tree. It is the only production location that may append
`.onepix`, `config`, `data`, or `cache` to a parent path.

Main passes the validated absolute root to Utility. Utility derives its paths
through the same layout contract and rejects a mismatched or untrusted root.
Renderer receives neither the root nor any unrestricted filesystem API.

Production has no environment variable, command-line option, or settings field
that can redirect the root. Tests inject a temporary home through explicit
test dependencies rather than a production override.

The technical directory name is always `.onepix`. Product-facing copy remains
`onePix`. `.onePix`, `.ONEPIX`, and other variants are not searched, read, or
migrated.

## Root and File Safety

On first launch, Main creates the root and its required directories with
current-user-only permissions where the platform supports POSIX modes. On
Windows, the directory inherits the logged-in user's profile ACL; credential
confidentiality must still rely on Electron safe storage rather than filesystem
permissions alone.

The application fails closed when:

- the home directory is unavailable or not writable;
- `.onepix` exists but is not a normal directory;
- `.onepix` itself is a symbolic link, junction, or reparse-point redirect;
- a managed configuration file is not a regular file or has an unexpected
  link identity;
- a relative path, traversal segment, NUL, alternate root, or overlong bounded
  component reaches the layout boundary.

An operating-system-managed or enterprise-redirected home directory is
allowed. The application rejects redirects at the `.onepix` boundary rather
than rejecting legitimate parent-directory redirection.

Paths may contain spaces and Unicode. Production code uses path and filesystem
APIs exclusively and never interpolates these paths into shell commands. Task
identifiers and storage depth remain bounded to avoid Windows long-path
failures.

No failure may cause fallback to Electron `userData`, a temporary directory,
the installation directory, or a legacy path.

## Bootstrap and No-compatibility Policy

When `~/.onepix` does not exist, the running application creates the
authoritative tree. Default configuration files are created exclusively: the
operation succeeds only while each target is absent.

When the root already exists:

- existing managed files are loaded and validated without rewriting them;
- a missing managed file may be created without changing any sibling;
- an invalid or unsupported file is preserved byte-for-byte and reported;
- startup never repairs an invalid file by writing current defaults;
- legacy locations and alternate-case roots are not inspected.

The current migration service and legacy credential service are removed. Their
tests are replaced with tests proving there is no legacy read or write path.
Old files that happen to exist remain untouched and unused.

Any future persisted-schema change requires a separate reviewed design. This
scope does not add version fallback or automatic migration.

## Configuration Commit Semantics

Only an explicit user setting operation may modify a configuration record.
Background startup and installer lifecycle phases are read-only once the
authoritative files exist.

For `settings.json` and `providers.json`, a save operation:

1. snapshots and validates the complete proposed value;
2. creates a current-user-only temporary regular file in the same filesystem;
3. writes bounded canonical bytes and synchronizes the file;
4. preserves the previous valid bytes in the corresponding backup path;
5. atomically replaces the target;
6. synchronizes the containing directory where supported;
7. removes only its own stale transaction file after a verified commit.

If any step fails, the last committed target remains authoritative. Startup
does not automatically restore a backup; restoration requires an explicit user
decision in a separately authorized operation.

Provider settings and credential changes retain their existing prepared
transaction, Utility validation, persistence, activation, and rollback
boundaries. They use the new paths without weakening snapshot or credential
isolation. `credentials.bin` is atomically replaced with encrypted bytes but
does not retain deleted secrets in a long-lived backup.

## Error Handling

Storage failures map to fixed, typed error codes. Renderer receives a safe
message describing the affected category, such as settings, providers,
credentials, tasks, or cache. It does not receive secret bytes, raw file
contents, arbitrary filesystem exceptions, or unrestricted paths.

Invalid configuration never becomes an empty configuration and never triggers
automatic default creation. Provider and task execution remain disabled until
the invalid authoritative state is resolved.

Cache-clean commands are Main-owned, user-confirmed, root-bounded operations.
They revalidate the target immediately before deletion and fail closed on
links, identity changes, or a target outside `cache/`.

## Installer and Package Lifecycle

The install root contains only replaceable application code and bundled
resources. User-editable state is never copied into that root.

### Windows

- NSIS remains a per-user install.
- The production installer does not allow selection of an arbitrary install
  directory that could overlap the user-data root.
- `deleteAppDataOnUninstall` remains `false`.
- No NSIS script, packaged resource, uninstall hook, or update hook references
  or writes `.onepix`.
- Upgrade and rollback replace only install-root contents.

### macOS

- DMG/ZIP installation and replacement affect only the application bundle.
- There is no post-install, update, rollback, or uninstall hook that writes the
  user's `.onepix` directory.
- Bundled templates, workflows, FFmpeg, skills, licenses, and application code
  remain below the application bundle resources directory.

### All lifecycle phases

- The installer never creates initial onePix configuration; first application
  launch does.
- Reinstall is equivalent to replacing program-owned files.
- Rollback does not roll back user configuration.
- Uninstall removes the application but retains the entire `.onepix` tree.
- Manually edited files inside the install root are program-owned and are not
  preserved. User-editable features must not write there.

## Verification Strategy

All runtime behavior is implemented test-first.

### Path and storage tests

- exact macOS and Windows home-to-root projections;
- lowercase `.onepix` authority and alternate-case non-discovery;
- spaces and Unicode in user homes;
- traversal, NUL, symlink, junction/reparse-point, hard-link, and identity-swap
  rejection;
- missing-root bootstrap and exclusive default-file creation;
- existing-file byte preservation on startup;
- invalid-file fail-closed behavior with zero rewrite;
- write interruption at every atomic commit phase;
- settings/provider backup behavior and credential non-retention;
- Electron `userData` deletion with onePix state still loadable;
- explicit cache cleanup restricted to `cache/`.

### Installer and package tests

- package inventory contains no user-data seed or `.onepix` write target;
- production source scan contains no installer hook targeting `.onepix`;
- Windows NSIS policy is per-user, fixed-install-root, and retains app data;
- macOS application replacement has no user-home mutation hook;
- install-root and `.onepix` roots cannot be equal or nested in lifecycle test
  plans.

### Real lifecycle gates

Both real Windows and macOS release jobs create a seeded `.onepix` tree with
configuration, encrypted fixture bytes, task data, and cache data. They record
a closed manifest containing relative paths, file kinds, modes where stable,
sizes, and SHA-256 digests.

The manifest must remain identical after each phase:

1. initial install;
2. application launch with an already initialized root and no user mutation;
3. upgrade;
4. failed-upgrade rollback;
5. reinstall;
6. uninstall.

The lifecycle gate also verifies that no new file was injected into the seeded
tree. A separate application test verifies that an explicit user save changes
only its authorized configuration files and that explicit cache cleanup changes
only `cache/`.

## Acceptance Criteria

The design is complete when all of the following are true:

- `~/.onepix` is the only authoritative onePix root on macOS and Windows.
- All onePix settings, provider profiles, encrypted credentials, task data,
  Agent data, workflow mappings, and onePix media cache use the approved tree.
- Electron `userData` contains no authoritative onePix data.
- No legacy storage migration or fallback remains in production.
- Main and Utility share one validated layout authority; Renderer receives no
  filesystem capability.
- Existing configuration is never automatically reset, merged with defaults,
  or rewritten during startup or package lifecycle operations.
- Install, upgrade, rollback, reinstall, and uninstall preserve the complete
  seeded `.onepix` manifest byte-for-byte.
- Only explicit user-authorized operations can modify configuration or clear
  cache.
- The entire relevant test, package, typecheck, self-contained, and real
  platform lifecycle matrix passes independent review with zero Critical and
  zero Important findings.
