# onePix Engineering Guide

## Identity

- Product name: `onePix`
- Chinese name: `一素`
- npm scope: `@onepix/*`
- Desktop application ID: `ai.onepix.desktop`

Do not introduce alternate spellings such as `OnePix`, `onePIX`, or `One Pixel` in product-facing copy.

## Migration Boundary

The legacy source implementation is maintained outside this repository and remains read-only. Do not modify or delete it. onePix compatibility gates consume only repository-owned frozen artifacts, and the released application must not bundle or invoke the legacy runtime.

## Architecture Rules

- Domain, application, pipeline, model-port, and Agent contracts must not depend on Electron, React, provider SDKs, or concrete storage implementations.
- Renderer code cannot access Node.js, arbitrary IPC channels, provider secrets, FFmpeg, or unrestricted filesystem APIs.
- Agent planning, memory, retrieval, tools, and skills sit above the deterministic pipeline kernel and cannot bypass it.
- JSON task artifacts remain the first-release source of truth.

## Development Rules

- Use pnpm workspaces and strict TypeScript.
- Follow test-first development for runtime behavior.
- Keep package exports narrow and version runtime schemas with Zod.
- Preserve frozen legacy behavior until a reviewed compatibility test explicitly permits divergence.

## Verification Rules

- During TDD, run the smallest focused failing test and its direct regression set.
- After the final code change, run `pnpm verify:task` once.
- Do not run full E2E, packaging, Release Hardening, Agent Creation, performance,
  stability, or supply-chain evidence gates for an ordinary task unless the
  verifier escalates, the task changes those systems, or the user requests them.
- A code change after a passing task verification invalidates that result.
- Report executed and omitted checks with reasons. Development verification is
  not Candidate or trusted release evidence.
