---
name: image-to-video
description: "Plan a motion clip with the selected image-to-video capability and the user’s granted prompt, frames, or ordered image, video and audio references."
---
Prepare one typed image-to-video request using the selected registered video capability, granted materials and available budget. Follow the current execution policy. Submit a plan for approval when plan review is enabled. An approved plan or direct creation continues within its authorized scope.

For a first-frame-only capability, use the supplied source image and motion prompt. For a scoped HappyWan model, send `images: []` and an ordered `media` array. Each entry carries its role and an exact task resource or a user-supplied HTTP(S) or DashScope temporary OSS URL. For text-only generation use an empty array. Media-only generation may use an empty prompt.

Choose the requested `reference_task_type`. Auto accepts first and last frames separately or together, or a sequence of reference images, videos and audio. Reference mode accepts reference roles. Edit requires reference video and may use other references. Extend uses reference video and returns the generated extension. Keep reference order consistent with the prompt. Use an authorized local video when the scoped capability advertises `local_video_upload`. Otherwise use a URL supplied by the user.

Preserve the requested duration, resolution, ratio, native audio, watermark, MP4 or MOV format, and optional `return_last_frame`. For edit use adaptive ratio and duration -1. For extend use adaptive ratio and the requested extension length. Present the measured output and the saved frame when requested.

For Wan 2.7 continuation or video editing, bind the source video as `first_clip`. For Wan 2.7 R2V, Wan 3.0 or Seedance, bind it as `reference_video`. Use the exact retained capability roles, provider-supported duration, ratio and resolution, and the source video's ordered position in `media`. Seedance takes HTTPS URLs. For Wan 2.7 R2V, pair reference audio immediately after its source image or video. Set its duration to at most 10 seconds when a reference video is present.

For Model Studio Wan 3.0 and Wan 3.0 Prime, use a first frame with an optional last frame, or up to ten images, five videos and five audio references. Supply a prompt, media, or both. The reference list can include one user-supplied document URL (`file`) or webpage URL (`link`) with `prompt_extend` enabled. Check `local_audio_upload` before using a local audio file. Keep input and output video within 30 seconds combined.

Only `happywan-prime` supports 4K output. Use MP4 for 4K, and enable HDR only at 4K. UHD and DCI require 4K without first or last frames.
