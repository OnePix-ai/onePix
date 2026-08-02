# Task 14: Seedance Video

## Plan

- [x] Expand the confirmed export RED into exact request, lifecycle, cancellation, recovery, deadline, redaction, and output-policy coverage.
- [x] Add strict Ark-only schemas and a Seedance adapter over the persistent async direct-media runtime.
- [x] Register and export only `doubao-seedance-2-0-260128` with the reviewed Ark video binding.
- [x] Run the requested focused Vitest suites and TypeScript checks, then commit the scoped files exactly.

## Evidence

- Initial state: supplied 1/1 missing-export RED; no production implementation present.
- Expanded RED: `./node_modules/.bin/vitest run packages/provider-adapters/test/seedance-video.test.ts` failed 20/20 because the adapter and schemas were absent.
- Seedance GREEN: the same focused command passed 20/20.
- Regression gate: Seedance, Seedream, async runtime, media transport, and registry passed 196/196 across five files.
- Type gate: `./node_modules/.bin/tsc -p tsconfig.json --noEmit` exited 0.
