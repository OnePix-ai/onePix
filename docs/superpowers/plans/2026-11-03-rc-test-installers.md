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

Preparation checks: 77 release/version/collector/supply-chain/protected-workflow tests passed, 27 native build-script checks passed, whole TypeScript and the rc.3 production build plus 19 JavaScript checks passed. The reviewed SBOM diff changes only first-party version identities. The broad package-contract run initially used old rc.2 build inputs and was stopped; it is rerunning against the fresh rc.3 build. Native package/startup verification remains mandatory in every CI job before installer upload.

The build-cache directory predicate now treats Windows permission bits as synthetic, while preserving POSIX write-bit checks and all-host link checks. Mandatory native Windows `verify-self` ACL validation is unchanged. Actual Windows execution is still required; this unit-level fix is not a native Windows pass.
