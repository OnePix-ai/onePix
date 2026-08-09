# M5E Release Evidence Completion Audit

Updated: 2026-08-03

## Status Meanings

M5E uses three deliberately separate completion statements:

- **Implemented:** the source, tests, evidence schemas, local runner, and audit
  exist in the candidate. This does not prove that the final candidate ran them.
- **Locally verified:** a clean, committed candidate has passed `pnpm m5e:gate`
  and the independent `pnpm m5e:audit` reports `LOCAL_PASS`.
- **Trusted complete:** the same candidate has passed the manually dispatched
  GitHub release workflow, every required subject and wrapper attestation has
  verified, and the required-trusted audit reports `TRUSTED_EVIDENCE_PASS`.

At this document revision the implementation and focused local tests exist, but
the final clean-candidate gate has not yet been sealed and the trusted workflow
has not run. The honest current trusted status is
`TRUSTED_EVIDENCE_BLOCKED`. M5 is not complete until both remaining runs pass.

## Authoritative Local Gate

Provision the current host, commit every tracked change, and run exactly:

```bash
pnpm install --frozen-lockfile
pnpm electron:install
pnpm ffmpeg:provision -- --target darwin-arm64
pnpm ffmpeg:verify -- --target darwin-arm64
git status --short --branch
pnpm m5e:gate
pnpm m5e:audit
git status --short --branch
```

Use the actual host target in place of `darwin-arm64`. The release matrix is
exactly `darwin-x64`, `darwin-arm64`, and `win32-x64`.

The gate records eleven ordered phases under
`test-results/m5e/<candidate>/local`: check, legacy source implementation characterization, Provider
contracts, fixture matrix, coverage, repeat, Electron E2E, desktop build,
package verification, native smoke, and production scan. Evidence is bound to
one committed `HEAD`, safe snapshot, generation, phase order, SHA-256 chain,
and 24-hour freshness. Coverage requires at least 85% lines and 80% branches;
twenty repeats must contain 220 exact passing assertions, zero external
connections, and zero paid operations.

Before trusted evidence exists, a valid local audit must report the two distinct
dimensions `LOCAL_PASS / TRUSTED_EVIDENCE_BLOCKED`. Running an individual test,
coverage wrapper, repeat wrapper, or audit cannot promote an unsealed candidate
to `LOCAL_PASS`.

## Secret And Budget Setup

The only repository secret used by the media release lane is
`DASHSCOPE_API_KEY`. Configure it through the authenticated GitHub CLI prompt so
the value is not placed in source or shell history:

```bash
gh secret set DASHSCOPE_API_KEY --repo OnePix-ai/onePix
gh secret list --repo OnePix-ai/onePix
```

The manual workflow input `approve_paid_media_smoke` is the cost authorization.
`false` must produce `BUDGET_BLOCKED` with zero Provider calls. Set it to `true`
only once, for the final candidate, because an accepted submission can incur at
most one paid video operation and must never be retried automatically.

## One Final Manual Workflow

After the clean local gate passes and the branch is pushed, dispatch the exact
candidate once:

```bash
gh workflow run desktop-build.yml \
  --ref codex/m2-deterministic-core \
  -f candidate_sha=$(git rev-parse HEAD) \
  -f approve_public_distribution=false \
  -f approve_paid_media_smoke=true
```

Ordinary pushes and pull requests must not run an M5E job. The manual run must
reuse the existing package and M5A contract evidence, then produce M5E local and
media evidence for the same candidate. Trusted completion requires all three
native package targets: `darwin-x64`, `darwin-arm64`, and `win32-x64`.

## Retention And Attestation

`NO_GENERATED_MEDIA_RETAINED` is a release rule, not a best-effort cleanup. The
media lane may download and decode generated video only in its temporary work
area. Before upload it must delete generated media and retain exactly the
redacted media subject and wrapper JSON. Those records exclude prompt text,
raw Provider response, URLs, request or task identifiers, local paths, and the
`DASHSCOPE_API_KEY` value.

Download the completed run, verify the M5E subjects against this repository,
then run the required-trusted audit:

```bash
gh run download <run-id> --dir trusted-evidence
gh attestation verify trusted-evidence/m5e-local-gate-subject.json \
  --repo OnePix-ai/onePix
gh attestation verify trusted-evidence/m5e-media-subject.json \
  --repo OnePix-ai/onePix
pnpm m5e:audit -- \
  --evidence trusted-evidence \
  --trusted trusted-evidence \
  --require-trusted
```

The audit also verifies each wrapper, the exact GitHub repository/workflow/run
identity, candidate SHA, all M5A package attestations, and terminal media status.
Missing, stale, budget-blocked, skipped, failed, mismatched, or unattested
evidence remains `TRUSTED_EVIDENCE_BLOCKED`; none is treated as PASS.
