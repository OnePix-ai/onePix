# onePix Engineering Guide

## Identity

- Product name: `onePix`
- Chinese name: `一素`
- npm scope: `@onepix/*`
- Desktop application ID: `ai.onepix.desktop`

Do not introduce alternate spellings such as `OnePix`, `onePIX`, or `One Pixel` in product-facing copy.

## Upgrade and Source Boundaries

- Use the existing data directories, storage layout, and protocol versions for feature changes. Add or remove fields and content within the current contracts as needed. Introducing a replacement directory or a new protocol version requires an explicit user request.

onePix distributes release candidates through GitHub Releases. Upgrades may replace internal contracts, storage formats, and implementations directly; reproducing obsolete behavior or supporting old and new product runtimes in parallel is not a requirement. Preserve the product capabilities and experience constraints below. This policy supersedes historical compatibility requirements in earlier repository design documents.

Preserve user source files and generated media. Retire incompatible local task state non-destructively; permission to break compatibility does not authorize clearing user data.

The legacy source implementation maintained outside this repository remains read-only. Do not modify or delete it. The application must not bundle or invoke the legacy runtime.

## Product Experience Constraints

- Except for the Settings page, keep user-facing capabilities in sync across the UI and CLI. A human using the UI and a third-party Agent using the CLI must be able to perform the same operations with the same scope, permissions, validation, versioning, outcomes and recovery rules. Share the application services. Ship corresponding CLI commands, Skill documentation and parity tests with UI changes. Represent dialogs and visual controls through explicit inputs and structured results.
- Build on the existing page navigation, layout, and short interaction paths. Add necessary controls, previews, and status within current surfaces; do not make major layout changes or relocate the styles, knowledge, skills, and settings entries.
- Preserve one-click video creation and the existing plan-review-approve-execute-pipeline path. Interactive creation with stage previews and repeated feedback is an additional workflow, not a replacement for those capabilities.
- Keep one-click creation free of mandatory plan or stage review. Once a plan is approved, execute within its authorized scope without adding mandatory stage confirmations. Interactive creation follows its selected stage review policy.
- Share current work/artifact contracts, resources, and the deterministic media kernel across these workflows. Product workflow choices are not legacy runtime compatibility modes.

## Architecture Rules

- Domain, application, pipeline, model-port, and Agent contracts must not depend on Electron, React, provider SDKs, or concrete storage implementations.
- Renderer code cannot access Node.js, arbitrary IPC channels, provider secrets, FFmpeg, or unrestricted filesystem APIs.
- Agent planning, retrieval, tools, and skills sit above the deterministic pipeline kernel and cannot bypass it.
- JSON task artifacts remain the first-release source of truth.

## Development Rules

- Use pnpm workspaces and strict TypeScript.
- Follow test-first development for runtime behavior.
- Keep package exports narrow and version runtime schemas with Zod.
- Replace obsolete compatibility assertions alongside the corresponding behavior change with tests for the current product requirements. Keep relevant correctness, security, and reliability coverage; do not bulk-refresh golden artifacts merely to hide regressions.

## Verification Rules

- During TDD, run the smallest focused failing test and its direct regression set.
- For a small, localized bug fix, run only the affected unit tests and direct
  regressions. Do not run `pnpm verify:task` or full suites by default.
- Expand verification only for meaningful cross-module risk, changes to the
  affected verification systems, or an explicit user request.
- Do not run full E2E, packaging, Release Hardening, Agent Creation, performance,
  stability, or supply-chain evidence gates for a localized fix unless the
  change directly affects those systems or the user requests them. A broad
  verifier classification alone does not justify expanding a simple fix.
- After the final code change, rerun the affected checks; earlier results do not
  cover subsequently changed code.
- Report executed and omitted checks with reasons. Development verification is
  not Candidate or trusted release evidence.
