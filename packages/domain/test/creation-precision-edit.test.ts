import { describe, expect, it } from "vitest";
import { applyCreationEdit, creationEditSchema, type CreationEdit } from "@onepix/domain";
import { creationFixture } from "./creation-fixture.js";

function footage() {
  const work = creationFixture();
  work.timeline.clips[2]!.source_in_frame = 12;
  work.audio_tracks = [{
    id:"sync", role:"source", locked:false,
    clips:["a","b"].map((id,i) => ({ id, artifact:{ id:"local_video", revision:0 },
      start_frame:200+i*200, source_in_frame:i*12, duration_frames:200, gain:1 })),
  }];
  return work;
}

const roll = { type:"roll_visual_cut", expected_revision:0, left_clip_id:"clip_2", right_clip_id:"clip_3", delta_frames:6 } as const;
const slide = { type:"slide_visual_clip", expected_revision:0, left_clip_id:"clip_1", clip_id:"clip_2", right_clip_id:"clip_3", delta_frames:-5 } as const;
const slip = { type:"slip_visual_clip", expected_revision:0, clip_id:"clip_3", delta_frames:-12 } as const;
const sound = { type:"roll_audio_cut", expected_revision:0, track_id:"sync", left_clip_id:"a", right_clip_id:"b", delta_frames:6 } as const;

