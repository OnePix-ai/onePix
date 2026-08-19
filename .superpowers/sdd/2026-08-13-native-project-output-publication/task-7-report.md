# Task 7 Report: Native build, manifest, packaging, signing, and Linux lane

## Outcome

Implemented the four-target native filesystem guard build/publication pipeline for
`darwin-x64`, `darwin-arm64`, `win32-x64`, and `linux-x64`. The committed policy
pins Rust 1.85.1, protocol 1.1, exact target triples and binary names, the
reviewed source digest, canonical target-manifest schema, executable mode, and a
16 MiB helper limit. Generated helpers and manifests remain ignored under
`.cache/native-fs-guard/` and are not committed.

The implementation also closes the authorized Windows production boundary:
Node uses public `child_process` overlapped stdio; Rust accepts only the fixed
`stdio-input` / `stdio-output` sentinels and resolves them with `GetStdHandle`;
the helper validates pipe type and overlapped semantics. The fixed `verify-self`
command inspects its own module path with Win32 APIs, rejects reparse/non-disk
files and broad-principal writable ACLs (including generic write/all and
extended allow ACE forms), emits one strict bounded canonical record, and is
followed by an immediate digest recheck. No Task 2 publication frames changed.

Packaging places exactly one helper and one manifest outside ASAR. The protected
builder lifecycle is explicitly linearized:

- Windows app-builder-lib 26.15.3 signs `.exe` extra resources during copy;
  `afterPack` then regenerates the manifest from those final Authenticode bytes;
  the outer application and NSIS artifact are signed afterward.
- macOS `afterPack` signs the nested helper first, regenerates the manifest from
  the final signed bytes, and `signIgnore` prevents electron-builder from
  rewriting that helper before the outer app is sealed and notarized.
- Linux regenerates the manifest from the final copied helper without claiming
  FFmpeg/media support.

Release verification derives the fixed packaged helper location for each target,
requires an exact two-file directory, uses bounded no-follow pre/open/post reads,
rejects hardlinks and linked ancestors, applies the separate helper budget in
both creation and validation, and binds helper and manifest directly into
checksums and attestation subjects.

## Authorized release seam expansion

The prior three-target contracts were expanded to four targets in the narrow
aggregate/evidence/release surfaces authorized by the controller:

- `.github/workflows/desktop-build.yml`
- `packages/release/src/{artifact,budgets,evidence}.ts` and focused tests
- `scripts/m8/{aggregate-audit,trusted-evidence}.mjs` and declarations
- `scripts/release/{artifact-manifest,package-policy,release-environment,supply-chain-policy,supply-chain,verify-target}.mjs`
- Windows signature verification, electron-builder configs, affected contract
  tests, notices, and CycloneDX output

macOS notarization and Windows Authenticode remain mandatory. Linux has a
protected Ubuntu 24.04 helper/package/verification/checksum/attestation lane;
existing FFmpeg-dependent lifecycle/startup/performance gates remain macOS and
Windows only until a reviewed Linux FFmpeg source exists.

## TDD evidence

Initial corrected-loader RED, before implementation:

```text
node --test scripts/test/native-fs-guard-build.test.mjs scripts/test/release-package-policy.test.mjs scripts/test/release-verify-target.test.mjs
exit 1; tests 10; pass 0; fail 10
```

Focused review REDs were also observed before their corresponding fixes:

- Windows `.exe` tool names: 1/1 failed with `toolchain path is invalid`.
- Windows ACL source contract: 1/1 failed before extended allow ACE and generic
  rights handling.
- Resolver hardlink: 1/1 failed because resolution incorrectly succeeded.
- Signed-byte manifest ordering: package-policy run had 2 failures (missing
  hook/config and missing final-byte hook implementation).
- Reviewed source hardlink and linked ancestor: both subtests failed before
  no-follow exact handle reads.
- Build cache linked ancestor, symlink leaf, and hardlink leaf: all three
  subtests failed before exclusive atomic publication.
- Release evidence hardlink, linked ancestor, unexpected sibling, and decoy
  assertions all failed before fixed-location bounded reads. The first oversized
  fixture attempt exposed a test-fixture `EACCES`; the fixture mode was corrected
  before the size-budget implementation was accepted.
- Direct helper/manifest attestation coverage: 13/13 trusted-evidence tests
  failed before carrying the validated native observation into the subject set.
- Actual-exit process ownership: the focused Node file failed to load before the
  owned-process runner existed; after implementation, post-spawn error, timeout,
  and overflow regressions all pass even when `kill` throws or returns false.
