import { expect, it } from "vitest";
import { z } from "zod";
import { artifactRefSchema, videoCreationDocumentSchema, type VideoCreationDocumentV2 } from "@onepix/domain";
import { creationFixture } from "../../domain/test/creation-fixture.js";
import { canReplaceDialogueRange, compileDialogueRange } from "../src/creation-dialogue-range.js";
import type { AudioSources } from "../src/creation-audio-bindings.js";
import { compileCreationDocumentProposal, creationDocumentProposalSchema } from "../src/creation-document-proposal.js";

const request = {
  track_id: "voice",
  clip_id: "line",
  start_frame: 40,
  duration_frames: 12,
  source: "replacement",
  source_in_frame: 5,
  crossfade_frames: 2,
};

function audio(id: string, letter: string) {
  const digest = letter.repeat(64);
  return {
    id, revision: 0, kind: "audio" as const, digest, dependencies: [],
    content: artifactRefSchema.parse({ schema_version: 1, task_id: "task_fixture", id: `art_${letter.repeat(26)}`, kind: "audio", digest }),
  };
}

function withDialogue(): { document: VideoCreationDocumentV2; sources: AudioSources } {
  const document = creationFixture();
  const original = audio("original", "b");
  const ambience = audio("river", "c");
  const replacement = audio("correction", "d");
  document.artifacts.push(original, ambience);
  document.audio_tracks = [
    {
      id: "voice", role: "dialogue", locked: false,
      clips: [
        { id: "line", artifact: { id: original.id, revision: original.revision }, start_frame: 22, duration_frames: 76, source_in_frame: 19, gain: 0.8 },
        { id: "next-line", artifact: { id: original.id, revision: original.revision }, start_frame: 132, duration_frames: 45, source_in_frame: 10, gain: 0.7 },
      ],
    },
    {
      id: "water", role: "effect", locked: true,
      clips: [{ id: "river-bed", artifact: { id: ambience.id, revision: ambience.revision }, start_frame: 0, duration_frames: 600, source_in_frame: 0, gain: 0.3 }],
    },
  ];
  return { document: videoCreationDocumentSchema.parse(document), sources: new Map([["replacement", replacement], ["work:0:original", original]]) };
}

function expectIssue(run: () => unknown, field: string) {
  let failure: unknown;
  try { run(); } catch (error) { failure = error; }
  expect(failure).toBeInstanceOf(z.ZodError);
  expect((failure as z.ZodError).issues).toEqual(expect.arrayContaining([
    expect.objectContaining({ path: ["document", "replace_dialogue_range", field] }),
  ]));
}

it("changes only a range on an independent dialogue clip and preserves its source coverage, other lines and the river bed", () => {
  const { document, sources } = withDialogue();
  const before = structuredClone(document);
  expect(canReplaceDialogueRange(document)).toBe(true);
  const next = compileDialogueRange(document, request, sources);
  const { clips, ...track } = next.audio_tracks[0]!;
  const [oldClip, patch, nextLine] = clips;
  const { clips: originalClips, ...originalTrack } = before.audio_tracks[0]!;
  expect(track).toEqual(originalTrack);
  expect(oldClip).toEqual({ ...originalClips[0], gain_envelope: [
    { frame: 18, gain: 1 }, { frame: 20, gain: 0 }, { frame: 28, gain: 0 }, { frame: 30, gain: 1 },
  ] });
  expect(patch).toMatchObject({
    start_frame: 40, duration_frames: 12, source_in_frame: 5, gain: 0.8,
    fade_in_frames: 2, fade_out_frames: 2, artifact: { id: "correction", revision: 0 },
  });
  expect(new Set(clips.map(clip => clip.id)).size).toBe(3);
  expect(nextLine).toEqual(originalClips[1]);
  expect(next).toEqual({
    ...before, revision: before.revision + 1, artifacts: [...before.artifacts, sources.get("replacement")],
    audio_tracks: [next.audio_tracks[0], before.audio_tracks[1]],
  });
  expect(document).toEqual(before);
});

it("uses a one-frame crossfade at each edge by default and retains a valid envelope for a two-frame window", () => {
  const { document, sources } = withDialogue();
  const next = compileDialogueRange(document, {
    track_id: request.track_id, clip_id: request.clip_id, start_frame: request.start_frame,
    duration_frames: 2, source: request.source,
  }, sources);
  const [original, patch] = next.audio_tracks[0]!.clips;
  expect(original!.gain_envelope).toEqual([{ frame: 18, gain: 1 }, { frame: 19, gain: 0 }, { frame: 20, gain: 1 }]);
  expect(patch).toMatchObject({ source_in_frame: 0, fade_in_frames: 1, fade_out_frames: 1 });
});

