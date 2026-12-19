/** Input combinations shared by creation preflight and HappyWan submission. */
export function isValidHappyWanMedia(roles: readonly string[], mode: string, ratio: string, duration: number): boolean {
  const counts = { first_frame: 0, last_frame: 0, reference_image: 0, reference_video: 0, reference_audio: 0 };
  for (const role of roles) {
    if (!Object.hasOwn(counts, role)) return false;
    counts[role as keyof typeof counts]++;
  }
  const frames = counts.first_frame + counts.last_frame;
  if (counts.first_frame > 1 || counts.last_frame > 1 || (frames > 0 && frames !== roles.length) ||
      counts.reference_image > 50 || counts.reference_video > 10 || counts.reference_audio > 10) return false;
  switch (mode) {
    case "auto": return true;
    case "reference": return roles.length > 0 && frames === 0;
    case "edit": return counts.reference_video > 0 && ratio === "adaptive" && duration === -1;
    case "extend": return counts.reference_video > 0 && counts.reference_video === roles.length && ratio === "adaptive";
    default: return false;
  }
}

/** Documented limits for one locally selected HappyWan source. */
export const happyWanLocalMedia = {
  image: { maxBytes: 30 * 1024 * 1024, mediaTypes: ["image/jpeg", "image/png", "image/webp", "image/gif", "image/bmp", "image/heic", "image/heif", "image/tiff"] },
  audio: { maxBytes: 15 * 1024 * 1024, mediaTypes: ["audio/mpeg", "audio/wav", "audio/x-wav"] },
  video: { maxBytes: 200 * 1024 * 1024, mediaTypes: ["video/mp4", "video/quicktime"] },
} as const;

export function isHappyWanSelection(selection: { model_id: string; provider_id: string; workflow_id?: string | undefined }): boolean {
  if (selection.workflow_id) return false;
  if (selection.provider_id === "aliyun-token-plan") return selection.model_id === "happywan";
  return selection.provider_id === "dashscope" && ["happywan", "happywan-prime", "happywan-prime-us"].includes(selection.model_id);
}

export function isHappyWanPrimeSelection(selection: Parameters<typeof isHappyWanSelection>[0]): boolean {
  return isHappyWanSelection(selection) && selection.model_id === "happywan-prime";
}

export function validHappyWanOutput(
  selection: Parameters<typeof isHappyWanSelection>[0], roles: readonly string[], parameters: Readonly<Record<string, unknown>>,
): boolean {
  const fourK = parameters.resolution === "4K";
  const cinemaRatio = parameters.ratio === "UHD" || parameters.ratio === "DCI";
  if (!isHappyWanPrimeSelection(selection) && (fourK || cinemaRatio || parameters.dynamic_range !== undefined)) return false;
  if (!fourK) return !cinemaRatio && parameters.dynamic_range !== "hdr";
  return (parameters.output_format ?? "mp4") === "mp4" && !((cinemaRatio || parameters.ratio === "16:9") &&
    roles.some(kind => kind === "first_frame" || kind === "last_frame"));
}

export const happyWanRatios = ["adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] as const;
export const happyWanResolutions = ["480P", "720P", "1080P"] as const;
export const happyWanTaskTypes = ["auto", "reference", "edit", "extend"] as const;
export const happyWanFormats = ["mp4", "mov"] as const;
export const happyWanDurations = Object.freeze([-1, ...Array.from({length: 44}, (_, index) => index + 2)]);
export const happyWanDefaults = Object.freeze({
  reference_task_type: "auto", ratio: "adaptive", resolution: "1080P", duration: -1,
  audio: true, watermark: false, return_last_frame: false, output_format: "mp4",
});

/** Keep the existing attachment allowance and admit larger documented media for streaming. */
export function creationFileByteLimit(mediaType: string): number {
  const policy = Object.values(happyWanLocalMedia).find(item => item.mediaTypes.some(mime => mime === mediaType));
  return Math.max(16 * 1024 * 1024, policy?.maxBytes ?? 0);
}
