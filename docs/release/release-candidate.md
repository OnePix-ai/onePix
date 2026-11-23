# Release Candidate Runbook

This runbook prepares an immutable onePix candidate for protected publication.
Local verification produces local evidence. See the [installer and update guide](update-channels.md#public-installer-updates) for the prerelease download and upgrade flow.

## Preconditions

- Use Node and pnpm versions pinned by the repository.
- Install with `pnpm install --frozen-lockfile` and provision the current target
  runtime as described in the root README.
- Start from `main` in the canonical `OnePix-ai/onePix` repository.
- Keep `HEAD` committed and the worktree empty. The Release Hardening gate fails closed on a
  dirty or changing candidate.
- Confirm no onePix, Electron, FFmpeg, Playwright, Vite, fixture-server, mounted
  DMG, or installer process from an earlier run remains.

## Prepare The Version

Choose exactly one channel:

- `rc` uses a version such as `0.1.0-rc.1`.
- `stable` uses a version such as `0.1.0`.

Check an already prepared version:

```bash
pnpm release:version -- 0.1.0-rc.1 rc --check
```

To change the root and desktop versions atomically, first use a clean worktree:

```bash
pnpm release:version -- 0.1.0-rc.1 rc --write
```

Review and commit that version change before continuing. If dependency or
reviewed binary inputs changed, run `pnpm supply-chain:check`. Update checked-in
inventory only after review:

```bash
pnpm supply-chain:update -- --accept-reviewed-output
```

## Verify The Local Candidate

Run focused checks while iterating. Once the candidate is committed and clean,
run the complete gate once:

```bash
pnpm release-hardening:gate
pnpm release-hardening:audit
```

The gate succeeds only with the exact final marker:

```text
RELEASE_HARDENING_GATE_LOCAL_PASS phases=12
```

The audit must report `LOCAL_PASS / TRUSTED_DEFERRED`. Local evidence is stored
under `test-results/release-hardening/<candidate-sha>/local/`, is canonical JSON, and is bound
to the current 40-character commit SHA. A changed `HEAD`, stale report, missing
phase, wrong file mode, process leak, or regenerated package invalidates it.

## Create The Manifest And Tag

For local inspection, write the ignored candidate manifest inside the
repository:

```bash
pnpm release:candidate -- --channel rc --output test-results/release-hardening/candidate.json
```

Protected publication additionally requires an annotated or lightweight tag
named exactly `v<version>` that resolves to the same candidate SHA. Set
`RELEASE_REQUIRE_TAG=1` when validating that protected precondition. Never move
or reuse a release tag and never overwrite an existing asset with different
bytes.

## Protected Dispatch

The final remote run is intentionally deferred until Agent Creation and the final
post-Agent-Creation Release Hardening gate are complete. When the protected workflow is activated, its manual
inputs must bind the exact candidate SHA, version, channel, signing approval,
and optional paid-media approval. The `onepix-release-approval` Environment must
approve the run. A fork, non-main ref, tag mismatch, missing target, changed
artifact digest, or post-verification rebuild stops publication.

The three package targets are exactly `darwin-x64`, `darwin-arm64`, and
`win32-x64`. Each target builds once; verification, lifecycle checks,
attestation, aggregation, and publication reuse those same manifest-bound
bytes.

Within each target job, the order is fixed: build, package, native target
verification, protected lifecycle, update fixture, startup, paired performance,
long-run stability, target evidence collection, attestation checksum creation,
and attestation. Native verification writes a canonical private
`target-verification.json` that binds the public signature observation to every
distributable artifact digest. The collector accepts that file through
`verification_path`; it does not accept caller-supplied signature or
notarization claims.

After collection, run `trusted-evidence.mjs write-checksums` against the
candidate and canonical target record. Pass only the resulting mode-0600
`subjects.sha256` to `actions/attest` through `subject-checksums`, then attest
`target.json` separately through `subject-path`. The aggregate creator likewise
writes `aggregate-subjects.sha256`; attest that list first and
`aggregate.json` second. Never synthesize subject names or digests in workflow
shell code.

## Retention And Stop Conditions

Retain the candidate manifest, local gate, update fixture report, three target
verification records, three target records, aggregate record, artifact
manifests, public signature observations, and attestations for the release
retention period. Do not retain private keys, credential paths, passwords,
notarization request bodies, provider payloads, or generated paid media.

Stop immediately on any identity, digest, signature, lifecycle, update,
performance, cleanup, or evidence mismatch. Fix the owning source, add a
regression test, create a new commit, and restart from the new candidate.

See also [signing and notarization](signing-and-notarization.md), [lifecycle and
rollback](lifecycle-and-rollback.md), and [update channels](update-channels.md).
