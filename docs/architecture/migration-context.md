# onePix Migration Context

## Repository Boundary

onePix owns its Electron and TypeScript implementation, frozen compatibility fixtures, normalized traces, desktop packaging, and release artifacts. The legacy source implementation is maintained outside this repository and remains read-only. No onePix test, build, package, or release command depends on that external checkout.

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

## Compatibility Authority

Historical plans describe how behavior was discovered during migration. Current execution follows repository-owned commands and frozen assets: `tests/fixtures/compatibility/**`, TypeScript contracts, semantic comparators, and production/package scans. Obsolete external paths and commands in earlier procedures are not operational authority.

The released application contains only the reviewed JavaScript/TypeScript runtime and packaged resources. It does not depend on the legacy runtime or a self-hosted business server.
