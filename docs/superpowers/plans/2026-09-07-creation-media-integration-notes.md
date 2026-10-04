# onePix media integration findings

These are inspected dependencies and proposed compiler rules for the pending P3 composition implementation plan. The separate `2026-09-07-creation-media-timing.md` task now implements reviewed exact tick/time-base inspection and opt-in decoded counts; other capabilities below remain pending and are not completed media acceptance.

## Current ownership and runtime boundaries

- `CreationDocumentV1` can retain exact media artifacts from different stage pipeline task IDs. `mediaJobSchema` and `FfmpegMediaExecutor` correctly require every input reference to belong to the execution task. Final composition must use a trusted session-scoped import/materialization step that verifies the source artifact against admitted work/operation provenance and registers the same verified bytes/digest under the destination task. Do not weaken the media executor's task boundary or let a model reassign an arbitrary artifact's task ID.
- The existing `ArtifactStore.put/get/list` and `StandardArtifactManifestRegistry.bind/resolve` provide byte and manifest primitives. Asset-based `materializeVisual` already verifies/publishes a ResourceRef into task-owned artifacts. Reuse these mechanisms with durable scoped import receipts; no paid generation is needed to reuse identical media bytes. Restart must rebuild verified manifest bindings from committed artifact records rather than rely on an in-memory registry.
- `pipeline.execute` reports a pipeline task ID. The new operation adapter must observe the actual result, retain that ID as its receipt and only then admit verified final artifacts. A dispatched job is not a finished preview.
- Existing media jobs cover segment/concat/concatAudio/mixBgm and frame extraction, not the new multi-track CreationDocument timeline. The current segment/concat canonical profile always has audio. A silent or no-narration work is legal in the domain, but actual final silent/independent-audio output remains to be implemented and measured.
- Domain output dimensions permit up to 8192 per side, whereas current media admission is more restrictive. Unsupported output must be reported explicitly. Do not silently reduce the requested canvas or weaken memory guards merely to accept the document.
- Existing normalized probe durations are rounded to milliseconds. They are insufficient by themselves to prove exact frame counts, transition handles or source trimming at rational fps. Retain precise stream/frame timing inspection at media execution and verify the rendered result against integer-frame requirements.

## Verified filter availability and reference behavior

Read-only inspection of the existing cached macOS x64 FFmpeg returned `zoompan`, `xfade`, `fade`, `trim`, `setpts`, `settb`, `fps`, `format`, `concat`, `adelay`, `amix`, `atrim`, `asetpts`, `afade`, `volume`, `alimiter`, `aresample`, `drawtext`, `subtitles` and `overlay`. This is host-binary capability evidence only, not cross-platform render evidence. Current runtime manifest/verifier contracts promise only the smaller old filter set; extend and test those actual capability checks when composition uses more filters.

The official filter reference requires matching constant fps, dimensions, pixel format and timebase for xfade. Trim/atrim do not automatically reset timestamps, and zoompan has defaults for size, frame count and fps that must be overridden from the work. Audio mixing normalization and duration policy also need explicit choices so adding a track does not silently change timing. [FFmpeg filter reference](https://ffmpeg.org/ffmpeg-filters.html#xfade)

## Proposed fixed-duration transition rule

This is a onePix compiler design, not an FFmpeg guarantee. Keep authored visual clips adjacent and non-overlapping in their core timeline. A transition at cut frame `t` with `d` frames occupies `[t - floor(d/2), t + (d - floor(d/2)))`. The outgoing source needs the post-cut handle; the incoming source needs the pre-cut handle. Extend each compiled source by its needed handles, then overlap those extensions during composition. The sum of source extensions equals the total transition overlaps, leaving the authored sequence duration unchanged.

The compiler must verify actual source handles and reject insufficient media. An explicit edit may shorten a transition or adjust a trim; silent looping/frozen-frame padding is not an acceptable repair for a required dynamic shot. Tests must include odd transition lengths, internal clips with handles on both ends, rational fps, exact total output frames and short media rejection. Use fixed numeric parameters from validated Scene/Timeline JSON, never model-generated filter expressions or shell commands.

## Sound, previews and required next evidence

The sound-editing increment adds explicit track roles/locks and protects exact source refs, timing/gain and the rational frame clock against whole-work proposals. Existing visual edits preserve independent sound. Actual source-audio stream presence, duration, fades, envelopes and dialogue ducking still belong to the composer/quality layer. A video artifact reference alone does not prove that it contains audible source audio.

Preview and export must compile the same selected work/timeline revision, with resolution/encoding quality as an explicit output variant. Caption/title overlays need real text measurement and shared safe-area layout. All new composition paths must be registered in the deterministic kernel and used by the existing one-click and approved-plan full pipelines as well as interactive stage operations.

P3 acceptance still requires real mixed image/video composition, a no-narration music piece, source-sound preservation, motion requirements, local third-shot replacement without unrelated generation, exact preview/export version identity and measured 1080×1920/30 fps/60 seconds±1 second output. Small filter probes or unit compiler fixtures do not substitute for those scenarios.

## Implemented timing predecessor

`ExactMediaTiming` / `exactMediaTimingSchema` and `exactSourceRangeFits` are now exported by media. `FfmpegProbeAdapter.inspect` accepts trusted `countFrames: true` and returns frozen `audioExact` / `videoExact` tick/count evidence. Missing/unsafe fields remain unavailable; source-range comparison uses exact BigInt rational cross-products. A real silent 30000/1001 fps, 30-frame fixture is decoded and its 30/31-frame source boundary verified. This supplies timing evidence for the compiler; it does not establish CFR, gap-free PTS, audible audio or complete composition.
