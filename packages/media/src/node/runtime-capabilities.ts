/** The deterministic media routes use these capabilities; runtime pins remain separate. */
export const runtimeDecoders = Object.freeze(["aac", "h264", "mjpeg", "png", "webp", "pcm_f32le", "pcm_s16le"] as const);
export const runtimeEncoders = Object.freeze(["aac", "libx264", "png", "pcm_f32le", "rawvideo"] as const);
export const runtimeFilters = Object.freeze([
  "adelay", "aeval", "aformat", "alimiter", "aloop", "amix", "apad", "aresample", "asetpts", "atrim",
  "blend", "color", "concat", "crop", "format", "fps", "geq", "hflip", "loop", "overlay", "pad", "pan", "scale",
  "setpts", "setsar", "settb", "split", "transpose", "trim", "vflip", "zoompan",
] as const);
export const runtimeInputFormats = Object.freeze(["image2", "f32le", "jpeg_pipe", "webp_pipe"] as const);
export const runtimeFormatChecks = Object.freeze([
  { direction: "D", name: "image2" }, { direction: "D", name: "f32le" }, { direction: "D", name: "jpeg_pipe" }, { direction: "D", name: "webp_pipe" },
  { direction: "E", name: "mp4" }, { direction: "E", name: "f32le" }, { direction: "E", name: "rawvideo" },
] as const);
export const runtimeVerifiedFormats = Object.freeze(["image2", "mp4", "f32le", "rawvideo", "jpeg_pipe", "webp_pipe"] as const);
