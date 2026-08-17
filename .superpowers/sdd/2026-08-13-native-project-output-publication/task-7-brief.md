## Task 7: Native build, target manifest, packaging, signing, and Linux lane

**Base:** `88743fa0b35e6be874236d0266ec461e3676fe5d`

**Primary files:**
- Create `scripts/native-fs-guard/{build,manifest,verify,smoke}.mjs`
- Create `scripts/test/native-fs-guard-build.test.mjs`
- Create `resources/native/onepix-fs-guard/policy.json`
- Modify root/Desktop package scripts and both electron-builder configs
- Modify `.github/workflows/desktop-build.yml`
- Extend release package/target/supply-chain/trusted-evidence policies and tests
- Extend `packages/release` size budgets and tests

**Required behavior:**
- Exact runtime targets: `darwin-x64`, `darwin-arm64`, `win32-x64`, `linux-x64`.
- Exact Rust triples and pinned Rust `1.85.1`; `cargo build --locked --release --target` with `shell:false`, explicit cwd, bounded output, minimal environment, and no host fallback.
- Build cache contains one exact target binary and one canonical generated target manifest. Generated binaries/manifests are not committed.
- Committed policy fixes protocol `1.1`, target allowlist, binary names, target-manifest schema, and size/permission rules without foreign-platform hashes.
- Verification rejects missing/wrong target, wrong digest/size/version/protocol, symlink/non-regular/hardlink/writable POSIX or unsafe Windows reparse/ACL state, duplicate/unexpected files, and unsupported host execution.
- Smoke uses a fresh temporary project root, publishes two files, and proves existing-target no-overwrite.
- Electron packaging places exactly one helper plus target manifest outside ASAR. The helper participates in macOS/Windows signing, Linux target verification, notices, CycloneDX/SBOM, checksums, attestation, trusted evidence, and a separate `native_fs_guard` release-size budget.
- CI adds protected Ubuntu 24.04 `linux-x64` and pinned Rust/native build-test-verify-smoke steps for every existing macOS/Windows target; cross-target runtime claims remain CI-only.
- Linux policy must not weaken existing macOS notarization or Windows Authenticode requirements.

**TDD gates:**
1. Record a genuine RED from:
   `node --test scripts/test/native-fs-guard-build.test.mjs scripts/test/release-package-policy.test.mjs scripts/test/release-verify-target.test.mjs`.
2. On this `darwin-x64` host, build and verify exactly `darwin-x64`; do not claim foreign-target runtime success.
3. Run the native build tests, release package/target tests, affected release budget/supply-chain tests, desktop build, `pnpm typecheck`, and `git diff --check`.
4. Perform a security/supply-chain self-review and independent read-only review before commit.

**Commit:** `build: package native filesystem guard`

Do not edit, stage, or commit the controller-owned SDD ledger. Report exact RED/GREEN evidence and platform limitations in `task-7-report.md`.