it.each([
  ["unknown replacement", { source: "outside_scope" }, "source"],
  ["same source range", { source: "work:0:original", source_in_frame: 37 }, "source_in_frame"],
  ["window outside the dialogue clip", { start_frame: 95 }, "start_frame"],
  ["unsafe endpoint", { start_frame: Number.MAX_SAFE_INTEGER }, "start_frame"],
  ["crossfade longer than half the window", { crossfade_frames: 7 }, "crossfade_frames"],
] as const)("rejects %s at a bounded proposal path", (_case, invalid, field) => {
  const { document, sources } = withDialogue();
  expectIssue(() => compileDialogueRange(document, { ...request, ...invalid }, sources), field);
});

it("preserves locked dialogue and rejects changing a trigger of locked ambient ducking", () => {
  const { document, sources } = withDialogue();
  const voice = document.audio_tracks[0]!;
  voice.locked = true;
  expect(canReplaceDialogueRange(document)).toBe(false);
  expectIssue(() => compileDialogueRange(document, request, sources), "track_id");
  voice.locked = false;
  document.audio_tracks[1]!.ducking = {
    source_track_ids: [voice.id], ranges: [{ start_frame: 30, duration_frames: 50 }], gain: 0.5,
    attack_frames: 2, release_frames: 2,
  };
  expect(canReplaceDialogueRange(document)).toBe(false);
  expectIssue(() => compileDialogueRange(document, request, sources), "track_id");
});

it("rejects prior envelope edits, overlapping dialogue, and a source clock crossing cut boundaries", () => {
  const { document, sources } = withDialogue();
  const voice = document.audio_tracks[0]!;
  const [line, other] = voice.clips;
  line!.gain_envelope = [{ frame: 0, gain: 1 }, { frame: 76, gain: 0.8 }];
  expectIssue(() => compileDialogueRange(document, request, sources), "clip_id");
  delete line!.gain_envelope;
  other!.start_frame = 45;
  expectIssue(() => compileDialogueRange(document, request, sources), "clip_id");
  other!.start_frame = 132;
  line!.duration_frames = 200;
  expectIssue(() => compileDialogueRange(document, request, sources), "clip_id");
});

it("keeps canonical dialogue and locked video audio out of the dialogue replacement path", () => {
  const { document, sources } = withDialogue();
  const voice = document.audio_tracks[0]!;
  voice.clips = [voice.clips[0]!];
  voice.clips[0]!.dialogue_binding = { schema_version: 1, utterance_id: "spoken", role_id: "speaker", binding_digest: "e".repeat(64) };
  expect(canReplaceDialogueRange(document)).toBe(false);
  expectIssue(() => compileDialogueRange(document, request, sources), "clip_id");
  voice.role = "source";
  delete voice.clips[0]!.dialogue_binding;
  voice.clips[0]!.artifact = { id: "local_video", revision: 0 };
  voice.locked = true;
  expect(canReplaceDialogueRange(document)).toBe(false);
  expectIssue(() => compileDialogueRange(document, request, sources), "track_id");
});

it("crossfades a full corrected mix into an unlocked video source without changing picture or ambience tracks", () => {
  const { document, sources } = withDialogue();
  const source = { id: "local_video", revision: 0 };
  document.shots[2]!.locked.visual = true;
  document.audio_tracks[0] = { id: "voice", role: "source", locked: false, clips: [
    { id: "line", artifact: source, start_frame: 400, duration_frames: 200, source_in_frame: 0, gain: 0.8 },
  ] };
  const before = structuredClone(document);
  const edit = { ...request, mode: "source_mix", start_frame: 450 };
  expect(canReplaceDialogueRange(document)).toBe(true);
  expectIssue(() => compileDialogueRange(document, { ...request, start_frame: 450 }, sources), "track_id");
  const next = compileDialogueRange(document, edit, sources);
  const [original, patch] = next.audio_tracks[0]!.clips;
  expect(original).toEqual({ ...document.audio_tracks[0]!.clips[0], gain_envelope: [
    { frame: 50, gain: 1 }, { frame: 52, gain: 0 }, { frame: 60, gain: 0 }, { frame: 62, gain: 1 },
  ] });
  expect(patch).toMatchObject({ artifact: { id: "correction", revision: 0 }, start_frame: 450, duration_frames: 12,
    source_in_frame: 5, gain: 0.8, fade_in_frames: 2, fade_out_frames: 2 });
  expect(next.shots).toEqual(before.shots);
  expect(next.timeline).toEqual(before.timeline);
  expect(next.audio_tracks[1]).toEqual(before.audio_tracks[1]);
  expect(document).toEqual(before);

  document.audio_tracks[0]!.locked = true;
  expect(canReplaceDialogueRange(document)).toBe(false);
  expectIssue(() => compileDialogueRange(document, edit, sources), "track_id");
});

