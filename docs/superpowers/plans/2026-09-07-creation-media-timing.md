# onePix exact media timing implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement and independently review this task. Steps use checkbox syntax for tracking.

**Goal:** Give the timeline compiler exact source duration and decoded-frame evidence without rounding media time to milliseconds or treating absent evidence as a successful measurement.

**Architecture:** Add a pure versioned timing contract and exact integer-frame range comparison in media. Extend the existing supervised FFprobe adapter to retain tick/time-base evidence and optionally count decoded frames. Normalized display probes remain unchanged; exact timing is a separate trusted inspection result.

**Tech Stack:** strict TypeScript, Zod, BigInt arithmetic, existing FFprobe/process supervisor and Vitest.

**Spec:** `docs/superpowers/specs/2026-09-07-interactive-agent-creation-design.md`, sections 10–11 and acceptance 9/12/13; current dependency findings in `2026-09-07-creation-media-integration-notes.md`.

## Global Constraints

- Existing navigation, layouts, one-click and approved-plan workflow remain unchanged.
- No model-generated FFmpeg expressions, arbitrary process API, renderer filesystem access or cross-task media grants.
- Actual composition, transitions, audio mix and registered pipeline integration remain required by the master plan; timing primitives alone do not complete those capabilities.
- Missing, malformed or unsafe timing must not be rounded into apparent exact evidence. Preserve ordinary normalized probes where their existing required fields are valid.
- Source ranges are half-open and use the work frame clock relative to the first normalized source timestamp. Duration evidence does not prove constant frame rate, absence of internal timestamp gaps, audible content or visual quality.
- Counted frames mean decoded frames from the requested FFprobe scan, never an estimated `duration * fps` or container `nb_frames` assertion. Counting is opt-in and remains subject to the current timeout/cancellation/log limits.
- No new dependencies, commits, paid calls, user media edits, legacy source changes or aggregate verifier during this internal increment. Final integrated `pnpm verify:task` remains required.

## Task 1: Exact timing inspection and source-range validation

**Files:**
- Create `packages/media/src/contracts/exact-timing.ts`, `packages/media/test/exact-timing.test.ts`, `packages/media/test/probe-timing.test.ts`.
- Modify `packages/media/src/node/probe-adapter.ts`, `packages/media/src/index.ts` only for narrow public exports; use existing `packages/media/test/media-executor.test.ts` as direct regression without editing it.

**Interfaces:**
```ts
export const exactMediaTimingSchema: z.ZodType<ExactMediaTiming>;
export interface ExactMediaTiming {
  readonly schema_version: 1;
  readonly stream_index: number;
  readonly time_base?: { readonly numerator: number; readonly denominator: number };
  readonly start_ticks?: string;
  readonly duration_ticks?: string;
  readonly decoded_frames?: string;
}
export function exactSourceRangeFits(
  timing: ExactMediaTiming,
  range: {
    readonly source_in_frame: number;
    readonly duration_frames: number;
    readonly fps: { readonly numerator: number; readonly denominator: number };
  },
): boolean;
// Add to existing ProbeContext / MediaStreamTiming:
// countFrames?: boolean
// videoExact?: ExactMediaTiming; audioExact?: ExactMediaTiming
```

- [ ] Write failing tests for exact source range and real adapter projection before implementation. Example boundary at 30000/1001 fps:
```ts
const timing = {schema_version: 1, stream_index: 0,
  time_base: {numerator: 1, denominator: 30000}, duration_ticks: '30030'} as const;
expect(exactSourceRangeFits(timing, {source_in_frame: 29, duration_frames: 1,
  fps: {numerator: 30000, denominator: 1001}})).toBe(true);
expect(exactSourceRangeFits(timing, {source_in_frame: 30, duration_frames: 1,
  fps: {numerator: 30000, denominator: 1001}})).toBe(false);
```
  Also cover a source one tick shorter than the requested end, large safe work frames and string tick products beyond floating-point precision, equivalent rational clocks, missing duration returning false, invalid/overflowing frame ranges rejecting, strict extra-field rejection and invalid time bases/ticks rejecting.
- [ ] Implement versioned strict timing schema. Stream index is a nonnegative safe integer. Time-base numerator/denominator are positive safe integers. Duration ticks/decoded frames are positive canonical signed-64-bit-range decimal strings; start ticks may be negative or zero in signed 64-bit range. Start/duration require time base; decoded frames may exist independently. The range has nonnegative safe source-in, positive safe duration, safe end, and a rational fps between 1 and 120. Compare cross-products using BigInt:
```ts
return BigInt(duration_ticks) * BigInt(time_base.numerator) * BigInt(fps.numerator)
  >= BigInt(source_in_frame + duration_frames) * BigInt(fps.denominator) * BigInt(time_base.denominator);
```
- [ ] Extend FFprobe requested stream entries with `time_base,start_pts,duration_ts,nb_read_frames`. Add `-count_frames` only when `context.countFrames === true`. Retain exact evidence for the lowest-index audio/video stream, matching existing first-stream selection. Decode only canonical integer strings or safe integer numbers; unsafe JSON numbers are unavailable, never converted back into claimed exact strings. A malformed optional timing field is omitted. `N/A` and absent values are unavailable. Never infer exact timing from rounded format/stream duration or from a fallback. Only publish `decoded_frames` when the current invocation requested counting. Freeze nested timing results and ensure fake adapter text/paths never appear in them.
- [ ] Add adapter tests for reordered streams and unavailable first-stream evidence (never borrow a later stream), unsafe/negative duration, zero time base, incomplete data, absent count request, inaccurate container `nb_frames`, immutable results, and standard cancellation/process-failure propagation. All use actual adapter parsing with a controlled process boundary.
- [ ] Add one real isolated FFmpeg fixture at 30000/1001 fps and exactly 30 video frames, with no audio. Resolve only the provisioned development runtime, encode under a temporary task root, run the adapter with the existing supervisor and count enabled, then assert `decoded_frames === '30'`, exact time-base/range boundary and unchanged normalized dimensions/fps. Assert one frame over the source duration fails. Do not download a binary. If the verified runtime is absent the fixture may skip explicitly; report actual run/skip.
- [ ] Run smallest focused RED then GREEN. Final direct regression is the two new files plus `packages/media/test/media-executor.test.ts`, including its real media tests when provisioned. Run `pnpm typecheck` after final changes, pure media/public Node imports and scoped whitespace check. Independent review receives a baseline diff and exact evidence; no fake full-media acceptance.

## Review and scope audit

Only pure timing and supervised probe files are owned by this task. Current entry contracts work owns other packages; no shared mutation paths. Review the source-duration comparison and actual decoded-count behavior as one testable increment. The master P3 plan continues to require a scene/timeline compiler, explicit transition handles, source-byte materialization, independent audio mixing, shared preview/export, actual UI/kernel integration and measured full-output acceptance.

Reference: FFprobe supports per-stream decoded frame counting, and its JSON writer may omit unavailable optional fields. The task above defines onePix validation behavior, verified against fixtures. [Official FFprobe documentation](https://ffmpeg.org/ffprobe.html)
