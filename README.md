# onePix / 一素

> 沧海一粟，万象一素。

onePix is the Electron + React + TypeScript successor to Pixelle-Video. It preserves the existing deterministic video-creation behavior while introducing typed provider adapters and an Agent-ready planning layer.

## Status

Migration is in progress. The existing `../Pixelle-Video` repository remains the Python reference implementation until the compatibility gates in `docs/superpowers/specs/2026-07-11-electron-typescript-migration-design.md` are satisfied.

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
