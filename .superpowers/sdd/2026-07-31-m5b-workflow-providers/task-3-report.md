# M5B Task 3 Report: Auditable Workflow Import And Deterministic Compilation

## Status

Complete. The reviewed importer copies only frozen-inventory paths, verifies their
SHA-256 digests, and creates a canonical manifest. The compiler creates a safe,
sorted 29-entry catalog and executable bundles only for the six ready selfhost
workflows. Check modes read committed onePix assets (and the frozen inventory for
import verification) without reading the Python sibling or modifying outputs.

## Commits

- `4ce436c feat: import and compile reviewed workflows`

## Files And Generated Counts

- 29 imported source JSON files: 21 RunningHub wrappers and 8 selfhost graphs.
- 7 compiled JSON files: `catalog.json` and 6 ready ComfyUI bundles.
- 53 implementation, test, script, and generated-asset files in the implementation commit.
- Catalog availability is exact: 6 `ready`, 21 `mapping-required`, and 2
  `unsupported-output`.

## RED/GREEN Evidence

RED command:

```sh
pnpm vitest run packages/provider-adapters/test/workflow-bundle.test.ts tests/contract/workflow-assets.contract.test.ts packages/model-ports/test/provider-contracts.test.ts
```

Result: 7 expected failures from absent workflow compiler exports, manifest,
catalog, and package scripts; the pre-existing provider-contract tests passed.

GREEN command:

```sh
pnpm typecheck && pnpm workflow:import:check && pnpm workflow:compile:check && pnpm vitest run packages/provider-adapters/test/workflow-bundle.test.ts tests/contract/workflow-assets.contract.test.ts packages/model-ports/test/provider-contracts.test.ts
```

Result: TypeScript passed; both check modes verified 29 entries; 41 focused tests
passed across 3 test files.

## Determinism And Check-Mode Evidence

- `node scripts/import-workflows.mjs --write --accept-reviewed-output` reported
  `29 reviewed workflow sources verified`.
- `node scripts/compile-workflows.mjs --write --accept-reviewed-output` reported
  `29 workflow catalog entries verified`.
- `pnpm workflow:import:check` regenerated the manifest comparison from committed
  sources and the frozen inventory without invoking the sibling path.
- `pnpm workflow:compile:check` regenerated canonical catalog/bundle bytes from
  committed sources and compared them to committed output without invoking the
  sibling path.
- The compiler recognizes only reviewed output classes: `SaveImage`, `SaveVideo`,
  `SaveAudio`, `VHS_SaveVideo`, `VHS_SaveAudio`, `SaveAudioMP3`, and
  `VHS_VideoCombine`; custom display classes cannot produce executable bundles.

## Self-Review

- Source parsing uses `json-dup-key-validator`, rejects duplicate and prototype
  keys, and enforces byte, depth, node-count, and string-length bounds.
- ComfyKit title parsing splits comma markers and honors exact first-level input
  fields, optional upload/required markers, shorthand, and description suffixes.
- RunningHub sources expose a digest-bound reference with empty mappings and
  `mapping-required` availability; no `nodeInfoList` mappings are invented.
- Workflow IDs are deterministic lowercase onePix kebab identities and catalog
  descriptors never include numeric remote IDs or raw graph data.

## Concerns

- Eleven frozen RunningHub source files intentionally retain upstream trailing
  blank lines. `git diff --cached --check` reports these whitespace warnings, but
  normalizing them would break the required byte-for-byte inventory digests.
- Per task instruction, full `pnpm check`, CI, and push were not run.
