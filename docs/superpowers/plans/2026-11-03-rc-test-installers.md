# RC test installers implementation plan

**Goal:** Deliver downloadable `0.1.0-rc.3` native test installers from the current main source.
**Architecture:** Independent manual CI with read-only repository permissions; ordinary unsigned packaging plus native verification; exact artifacts/checksums/source metadata.
**Spec:** docs/superpowers/specs/2026-11-03-rc-test-installers-design.md

- [x] Inspect existing release, signing, native-runtime and package-verifier boundaries; verify GitHub runner/CLI availability and existing RC assets.
- [x] Prepare the next RC version using `release:version`; update/review first-party version inventory only.
- [x] Implement and test artifact collection: exact native target/version, Git SHA, inventory, physical files, streaming hashes, fresh output, mutation/corruption refusal, real CLI.
- [x] Review the test-only workflow/configuration and direct release/package regressions. Preserve protected signing/publication policy.
- [ ] Commit and push main, dispatch the exact version/source SHA, monitor every native job, and fix demonstrated target build failures with direct regressions.
- [ ] Download successful artifacts, verify checksums/build identities, and report native verification results and any incomplete target explicitly.

The supported initial matrix is `darwin-x64`, `darwin-arm64`, `win32-x64`. Linux scope remains pending user clarification; do not describe these as three operating systems.

Preparation checks: 77 release/version/collector/supply-chain/protected-workflow tests passed, 27 native build-script checks passed, whole TypeScript and the rc.3 production build plus 19 JavaScript checks passed. The version preparation SBOM diff changed only first-party version identities. The broad package-contract run exposed a fixture still declaring rc.2 after a fresh rc.3 build; it now reads the current manifest version independently of the strict verifier. Native package/startup verification remains mandatory in every CI job before installer upload.

The build-cache directory predicate now treats Windows permission bits as synthetic, while preserving POSIX write-bit checks and all-host link checks. Mandatory native Windows `verify-self` ACL validation is unchanged. Actual Windows execution is still required; this unit-level fix is not a native Windows pass.

First native run `41605208081` from `4ce7b5ac9f9b4e0fa153d5b1747c5af5a427d3b4` failed and is retained as failed evidence. ARM passed native-helper/media checks but exposed host-dependent Canvas source attribution; Windows reached Cargo output validation; Intel packaged successfully but the verifier rejected standard framework aliases when invoked directly on the app root. Fix these demonstrated defects with direct regressions before rerunning every target from one new main commit.

Canvas metadata attribution is now installation-independent after strict installed-manifest validation. The reviewed regenerated inventory still contains 405 components; the only SBOM change adds reviewed-source attribution to Darwin x64. Notices use the same neutral truthful source-attribution wording for all eleven Canvas variants. All 59 Canvas/license/supply-chain regressions passed after regeneration.

Cargo staging now accepts a bounded regular hardlinked compiler output and copies its bytes into independent single-link publication files. Cache, manifest, and native verification policies remain strict. The exact former generic error was reproduced with real hardlinks; 29 builder checks pass. Diagnostics now identify file-type, link-count, size, and identity failures without printing file contents.

macOS framework verification now recognizes the direct `onePix.app` root and compares canonical roots, while requiring each unchanged standard alias to resolve to that framework's exact physical `Versions/A` entry. New tests reject redirects, escapes, broken links, and cycles. After the final source changes, 132 package/framework/collector/policy tests and whole TypeScript passed, with independent review finding no blockers. The wider package/document regression run passed 544 tests with one conditional skip; it began before the final framework edit, whose 107 direct framework/package regressions were rerun after that edit. The new native CI run is still required. Unrelated full unit/E2E/release-evidence suites were not repeated for these packaging-only changes.
