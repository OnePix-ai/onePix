# M4 Provenance Audit

## Current Status

M4 is **blocked**, not complete.

- The Task 14 checkpoint source has not yet run the full candidate-bound local
  verification sequence.
- No genuine same-candidate trusted M3 evidence has been downloaded and
  verified. The required blocker is `M3_TRUSTED_EVIDENCE_MISSING`.
- No complete set of same-candidate trusted M4 lane evidence has been
  downloaded and verified.
- Existing failed July 24 GitHub checks are not trusted PASS evidence.
- A GitHub budget or runner-capacity failure remains a blocker and is never
  converted into PASS.

This status changes only after the reviewed candidate runs the local sequence
and fresh GitHub evidence passes this audit. Local evidence is useful but is
never trusted evidence.

## Commands

Audit the current candidate's local evidence and report missing trusted
evidence:

```bash
pnpm m4:audit
```

Audit downloaded GitHub artifacts without copying them into the repository:

```bash
pnpm m4:audit -- --trusted /private/tmp/onepix-m4-trusted-evidence
```

CI adds `--require-complete` so a blocked report fails the final audit job.
Without that flag, the command still reports blockers truthfully but exits
successfully so a local verification sequence can record the expected trusted
evidence blocker.

The command writes no report file. It emits one bounded JSON object:

```json
{
  "candidate": "<sha>",
  "complete": false,
  "local": "pass",
  "trusted": "blocked",
  "blockers": ["M3_TRUSTED_EVIDENCE_MISSING"]
}
```

## Evidence Classes

Local canonical and repeat evidence remains under:

```text
test-results/m4/<candidate>/local/
```

The local audit requires the strict five-command canonical record,
`compatibility-contracts` evidence bound to the frozen compatibility manifest,
zero external-I/O attempts for every command, a unique run ID, valid command-log
SHA-256 values, and exactly 20 ordered sequential repeat attempts. Canonical and
repeat-attempt records use schema version 2: they reject the previous
Python-shaped version 1 record rather than interpreting it as current evidence.
It rejects dirty-development overrides and any record marked trusted or
packaged.

CI lane records are generated under:

```text
test-results/m4/<candidate>/trusted/
```

The fixed trusted M4 lanes are:

1. `m4-contract`
2. `m4-repeat`
3. `m4-quick-create-darwin-x64`
4. `m4-quick-create-darwin-arm64`
5. `m4-quick-create-win32-x64`
6. `m4-package-smoke-darwin-x64`
7. `m4-package-smoke-darwin-arm64`
8. `m4-package-smoke-win32-x64`

Each lane record binds its candidate, fixed check list, timestamps, status,
referenced-file hashes, GitHub repository, run ID and attempt, job identity,
event, source ref and SHA, workflow ref and SHA, and GitHub-hosted runner
identity. The checked-out candidate is compared with the Actions API
`run.head_sha`; it is not conflated with `GITHUB_SHA` or
`GITHUB_WORKFLOW_SHA`. The record itself has a recomputed SHA-256 payload
digest.

## Trust Boundary

Trusted acceptance requires all of the following:

- one unique fresh PASS record for every fixed lane;
- the same full candidate commit in local, M3, and M4 evidence;
- valid referenced-file and payload SHA-256 values;
- GitHub artifact attestations signed through GitHub Actions OIDC for the M4
  records and every required M3 gate record, using the fixed desktop workflow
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
- fresh OIDC-attested trusted M3 gate records from GitHub-hosted producers for
  the same candidate;
- exactly 20 ordered unique PASS attempts in the repeat summary.

The audit rejects missing, stale, expired, duplicate, wrong-candidate, failed,
cancelled, capacity-blocked, invalid-hash, self-hosted, unattested, wrong-job,
wrong-workflow, and local-as-trusted evidence. The final `m4-audit` CI job
depends on the desktop workflow's Windows M3 producer and downloads its
same-run `visual-windows` artifact alongside the other evidence. It reads
artifacts in place; it does not rewrite evidence or promote local files into a
trusted directory.

Every Task 14 job activates exact pnpm `11.7.0` with
`pnpm/action-setup@v4` before `actions/setup-node@v4` performs its
`pnpm-lock.yaml`-keyed store cache lookup.

Quick Create uses only `ONEPIX_M4_FIXTURE_CAPABILITIES=1`. The fixture capability
audit requires deterministic operations with `network: false` and `paid:
false`; no paid or network provider credentials are supplied to PR jobs.