- afterPack pre-mutation safety: symlink-helper, hardlink-helper, and
  symlink-ancestor cases all failed before the resource path and exact helper
  were validated ahead of `chmod` / `codesign`; the fixed tests also prove the
  signer is never called for these inputs.

Final exact trio result after all review fixes: 45/45 passed.

## Verification

Host: exact `darwin-x64`. Rust commands used only
`/Users/wangyl/.rustup/toolchains/1.85.1-x86_64-apple-darwin/bin/{cargo,rustc}`
with a restricted PATH, Rust 1.85.1, and `--locked`. No dependency or target
download was performed.

- Native source/build policy tests: 24/24 passed.
- Windows native source-contract tests: 4/4 passed.
- Affected release/Desktop Vitest matrix: 11 files, 190/190 passed.
- Rust `fmt --check`: passed.
- Rust `clippy --locked --all-targets -- -D warnings`: passed.
- Sequential Rust full suite: 99/99 passed.
- `pnpm typecheck`: passed.
- `pnpm --filter @onepix/desktop build`: passed.
- `pnpm supply-chain:check`: passed, 263 components.
- Protected workflow policy: passed, 5 jobs / 4 targets.
- `git diff --check`: passed.
- Real local `darwin-x64` build, verify, and smoke: passed; smoke published two
  files and proved no-overwrite.

The exact final trio, final rereview verdict, and final repeated gate results are
recorded below.

## Security review

The first read-only review returned `NOT READY` with one Critical, six Important,
and one Minor finding. All were addressed:

1. signed-helper/manifest ordering;
2. cache publication and verification link safety;
3. bounded identity-stable release reads;
4. fixed packaged helper authority and exact inventory;
5. direct helper/manifest checksum and attestation subjects;
6. broad `GENERIC_ALL` Windows ACL handling;
7. exact no-follow reviewed-source hashing;
8. smoke/protocol actual-exit ownership (Minor).

The earlier in-review Windows `.exe` tool-name and production resolver hardlink
findings were also fixed. The first bounded rereview then found one additional
Important issue: afterPack validated a copied helper only after `chmod` /
`codesign` could mutate an aliased path. The final implementation validates every
resource ancestor plus the helper and manifest through bounded, no-follow,
single-link identity checks before the first mutation. A second bounded rereview
returned `READY` with no remaining Critical or Important finding.

## Claim boundary and generated artifacts

Only the `darwin-x64` helper was built, executed, verified, and smoked locally.
`darwin-arm64`, `win32-x64`, and `linux-x64` build/runtime/signature claims are
CI-only and must be established on their exact protected runners. In particular,
this report does not claim local Authenticode, macOS distribution signing, Linux
media runtime support, or any cross-target execution.

`.cache/native-fs-guard/darwin-x64/{onepix-fs-guard,manifest.json}` and Rust
`target/` outputs are generated/ignored and remain uncommitted. No foreign helper
hash is committed. Production paths cannot be supplied through IPC, task JSON,
settings, Renderer state, environment variables, or request payloads.

## Known non-blocking observations

- The Desktop production build retains the existing Vite warning that
  `media-job.ts` is both statically and dynamically imported.
- An early `supply-chain:update` invocation without the explicit reviewed-output
  acknowledgement failed closed; the approved invocation and subsequent check
  passed with 263 components.
- One earlier concurrent Rust clippy/test run observed a transient lease `Busy`
  failure; the isolated retry and the required sequential full 99-test run passed.
- The helper correctly rejected the macOS `/var/folders/...` temporary lease
  root. Verification/smoke now create fresh roots beneath the repository cache,
  where the real host helper passed.

## Final rerun and rereview

The post-review rerun completed on 2026-08-15:

```text
exact Node trio                 45 passed, 0 failed
affected Vitest matrix         11 files, 190 passed, 0 failed
Rust fmt                       passed
Rust clippy --locked           passed with -D warnings
Rust test --locked             99 passed, 0 failed
pnpm typecheck                 passed
Desktop production build       passed (known Vite warning only)
supply-chain check             passed, 263 components
protected workflow policy      passed, 5 jobs / 4 targets
git diff --check               passed
darwin-x64 build               NATIVE_FS_GUARD_BUILD_PASS
darwin-x64 verify              NATIVE_FS_GUARD_VERIFY_PASS
darwin-x64 smoke               2 artifacts, no_overwrite=1
independent bounded rereview   READY; no Critical/Important remaining
```

At final status inspection, `.cache/native-fs-guard/` and
`native/onepix-fs-guard/target/` were both ignored. Neither generated tree is in
the Task 7 commit set.
