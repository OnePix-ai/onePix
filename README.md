# onePix / 一素

> 沧海一粟，万象一素。

onePix is the Electron + React + TypeScript successor to Pixelle-Video. It preserves the existing deterministic video-creation behavior while introducing typed provider adapters and an Agent-ready planning layer.

## Status

Migration is in progress. M1 Electron Foundation and M2 Deterministic Core are
complete. M3 media and template rendering remains in exit-gate review. M4
implementation and candidate-bound local gates exist, but M4 is not complete:
the reviewed Task 14 candidate has not run its full local sequence and genuine
same-candidate trusted M3/M4 GitHub evidence is absent. The trusted milestone
audit is therefore blocked, including `M3_TRUSTED_EVIDENCE_MISSING`; failed,
expired, or GitHub budget/capacity-blocked lanes are never counted as PASS.
M5-M9 are not complete. See
`docs/development/m4-audit.md` for the evidence contract. The existing
`../Pixelle-Video` repository remains the Python reference implementation until
the compatibility gates in
`docs/superpowers/specs/2026-07-11-electron-typescript-migration-design.md` are
satisfied.

## Product Naming

- Product: `onePix`
- Chinese name: `一素`
- npm scope: `@onepix/*`
- Desktop application ID: `ai.onepix.desktop`

## Architecture

```text
React Renderer
  -> typed Preload IPC
  -> Electron Main
  -> Utility Process: deterministic pipelines, providers, persistence, FFmpeg
  -> sandboxed RenderWindow: template rendering
```

Agent planning, memory, retrieval, tools, and skills sit above the deterministic pipeline kernel and cannot bypass it.

## Development

- [Python characterization and migration referee](docs/development/characterization.md)

Electron 43 installs its native binary explicitly rather than from a dependency
`postinstall` hook. Provision a clean checkout before running the gates:

```bash
pnpm install --frozen-lockfile
pnpm electron:install
pnpm ffmpeg:provision -- --target darwin-x64
pnpm check
pnpm test:m2
pnpm test:m2:coverage
pnpm test:m3
pnpm build
```

Use `darwin-arm64` on Apple Silicon and `win32-x64` on 64-bit Windows. Start the
current desktop workbench in development mode with `pnpm dev`.

The M2 gate verifies all eight frozen M0 Golden fixtures by indexed SHA-256 before
parsing, enforces package import boundaries with the TypeScript compiler API, and
requires at least 90% Domain/Pipeline lines, statements, and functions with 85%
branches.

### M5A provider verification

The M5A provider gate is offline and permits only exact `127.0.0.1` fixture
connections:

```bash
pnpm test:m5a
pnpm test:m5a:coverage
pnpm test:m5a:canonical
pnpm test:m5a:repeat
pnpm m5a:audit
```

M5A reports two separate evidence dimensions. `LOCAL_PASS` means the schema-2
canonical run, 20 fresh sequential attempts, package scan, candidate snapshot,
and repository toolchain policy all passed in the controlled local checkout.
It never implies trusted CI status. `TRUSTED_EVIDENCE_PASS` requires a distinct,
same-candidate GitHub Actions contract record and all three native package
records from the exact workflow `run_id` and `run_attempt`, with every wrapper,
summary, scan, and package subject verified through GitHub attestations.
Without those downloaded CI artifacts, a successful local audit reports
`LOCAL_PASS / TRUSTED_EVIDENCE_BLOCKED`.

The real Text Provider smoke is never part of a normal gate. It runs only when
`ONEPIX_LIVE_TEXT_PROVIDER=1` and `ONEPIX_LIVE_TEXT_ORIGIN`,
`ONEPIX_LIVE_TEXT_MODEL`, and `ONEPIX_LIVE_TEXT_API_KEY` are all set:

```bash
pnpm vitest run tests/smoke/providers.smoke.spec.ts
```

Its result contains only provider/model/adapter identity, PASS/FAIL phase,
token counts, and duration. It does not retain the prompt, output, key, or full
provider response. A skipped or incomplete smoke is not trusted audit evidence.

## Packaging

Unsigned M1 desktop packages are built from the Electron output only. The current-host
package gate uses the native architecture; macOS x64, macOS arm64, and Windows x64
packages are also produced and launch-smoked natively in CI.

```bash
pnpm package:current
node scripts/verify-package.mjs release
node scripts/verify-package.mjs --smoke release
```
