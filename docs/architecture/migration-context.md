# onePix Migration Context

## Repositories

| Role | Path | Policy |
|---|---|---|
| Target | `/Users/wangyl/Code/onePix` | All new Electron and TypeScript implementation lives here |
| Reference | `/Users/wangyl/Code/Pixelle-Video` | Python behavior referee; preserve until two Electron release cycles complete |

The repositories are siblings by design. onePix owns compatibility fixtures, normalized traces, TypeScript code, desktop packaging, and release artifacts. Pixelle-Video remains independently runnable so migration comparisons cannot accidentally mutate the reference implementation.

## Naming Contract

The product is `onePix`, with Chinese name `一素`, inspired by “沧海一粟”. The name expresses a single elemental pixel from which a complete world can emerge.

Stable technical identifiers:

```text
npm workspace root: onepix
npm package scope: @onepix/*
Electron appId: ai.onepix.desktop
custom protocol: onepix://
task data directory: onePix
```

## Plan Interpretation

The copied migration specification and program plan remain authoritative for behavior, architecture, security, and quality gates. Paths in the original M0 plan that refer to Python production modules resolve against `../Pixelle-Video`; new fixtures, traces, and comparators are owned by this repository under `reference/python/`.

The released application must not contain Python or depend on a self-hosted business server.
