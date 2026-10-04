# Standard pipeline Provenance Audit

## Current Status

`pnpm standard-pipeline:audit` is the standalone Standard pipeline local-evidence validator. Its original
Task 14 trusted-lane completion model is historical: the current protected
desktop release workflow does not contain an `standard-pipeline-audit` job and does not use
those old lane records as its release aggregate. Local Standard pipeline evidence remains
useful diagnostic evidence and is never trusted or packaged by this command.

The protected release path is the Release Hardening workflow described below. A capacity,
runner, attestation, target-verification, or audit failure remains a blocker
and is never converted into PASS.

## Commands

Audit the current candidate's local evidence and report missing trusted
evidence:

```bash
pnpm standard-pipeline:audit
```

Audit downloaded GitHub artifacts without copying them into the repository:

```bash
pnpm standard-pipeline:audit -- --trusted /private/tmp/onepix-standard-pipeline-trusted-evidence
```

`--require-complete` remains available for historical evidence sets and fails
when that model is incomplete. The current desktop workflow does not invoke
this command as a final CI job. Without the flag, the command reports blockers
truthfully but exits successfully.

The command writes no report file. It emits one bounded JSON object:

```json
{
  "candidate": "<sha>",
  "complete": false,
  "local": "pass",
  "trusted": "blocked",
  "blockers": ["MEDIA_RESOURCES_TRUSTED_EVIDENCE_MISSING"]
}
```

## Evidence Classes

Local canonical and repeat evidence remains under:

```text
test-results/standard-pipeline/<candidate>/local/
```

The local audit requires the strict five-command canonical record,
`compatibility-contracts` evidence bound to the frozen compatibility manifest,
zero external-I/O attempts for every command, a unique run ID, valid command-log
SHA-256 values, and exactly 20 ordered sequential repeat attempts. The actual
frozen identity is computed from the repository's hash-sealed top compatibility
manifest; the canonical record, every attempt, and the repeat summary must all
equal it. Canonical records, repeat-attempt records, and repeat summaries use
schema version 2. They reject the previous Python-shaped version 1 records
rather than interpreting them as current evidence. The audit rejects
dirty-development overrides and any record marked trusted or packaged.

### Historical trusted Standard pipeline evidence

The old Task 14 implementation generated CI lane records under:

```text
test-results/standard-pipeline/<candidate>/trusted/
```

Its fixed trusted Standard pipeline lanes were:

1. `standard-pipeline-contract`
2. `standard-pipeline-repeat`
3. `standard-pipeline-quick-create-darwin-x64`
4. `standard-pipeline-quick-create-darwin-arm64`
5. `standard-pipeline-quick-create-win32-x64`
6. `standard-pipeline-package-smoke-darwin-x64`
7. `standard-pipeline-package-smoke-darwin-arm64`
8. `standard-pipeline-package-smoke-win32-x64`

The standalone audit retains this lane vocabulary and envelope for explicitly
supplied historical-model evidence; it is not the current desktop workflow's
job graph. Each lane record binds its candidate, fixed check list, timestamps,
status,
referenced-file hashes, GitHub repository, run ID and attempt, job identity,
event, source ref and SHA, workflow ref and SHA, and GitHub-hosted runner
identity. The checked-out candidate is compared with the Actions API
`run.head_sha`; it is not conflated with `GITHUB_SHA` or
`GITHUB_WORKFLOW_SHA`. The record itself has a recomputed SHA-256 payload
digest.

## Historical Standard pipeline Trust Boundary

Trusted acceptance requires all of the following:

- one unique fresh PASS record for every fixed lane;
- the same full candidate commit in local, Media resources, and Standard pipeline evidence;
- valid referenced-file and payload SHA-256 values;
- GitHub artifact attestations signed through GitHub Actions OIDC for the Standard pipeline
  records and every required Media resources gate record, using the fixed desktop workflow
  or the fixed Windows visual workflow for that gate;
- attestation source digest/ref equality with `GITHUB_SHA`/`GITHUB_REF` and
  signer digest equality with `GITHUB_WORKFLOW_SHA`;
- one immutable `verificationResult.signature.certificate` must cross-bind
  workflow ref/SHA, source repository/ref/SHA, GitHub-hosted runner, event,
  run ID, and attempt; fields from separate results or user-controlled
  predicate data cannot be combined;
- GitHub API confirmation of the exact repository, run attempt, producing job,
  candidate, workflow, and successful named steps;
- the API run state must be exactly `in_progress` with a null conclusion
  during the same-run final audit, or `completed` with a successful conclusion
  for a post-run audit; the expected producer job and gate steps must already
  be completed successfully in either state;
- fresh OIDC-attested trusted Media resources gate records from GitHub-hosted producers for
  the same candidate;
- exactly 20 ordered unique PASS attempts in the repeat summary.

The historical audit rejects missing, stale, expired, duplicate,
wrong-candidate, failed,
cancelled, capacity-blocked, invalid-hash, self-hosted, unattested, wrong-job,
wrong-workflow, and local-as-trusted evidence. It reads artifacts in place; it
does not rewrite evidence or promote local files into a trusted directory.

## Current Protected Desktop Workflow

`.github/workflows/desktop-build.yml` now implements the Release Hardening release chain:

1. `local-audit` checks out the requested candidate, provisions the local
   toolchain and target FFmpeg, enforces dispatch policy, creates the release
   candidate, runs `pnpm release-hardening:gate` and `pnpm release-hardening:audit`, and uploads the Release Hardening local
   evidence.
2. `package-target` needs `local-audit`, runs in the protected release
   environment for `darwin-x64`, `darwin-arm64`, and `win32-x64`, verifies and
   packages each target, then checksums, attests, and uploads its target
   evidence. The optional `real-media` job also needs `local-audit` and runs
   only when paid media smoke is explicitly approved.
3. `aggregate-audit` uses `always()` and needs `local-audit`,
   `package-target`, and `real-media`. It downloads all target evidence,
   verifies GitHub attestations, creates the aggregate, and attests the
   aggregate evidence and checksums. Missing or failed prerequisites remain
   visible to the aggregate policy.
4. `publish` needs both `package-target` and `aggregate-audit`, runs only when
   the aggregate succeeds, downloads the verified release bytes, verifies the
   publication request, and publishes the GitHub release.

There is no `standard-pipeline-audit` job in this graph. Changing or decoupling the workflow
itself is separate from the Standard pipeline evidence format documented here.

Quick Create uses only `ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES=1`. The fixture capability
audit requires deterministic operations with `network: false` and `paid:
false`; no paid or network provider credentials are supplied to PR jobs.
