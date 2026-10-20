import { describe, expect, it } from "vitest";
import {
  applyCreationEdit,
  videoCreationDocumentSchema,
  type CreationAudioTrack,
  type VideoCreationDocumentV2,
} from "@onepix/domain";
import { creationFixture } from "./creation-fixture.js";

function track(id = "source"): CreationAudioTrack {
  return {
    id,
    role: "source",
    locked: false,
    clips: [{
      id: `${id}_clip`, artifact: { id: "local_video", revision: 0 },
      start_frame: 20, duration_frames: 180, source_in_frame: 50, gain: 0.5,
    }],
  };
}

function withSound(): VideoCreationDocumentV2 {
  return { ...creationFixture(), audio_tracks: [track()] };
}

describe("creation sound edits", () => {
  it("keeps source sound independent and permits music without narration", () => {
    const work = withSound();
    work.audio_tracks.push({ ...track("music"), role: "music" });
    const parsed = videoCreationDocumentSchema.parse(work);
    expect(parsed.audio_tracks.map(value => value.role)).toEqual(["source", "music"]);
    expect(parsed.audio_tracks[0]!.clips[0]).toMatchObject({
      artifact: { id: "local_video", revision: 0 }, start_frame: 20, source_in_frame: 50,
    });
  });

  it("adds and replaces a targeted track without changing visuals or artifact versions", () => {
    const work = creationFixture();
    const before = structuredClone(work);
    const added = applyCreationEdit(work, {
      type: "upsert_audio_track", expected_revision: 0, track: track(),
    });
    const updatedTrack = { ...track(), clips: [{ ...track().clips[0]!, gain: 0.25 }] };
    const updated = applyCreationEdit(added, {
      type: "upsert_audio_track", expected_revision: 1, track: updatedTrack,
    });
    expect(updated.revision).toBe(2);
    expect(updated.audio_tracks).toEqual([updatedTrack]);
    expect(updated.shots).toEqual(before.shots);
    expect(updated.timeline).toEqual(before.timeline);
    expect(updated.artifacts).toEqual(before.artifacts);
    expect(updated.resource_bindings).toEqual(before.resource_bindings);
    expect(work).toEqual(before);
    updatedTrack.clips[0]!.gain = 2;
    expect(updated.audio_tracks[0]!.clips[0]!.gain).toBe(0.25);
  });

  it("removes only the chosen track and retains its immutable media", () => {
    const work = withSound();
    work.audio_tracks.push({ ...track("music"), role: "music" });
    const next = applyCreationEdit(work, {
      type: "remove_audio_track", expected_revision: 0, track_id: "source",
    });
    expect(next.audio_tracks.map(value => value.id)).toEqual(["music"]);
    expect(next.artifacts).toEqual(work.artifacts);
    expect(next.revision).toBe(1);
  });

  it("requires explicit unlock before changing or removing locked sound", () => {
    const work = withSound();
    const locked = applyCreationEdit(work, {
      type: "set_audio_lock", expected_revision: 0, track_id: "source", locked: true,
    });
    expect(locked.audio_tracks[0]!.locked).toBe(true);
    expect(applyCreationEdit(locked, {
      type: "upsert_audio_track", expected_revision: 1, track: locked.audio_tracks[0]!,
    }).revision).toBe(1);
    expect(applyCreationEdit(locked, {
      type: "set_audio_lock", expected_revision: 1, track_id: "source", locked: true,
    }).revision).toBe(1);
    for (const changed of [
      track(),
      { ...locked.audio_tracks[0]!, clips: [{ ...track().clips[0]!, gain: 0 }] },
    ]) {
      expect(() => applyCreationEdit(locked, {
        type: "upsert_audio_track", expected_revision: 1, track: changed,
      })).toThrow(expect.objectContaining({ code: "LOCKED" }));
    }
    expect(() => applyCreationEdit(locked, {
      type: "remove_audio_track", expected_revision: 1, track_id: "source",
    })).toThrow(expect.objectContaining({ code: "LOCKED" }));
    const unlocked = applyCreationEdit(locked, {
      type: "set_audio_lock", expected_revision: 1, track_id: "source", locked: false,
    });
    expect(applyCreationEdit(unlocked, {
      type: "remove_audio_track", expected_revision: 2, track_id: "source",
    }).audio_tracks).toEqual([]);
  });

  it.each(["remove_audio_track", "set_audio_lock"] as const)("rejects an absent %s target", type => {
    const edit = type === "set_audio_lock"
      ? { type, expected_revision: 0, track_id: "missing", locked: true }
      : { type, expected_revision: 0, track_id: "missing" };
    expect(() => applyCreationEdit(withSound(), edit)).toThrow(
      expect.objectContaining({ code: "AUDIO_TRACK_NOT_FOUND" }),
    );
  });

  it.each([
    ["missing artifact", (value: CreationAudioTrack) => { value.clips[0]!.artifact.id = "missing"; }],
    ["visual-only artifact", (value: CreationAudioTrack) => { value.clips[0]!.artifact.id = "image_a"; }],
    ["frame overrun", (value: CreationAudioTrack) => { value.clips[0]!.duration_frames = 600; }],
    ["duplicate clip ID", (value: CreationAudioTrack) => { value.clips[0]!.id = "source_clip"; }],
  ] as const)("rejects an upsert with %s without changing current sound", (_name, change) => {
    const work = withSound();
    const before = structuredClone(work);
    const value = track("new");
    change(value);
    expect(() => applyCreationEdit(work, {
      type: "upsert_audio_track", expected_revision: 0, track: value,
    })).toThrow(expect.objectContaining({ code: "INVALID_DOCUMENT" }));
    expect(work).toEqual(before);
  });

  it("preserves locked audio across visual reorder, captions and timing edits", () => {
    const work = withSound();
    work.audio_tracks[0]!.locked = true;
    const reordered = applyCreationEdit(work, {
      type: "reorder_shots", expected_revision: 0, shot_ids: ["shot_3", "shot_1", "shot_2"],
    });
    const captioned = applyCreationEdit(reordered, {
      type: "set_caption", expected_revision: 1, shot_id: "shot_3", caption: "New caption",
    });
    const trimmed = applyCreationEdit(captioned, {
      type: "set_duration", expected_revision: 2, shot_id: "shot_3", duration_frames: 100,
    });
    expect(trimmed.audio_tracks).toEqual(work.audio_tracks);
    expect(trimmed.artifacts).toEqual(work.artifacts);
  });

  it("rejects stale audio edits before changing a track", () => {
    expect(() => applyCreationEdit(withSound(), {
      type: "remove_audio_track", expected_revision: 1, track_id: "source",
    })).toThrow(expect.objectContaining({ code: "STALE_REVISION" }));
  });
});

it("supports canonical dialogue binding, ducking and locked speech protection",async()=>{
 const {lockedNarrationShotIds}=await import("@onepix/domain");const work=withSound(),dialogue={...track("dialogue"),role:"dialogue" as const,locked:true};
 work.audio_tracks=[dialogue,{...track("music"),role:"music",ducking:{source_track_ids:["dialogue"],ranges:[{start_frame:20,duration_frames:180}],gain:0.3,attack_frames:0,release_frames:0}} as never];
 expect(videoCreationDocumentSchema.parse(work).audio_tracks[0]!.role).toBe("dialogue");expect(lockedNarrationShotIds(work)).toEqual(["shot_1"]);
 expect(()=>applyCreationEdit(work,{type:"remove_audio_track",expected_revision:0,track_id:"dialogue"})).toThrow(expect.objectContaining({code:"LOCKED"}));
});
