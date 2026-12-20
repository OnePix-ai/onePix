import { describe, expect, it } from "vitest";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileSeriesRecoveryStore } from "@onepix/persistence";
import { resourceRefSchema } from "@onepix/domain";
import { planRecoveredDialogue } from "../../../../packages/node-engine/src/internal/utility/series/recovery-plan.js";

const original = {
  output: { fps: { numerator: 24, denominator: 1 } },
  lead_frames: 9,
  tail_frames: 9,
  shots: [
    { shot_id: "one", duration_frames: 216, duration_policy: "locked", dialogue_cues: [{ utterance_id: "first" }] },
    { shot_id: "two", duration_frames: 216, duration_policy: "explicit", dialogue_cues: [{ utterance_id: "second" }] },
    { shot_id: "three", duration_frames: 216, duration_policy: "locked", dialogue_cues: [{ utterance_id: "third" }] },
  ],
} as const;

describe("planning a series dialogue recovery", () => {
  it("retains original sound for hybrid shots and recovers only separately synthesized dialogue",()=>{
    const recipe={...original,video:{audio_mode:"hybrid" as const},shots:original.shots.map((shot,index)=>({...shot,audio_mode:index===1?"voice_driven" as const:"native" as const}))};
    const rows=[{utterance_id:"second",kind:"synthesize" as const}];
    expect(planRecoveredDialogue(recipe,rows)).toEqual({decisions:rows,padding:[]});
    expect(()=>planRecoveredDialogue(recipe,[...rows,{utterance_id:"first",kind:"synthesize"}])).toThrow("series_recovery_dialogue_identity");
  });

  it("fits the verified 398686 samples by reducing only the affected shot's padding", () => {
    const plan = planRecoveredDialogue(original, [
      { utterance_id: "first", kind: "reuse", measurement: { samples: 98014 } },
      { utterance_id: "second", kind: "reuse", measurement: { samples: 398686 } },
      { utterance_id: "third", kind: "reuse", measurement: { samples: 79582 } },
    ]);
    expect(plan.padding).toEqual([{ shot_id: "two", lead_frames: 8, tail_frames: 8 }]);
  });

  it("keeps unresolved speech subtitle-only and permits the never-dispatched cue", () => {
    expect(planRecoveredDialogue(original, [
      { utterance_id: "first", kind: "reuse", measurement: { samples: 98014 } },
      { utterance_id: "second", kind: "subtitle_only" },
      { utterance_id: "third", kind: "synthesize" },
    ])).toEqual({
      decisions: [{ utterance_id: "first", kind: "reuse" }, { utterance_id: "second", kind: "subtitle_only" }, { utterance_id: "third", kind: "synthesize" }],
      padding: [],
    });
  });

  it("rejects unowned and too-long speech before the recovery can be admitted", () => {
    expect(() => planRecoveredDialogue(original, [
      { utterance_id: "first", kind: "synthesize" },
      { utterance_id: "second", kind: "reuse", measurement: { samples: 440000 } },
      { utterance_id: "third", kind: "subtitle_only" },
    ])).toThrow("series_recovery_dialogue_duration");
    expect(() => planRecoveredDialogue(original, [
      { utterance_id: "first", kind: "synthesize" },
      { utterance_id: "foreign", kind: "subtitle_only" },
      { utterance_id: "third", kind: "synthesize" },
    ])).toThrow("series_recovery_dialogue_identity");
  });
});

it("reserves a single exact approval and requires fresh authority on replay", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-series-recovery-")));
  try {
    const store = new FileSeriesRecoveryStore(root);
    const source = "task_original_series";
    const approval = resourceRefSchema.parse({ schema_version: 1, id: `res_${"a".repeat(26)}`, task_id: source, digest: "a".repeat(64) });
    const authority = async () => undefined;
    expect(await store.load(source)).toBeUndefined();
    await Promise.all([store.retain(source, approval, authority), store.retain(source, approval, authority)]);
    await expect(store.retain(source, approval, async () => { throw Error("revoked"); })).rejects.toThrow("revoked");
    const changed = resourceRefSchema.parse({ ...approval, digest: "b".repeat(64) });
    await expect(store.retain(source, changed, authority)).rejects.toThrow("series_recovery_approval_conflict");
    expect(await store.load(source)).toEqual({ original_task_id: source, approval });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
