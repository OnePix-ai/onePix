# Frozen Compatibility Baselines

## Purpose

onePix preserves reviewed behavior from the legacy source implementation through repository-owned, SHA-256-indexed JSON fixtures and TypeScript contracts. The legacy source implementation remains read-only outside this repository and is not required by development, test, build, packaging, or release commands.

The deterministic pipeline kernel remains authoritative. Agent planning, memory, retrieval, tools, and skills may propose work, but they cannot bypass provider policy, persistence, media validation, or pipeline execution contracts.

## Versioned Data

The frozen compatibility root is `tests/fixtures/compatibility/`. Its manifest verifies every indexed JSON artifact before parsing. The coverage map records the removed legacy artifact inventory and the TypeScript replacement tests and fixtures that now own each behavior.

Stable scenario IDs cover representative pipelines, resource resolution, persistence, cancellation, batch continuation, media modes, and template rendering. Renaming a scenario or changing a fixture digest requires an explicit compatibility review.

Fixtures replace every paid or external boundary. Provider fixtures cover success, authentication, throttling, server failure, timeout, malformed response, polling, and cancellation. Media fixtures record deterministic command plans, hashes, and normalized probes. No compatibility test may contact a paid service, read user state, or retain credentials, signed URLs, machine-local paths, or unredacted exception text.

## Current Commands

Run the compatibility baseline and self-contained repository quality checks from the onePix repository:

```bash
pnpm test:compatibility
pnpm quality:self-contained -- --enforce
pnpm quality:inventory
```

Run the deterministic pipeline and media gates with:

```bash
pnpm test:deterministic-core
pnpm test:media-resources
pnpm test:standard-pipeline
```

Provider and specialized-pipeline gates use their current onePix commands:

```bash
pnpm test:direct-media-providers
pnpm test:speech-providers
pnpm asset-pipeline:characterize
pnpm digital-human-pipeline:characterize
pnpm image-to-video-pipeline:characterize
pnpm action-transfer-pipeline:characterize
pnpm asset-pipeline:gate
pnpm digital-human-pipeline:gate
pnpm image-to-video-pipeline:gate
pnpm action-transfer-pipeline:gate
```

The characterization commands execute the TypeScript implementation twice under isolated temporary roots, compare normalized output to frozen baselines, and verify repeat hashes. They do not execute the legacy source implementation.

## Reviewing Fixture Changes

Frozen fixture changes are intentional review events, not automatic test updates. Verify the changed bytes independently, update the sorted manifest digest, run the focused consumer contracts, and inspect every JSON diff before committing. A new comparator allowlist entry requires a named compatibility reason, an exact JSON Pointer, and a regression proving unrelated paths still fail.

For media, compare normalized probes and behavior rather than container bytes. The verified FFmpeg runtime is provisioned with `pnpm ffmpeg:provision` and checked with `pnpm ffmpeg:verify`; target-specific release gates remain the authority for packaged media behavior.

## Completion State

The live characterization infrastructure has been retired. Frozen JSON baselines, strict schemas, semantic comparators, provider contracts, pipeline contracts, network denial, production scans, and package policies now provide the self-contained compatibility boundary. The final migration completion audit remains in progress until the whole-branch gates and trusted target evidence are reviewed.
