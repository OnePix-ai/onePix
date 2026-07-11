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
public protocol: onepix://
internal media protocol: onepix-media://
internal resource protocol: onepix-resource://
task data directory: onepix
```

## Plan Interpretation

The copied migration specification and program plan remain authoritative for behavior, architecture, security, and quality gates. `../Pixelle-Video` is the behavior referee: unqualified Python production paths in copied documents resolve there and must not be modified. New TypeScript code, root `tests/**/*.ts`, and migration-owned fixtures, traces, comparators, and Python characterization assets resolve in this repository; the M0 plan's dual-repository mapping explicitly overrides every original M0 path and command.

The released application must not contain Python or depend on a self-hosted business server.
