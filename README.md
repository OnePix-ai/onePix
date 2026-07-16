# onePix / 一素

> 沧海一粟，万象一素。

onePix is the Electron + React + TypeScript successor to Pixelle-Video. It preserves the existing deterministic video-creation behavior while introducing typed provider adapters and an Agent-ready planning layer.

## Status

Migration is in progress. M1 Electron Foundation and the local M2 Deterministic Core
exit gate are complete; M3 media and template rendering is next. The existing
`../Pixelle-Video` repository remains the Python reference implementation until the
compatibility gates in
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
pnpm check
pnpm test:m2
pnpm test:m2:coverage
pnpm build
```

The M2 gate verifies all eight frozen M0 Golden fixtures by indexed SHA-256 before
parsing, enforces package import boundaries with the TypeScript compiler API, and
requires at least 90% Domain/Pipeline lines, statements, and functions with 85%
branches.

## Packaging

Unsigned M1 desktop packages are built from the Electron output only. The current-host
package gate uses the native architecture; macOS x64, macOS arm64, and Windows x64
packages are also produced and launch-smoked natively in CI.

```bash
pnpm package:current
node scripts/verify-package.mjs release
node scripts/verify-package.mjs --smoke release
```
