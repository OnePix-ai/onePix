# onePix Engineering Guide

## Identity

- Product name: `onePix`
- Chinese name: `一素`
- npm scope: `@onepix/*`
- Desktop application ID: `ai.onepix.desktop`

Do not introduce alternate spellings such as `OnePix`, `onePIX`, or `One Pixel` in product-facing copy.

## Migration Boundary

The sibling repository `../Pixelle-Video` is the Python reference implementation. Do not modify or delete it from this repository. Compatibility tests may execute it through an explicit path, but the released onePix application must not bundle or invoke Python.

## Architecture Rules

- Domain, application, pipeline, model-port, and Agent contracts must not depend on Electron, React, provider SDKs, or concrete storage implementations.
- Renderer code cannot access Node.js, arbitrary IPC channels, provider secrets, FFmpeg, or unrestricted filesystem APIs.
- Agent planning, memory, retrieval, tools, and skills sit above the deterministic pipeline kernel and cannot bypass it.
- JSON task artifacts remain the first-release source of truth.

## Development Rules

- Use pnpm workspaces and strict TypeScript.
- Follow test-first development for runtime behavior.
- Keep package exports narrow and version runtime schemas with Zod.
- Preserve Python behavior until a reviewed compatibility test explicitly permits divergence.