it("keeps source-mix mode constrained to a source track and to a single visual clip", () => {
  const { document, sources } = withDialogue();
  const edit = { ...request, mode: "source_mix" };
  expectIssue(() => compileDialogueRange(document, edit, sources), "track_id");
  const track = document.audio_tracks[0]!;
  track.role = "source";
  track.clips = [{ ...track.clips[0]!, duration_frames: 200 }];
  expectIssue(() => compileDialogueRange(document, edit, sources), "clip_id");
});

it("exposes a standalone gain edit without replacement audio and leaves the original clip and outside gain intact", () => {
  const { document } = withDialogue();
  const adjust_audio_range = { track_id: request.track_id, clip_id: request.clip_id, start_frame: 40,
    duration_frames: 12, gain_multiplier: 1.5, ramp_frames: 2 };
  const proposed = { id: document.id, revision: document.revision + 1, adjust_audio_range };
  const schema = creationDocumentProposalSchema(document);
  expect(schema.safeParse({ ...proposed, timeline: {} }).success).toBe(false);
  const next = videoCreationDocumentSchema.parse(compileCreationDocumentProposal(document, schema.parse(proposed)));
  expect(next).toEqual({
    ...document, revision: document.revision + 1,
    audio_tracks: [{ ...document.audio_tracks[0], clips: [{ ...document.audio_tracks[0]!.clips[0], gain_envelope: [
      { frame: 18, gain: 1 }, { frame: 20, gain: 1.5 }, { frame: 28, gain: 1.5 }, { frame: 30, gain: 1 },
    ] }, document.audio_tracks[0]!.clips[1]] }, document.audio_tracks[1]],
  });
});

it("applies a gain change to an explicitly unlocked long ambience source only inside a single shot", () => {
  const { document } = withDialogue();
  const track = document.audio_tracks[1]!;
  track.locked = false;
  const gain = (start_frame: number, gain_multiplier = 0.5) => compileCreationDocumentProposal(document, {
    adjust_audio_range: { track_id: track.id, clip_id: track.clips[0]!.id, start_frame, duration_frames: 10, gain_multiplier },
  });
  const adjusted = videoCreationDocumentSchema.parse(gain(203));
  expect(adjusted.audio_tracks[1]!.clips[0]!.gain_envelope?.[0]).toEqual({ frame: 203, gain: 1 });
  expect(() => gain(195)).toThrow(z.ZodError);
  expect(() => gain(203, 1)).toThrow(z.ZodError);
  track.locked = true;
  expect(() => gain(203)).toThrow(z.ZodError);
});

it.each([24, 52, 63])("can add another non-overlapping replacement starting at frame %i", start_frame => {
  const { document, sources } = withDialogue();
  const first = compileDialogueRange(document, request, sources);
  const before = structuredClone(first);
  const next = compileDialogueRange(first, { ...request, start_frame, source_in_frame: 17 }, sources);
  const [original, firstPatch] = first.audio_tracks[0]!.clips;
  const nextClips = next.audio_tracks[0]!.clips;
  const nextOriginal = nextClips.find(clip => clip.id === original!.id)!;
  const nextPatch = nextClips.find(clip => clip.start_frame === start_frame)!;
  expect(nextOriginal.gain_envelope).toEqual(expect.arrayContaining(original!.gain_envelope!));
  expect(new Set(nextOriginal.gain_envelope!.map(point => point.frame)).size).toBe(nextOriginal.gain_envelope!.length);
  expect(nextClips.find(clip => clip.id === firstPatch!.id)).toEqual(firstPatch);
  expect(nextPatch).toMatchObject({ source_in_frame: 17, fade_in_frames: 2, fade_out_frames: 2 });
  expect(next.artifacts).toEqual(first.artifacts);
  expect(next.audio_tracks[1]).toEqual(first.audio_tracks[1]);
  expect(first).toEqual(before);
  expectIssue(() => compileDialogueRange(first, { ...request, start_frame: 45 }, sources), "clip_id");
});

it("generates a composition-compatible replacement ID for a maximal original clip ID", () => {
  const { document, sources } = withDialogue();
  const clip_id = "x".repeat(160);
  document.audio_tracks[0]!.clips[0]!.id = clip_id;
  const next = compileDialogueRange(document, { ...request, clip_id }, sources);
  const [original, replacement] = next.audio_tracks[0]!.clips;
  expect(original!.id).toBe(clip_id);
  expect(replacement!.id.length).toBeLessThanOrEqual(160);
});
