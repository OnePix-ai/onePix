# Development verification

onePix uses change-aware verification to keep the edit-test loop proportionate
without changing any release-evidence requirements. The levels have separate
authority:

| Level | Command | When to use it | Authority |
| --- | --- | --- | --- |
| Focused | Direct Vitest or Playwright command | During TDD | Developer feedback only |
| Task | `pnpm verify:task` | Once after the final task change | Development completion evidence |
| Integration | `pnpm verify:full` | PR, merge queue, main, or scheduled validation | Integration preflight |
| Candidate | Existing milestone and release gates | Clean committed candidate or approved release | Existing local-fresh/trusted evidence |

## Commands and base selection

```bash
pnpm verify:changed [-- --base <ref>] [--explain]
pnpm verify:task [-- --base <ref>] [--explain]
pnpm verify:full [-- --explain]
```

Use a direct focused command for the smallest failing test and its direct
regression set during TDD. After the final code change, run `pnpm verify:task`
once. `verify:changed` and `verify:task` currently share the same planner;
their distinct names communicate feedback versus completion intent.

For changed/task modes, the base resolves as explicit `--base <ref>`, then a
locally resolvable `origin/main`, then `main`, and finally `HEAD`. The verifier
does not fetch from the network. `verify:full` does not accept `--base`.

`--explain` prints the deterministic plan and executes nothing. A normal run
prints that plan before the first command, then writes its report. Unknown flags,
missing base refs, malformed Git output or plans, and unknown command IDs fail
closed before command execution.

## Scope, escalation, and Candidate boundaries

Documentation-only work normally runs `git diff --check` and any mapped
documentation contracts. Agent package changes select package tests,
Agent-related contracts, and typecheck. Agent Utility, Main, Preload, or IPC
work selects focused Desktop tests, typecheck, a desktop build, and Agent
Planning E2E. Provider registry or settings work selects focused Provider tests,
typecheck, and the relevant Provider Settings E2E. Templates, fonts, visual
fixtures, and visual baselines select template checks and visual E2E.

Shared contracts, persistence schemas, and deterministic Pipeline boundaries
select deterministic-core and affected-consumer tests plus typecheck. Electron
startup, navigation, session isolation, global E2E fixtures, Playwright config,
or an unclassified production path escalate to broader Integration checks;
global E2E changes select complete E2E. Changes to lockfiles, workspace or
builder configuration, release, packaging, supply-chain, or verification and
quality-gate implementation escalate to Integration. All listed high-risk
changes escalate to Integration. Only `pnpm-lock.yaml`,
`scripts/quality/release-hardening/**`, and `scripts/quality/agent-creation/**`
currently add explicit Candidate requirements.

Task planning never starts a Candidate gate. Candidate gates still require their
current clean committed candidate. When a Candidate-sensitive path changes, the
plan records the exact command in `candidate_requirements` (for example,
`pnpm release-hardening:gate`); report it and run it only at that existing
clean-candidate boundary. Ordinary tasks must not run full E2E, packaging,
Release Hardening, Agent Creation, performance, stability, or supply-chain
evidence gates unless the verifier escalates, the task changes those systems, or
the user requests them.

## Development report and completion notes

Every non-explain run writes
`test-results/development-verification/latest.json`. Its versioned schema
includes `schema_version`, `mode`, `base`, `head`, `dirty`, `changed_paths`,
`scopes`, `escalation`, `candidate_requirements`, `commands`, and
`local_status`; each command records its executable, arguments, reasons,
timestamps, duration, exit code, and status. Its fixed `trust_scope` is
`development-feedback-v1`.

The report contains no command output, environment values, credentials, file
contents, or provider responses. It is ignored development output and is not
accepted as release, trusted, package, or supply-chain evidence. Completion
notes list the verification level, executed checks, omitted checks with reasons,
and any Candidate requirement. A code change after a passing Task verification
invalidates that result.

`verify:full` is an Integration preflight, not a release gate: it runs
repository-wide static and unit checks and complete E2E, but does not mint or
replace package, supply-chain, stability, or trusted release evidence. Existing
Candidate commands and their release documentation remain authoritative for
release work.
