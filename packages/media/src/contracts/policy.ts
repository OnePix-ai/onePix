export const mediaLimits = Object.freeze({
  downloadBytes: 512 * 1024 * 1024,
  downloadRedirects: 4,
  ffmpegLogBytes: 256 * 1024,
  maxCanvasPixels: 1920 * 1920,
  // Original provider output is verified and stored without rendering a new canvas.
  maxProviderOutputPixels: 4096 * 2160,
  maxProviderPngPixels: 2048 * 2048,
  maxPngBytes: 24 * 1024 * 1024,
  maxRenderConcurrency: 2,
  renderTimeoutMs: 15_000,
  maxRenderTimeoutMs: 30_000,
  speechCharacters: 20_000,
  templateAssetBytes: 32 * 1024 * 1024,
  templateBundleBytes: 96 * 1024 * 1024,
});
