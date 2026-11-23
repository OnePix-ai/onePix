---
name: ffmpeg
description: Use when a onePix video needs FFmpeg checks for media properties, silence, loudness, cut continuity, localized editing, or preview and export.
---
# FFmpeg

Use this method for local media work inside a onePix creation task. Work from the current adopted revision and the exact task-owned artifact. When an artifact needs to be identified, read `creation.quality.review` and use its current publication output. Retain that identity and the measured interval with the evidence. Use commands advertised in the current task. Read a deferred contract through `creation.tools.describe` before supplying its input.

## Inspect before editing

| Need | Current onePix route |
| --- | --- |
| Identify a render's format, duration, video dimensions and audio track | Use `creation.media.inspect` with `mode: "video-properties"` and the exact current artifact. Treat `r_frame_rate` as a nominal probe value. Use the adopted timeline and decoded frame evidence for exact frame positions. |
| Check a dip in volume, a loud line or digital silence | Use `creation.media.inspect` with `mode: "audio-levels"`, `start_ms` and `end_ms`. This local measurement uses no model. Use a nonempty half-open interval of at most 30 seconds. Read the sample peak, RMS and longest digital silence on the reported mono 48 kHz review track. All-zero PCM has null dBFS levels. |
| Check a questioned line against the authored subtitles | Use `creation.asset.analyze` with `mode: "transcription"` and `audio_range` on the exact current artifact when transcription is authorized. Compare interval text and authored cues. Word timing, pronunciation and mouth movement require additional evidence. |
| Inspect a visual detail near a known time | Use `creation.asset.analyze` with `mode: "video"` and `video_frame_range` for a short half-open range. To compare cut edges, use `transition_frames` with the exact first timeline frame of each right-hand shot. Choose one of these scopes per call. Confirm vision is available under the original authorization. |
| Review the current render | Use `creation.quality.review` to locate current findings and their coverage. A sampled frame can support a claim about props, pose, lighting or framing in that frame. Motion across the cut requires evidence over time. |

Sample peak and RMS are level measurements. Report LUFS, true peak and isolated dialogue only when you have evidence measuring those quantities. Volume above digital silence can be ambience alone. If the composition has no audio track or the exact audio clock is unavailable, report that result before proposing a fix.

## Edit and verify

1. Read the target shot, source trims, existing cues, selected audio and locks. Use the user's timestamp or screenshot anchor to locate the interval. For a trim, use frame positions on the adopted timeline and preserve the source reference and adjacent shot timing outside the requested scope.
2. For an isolated level change, put `adjust_audio_range` inside the `document` of a `revise_document` proposal. Name the unlocked target clip and use short inward ramps. For a dialogue replacement, use `replace_dialogue_range` with an owned replacement. The `source_mix` option requires a complete replacement mix that already includes the intended ambience. Keep changes inside the requested range and preserve other tracks and adopted shots.
3. Use `creation.compose` for the selected preview or export. `purpose: "preview"` with `coverage: "ready-prefix"` renders the contiguous ready shots. Use the current continuation state when the user asks to continue. Describe a prefix as a stage preview. Use `purpose: "export"` for ready coverage within the original authorization.
4. Inspect the same interval in the new current render. Compare retained prior evidence by exact artifact and interval. Report the changed interval, the checks actually completed and any remaining uncertainty. Use `creation.quality.repair` only for an applicable current finding within the user's requested edit.

For “47–49 seconds is too quiet”, measure `47000` through `49000` first. Adjust the one matching unlocked audio window if the evidence supports a level change. Recompose and measure the same interval before reporting the result. For “the boat changes at the cut”, compare the two cut-edge frames before considering a retake of the affected shot.