describe("precision edits on the current timeline", () => {
  it.each([
    [roll, [[0,200,0],[200,206,0],[406,194,18]]],
    [slide, [[0,195,0],[195,200,0],[395,205,7]]],
    [slip, [[0,200,0],[200,200,0],[400,200,0]]],
  ] as const)("moves only the requested picture frames in a single revision ($type)", (edit, frames) => {
    const work = footage();
    work.audio_tracks[0]!.locked = true;
    const before = structuredClone(work);
    const result = applyCreationEdit(work,edit);
    expect(result.timeline.clips.map(c=>[c.start_frame,c.duration_frames,c.source_in_frame])).toEqual(frames);
    expect(result.shots.map(shot=>shot.duration_frames)).toEqual(frames.map(row=>row[1]));
    expect(result.revision).toBe(1);
    expect(result.audio_tracks).toEqual(before.audio_tracks);
    expect(result.artifacts).toEqual(before.artifacts);
    expect(work).toEqual(before);
  });

  it("allows an earlier cut into a still without shifting its source", () => {
    const result=applyCreationEdit(footage(),{...roll,left_clip_id:"clip_1",right_clip_id:"clip_2",delta_frames:-4});
    expect(result.timeline.clips[1]).toMatchObject({start_frame:196,source_in_frame:0,duration_frames:204});
    expect(result.timeline.clips[2]!.start_frame).toBe(400);
  });

  it("conserves the duration of a multi-clip shot and its locks", () => {
    const work=footage();
    const clip=work.timeline.clips.pop()!;
    work.timeline.clips.push({...clip,id:"first",duration_frames:80},{...clip,start_frame:480,duration_frames:120});
    work.shots[2]!.locked.duration=true;
    const result=applyCreationEdit(work,{...roll,left_clip_id:"first"});
    expect(result.shots).toEqual(work.shots);
    expect(result.timeline.clips.slice(2).map(c=>c.duration_frames)).toEqual([86,114]);
  });

  it.each([-6,6])("places a source sound cut %i frames away from picture", delta_frames => {
    const work=footage();
    work.shots[1]!.locked.visual=true;
    const result=applyCreationEdit(work,{...sound,delta_frames});
    expect(result.timeline).toEqual(work.timeline);
    expect(result.shots).toEqual(work.shots);
    expect(result.audio_tracks[0]!.clips.map(c=>[c.start_frame,c.duration_frames,c.source_in_frame])).toEqual([
      [200,200+delta_frames,0],[400+delta_frames,200-delta_frames,12+delta_frames],
    ]);
  });

  it("keeps crossfades only with explicit acknowledgement and sufficient incoming handles", () => {
    const work=footage();
    work.timeline.transitions=[{id:"join",kind:"crossfade",duration_frames:12,left_clip_id:"clip_2",right_clip_id:"clip_3"}];
    expect(()=>applyCreationEdit(work,roll)).toThrow(expect.objectContaining({code:"DEPENDENCY_CONFLICT", affected_ids:["join"]}));
    expect(applyCreationEdit(work,{...roll,preserve_transitions:true}).timeline.transitions).toEqual(work.timeline.transitions);
    expect(()=>applyCreationEdit(work,{...slip,preserve_transitions:true})).toThrow(expect.objectContaining({code:"DEPENDENCY_CONFLICT"}));
  });

  it.each<[CreationEdit,string]>([
    [{...slip,expected_revision:1},"STALE_REVISION"],
    [{...slip,clip_id:"unknown"},"CLIP_NOT_FOUND"],
    [{...slip,clip_id:"clip_1"},"INVALID_EDIT"],
    [{...slide,clip_id:"clip_3"},"DEPENDENCY_CONFLICT"],
    [{...roll,left_clip_id:"clip_1"},"DEPENDENCY_CONFLICT"],
    [{...roll,delta_frames:200},"INVALID_EDIT"],
    [{...slip,delta_frames:-13},"INVALID_EDIT"],
    [{...sound,delta_frames:-13},"INVALID_EDIT"],
    [{...sound,track_id:"missing"},"AUDIO_TRACK_NOT_FOUND"],
  ])("rejects invalid edits (%o)", (edit,code) => {
    expect(()=>applyCreationEdit(footage(),edit)).toThrow(expect.objectContaining({code}));
  });

  it("does not close a gap, discard an authored cue or silently retime a sound envelope", () => {
    const work=footage();
    work.timeline.clips[1]!.start_frame++;
    work.timeline.clips[1]!.duration_frames--;
    work.shots[1]!.duration_frames--;
    work.audio_tracks[0]!.clips[1]!.gain_envelope=[{frame:0,gain:0.1},{frame:50,gain:1}];
    work.shots[2]!.caption="Text";
    work.shots[2]!.caption_timing={start_frame:190,duration_frames:10};
    for (const edit of [slide,roll,sound]) expect(()=>applyCreationEdit(work,edit)).toThrow(expect.objectContaining({code:"DEPENDENCY_CONFLICT"}));
  });

  it("respects duration, visual and track locks", () => {
    const work=footage();
    work.shots[2]!.locked.duration=true;
    expect(()=>applyCreationEdit(work,roll)).toThrow(expect.objectContaining({code:"LOCKED"}));
    expect(applyCreationEdit(work,slip).shots).toEqual(work.shots);
    work.shots[2]!.locked.duration=false;
    work.shots[1]!.locked.visual=true;
    work.shots[2]!.locked.visual=true;
    work.audio_tracks[0]!.locked=true;
    for (const edit of [slide,slip,roll,sound]) expect(()=>applyCreationEdit(work,edit)).toThrow(expect.objectContaining({code:"LOCKED"}));
  });

  it("validates signed frame deltas and rejects unrelated fields", () => {
    for (const delta_frames of [0,0.25,Number.MAX_SAFE_INTEGER+1])
      expect(creationEditSchema.safeParse({...roll,delta_frames}).success).toBe(false);
    expect(creationEditSchema.safeParse({...slip,clip_path:"file"}).success).toBe(false);
  });
});

it("rolls two original soundtrack tracks from independently generated shots and checks both locks", () => {
  const work=footage(),track=work.audio_tracks[0]!;
  const second={...track,id:"sync2",clips:track.clips.splice(1)};
  work.audio_tracks.push(second);
  const edit={...sound,right_track_id:second.id};
  expect(applyCreationEdit(work,edit).audio_tracks.map(row=>row.clips[0]!.duration_frames)).toEqual([206,194]);
  second.locked=true;
  expect(()=>applyCreationEdit(work,edit)).toThrow(expect.objectContaining({code:"LOCKED"}));
  second.locked=false;
  second.role="dialogue";
  expect(()=>applyCreationEdit(work,edit)).toThrow(expect.objectContaining({code:"INVALID_EDIT"}));
  second.role="source";
  second.clips[0]!.start_frame--;
  expect(()=>applyCreationEdit(work,edit)).toThrow(expect.objectContaining({code:"DEPENDENCY_CONFLICT"}));
});
