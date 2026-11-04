import { PNG } from "pngjs";
import { outputSpecSchema } from "@onepix/domain";
/** Bounded transparent source for authored graphic shots; all text remains in shared scene planes. */
export function createGraphicSource(width: number, height: number): Uint8Array {
  const png = createCanvas(width, height); png.data.fill(0);
  return new Uint8Array(PNG.sync.write(png));
}

function createCanvas(width: number, height: number): PNG {
  outputSpecSchema.parse({ schema_version: 1, width, height, fps: { numerator: 1, denominator: 1 }, duration_frames: 1, duration_tolerance_frames: 0 });
  if (width * height > 1920 * 1920) throw Error("Graphic canvas exceeds composition capacity");
  return new PNG({ width, height });
}

/** storyboard-pixels-v1: fixed preview marker, never authored subtitle text. */
export function createStoryboardSource(width: number, height: number): Uint8Array {
  // Validate the same finite canvas before allocation.
  const png = createCanvas(width, height);
  const pixel = (x: number, y: number, color: readonly [number, number, number]) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const offset = (y * width + x) * 4;
    png.data[offset] = color[0];
    png.data[offset + 1] = color[1];
    png.data[offset + 2] = color[2];
    png.data[offset + 3] = 255;
  };
  const background = [31, 41, 55] as const, grid = [71, 85, 105] as const, ink = [250, 204, 21] as const;
  const cell = Math.max(16, Math.floor(Math.min(width, height) / 8));
  const border = Math.max(2, Math.floor(Math.min(width, height) / 100));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    pixel(x, y, x < border || y < border || x >= width - border || y >= height - border ? ink : x % cell === 0 || y % cell === 0 ? grid : background);
  }
  const glyphs = [
    [15,16,16,14,1,1,30], [31,4,4,4,4,4,4], [14,17,17,17,17,17,14],
    [30,17,17,30,20,18,17], [17,17,10,4,4,4,4], [30,17,17,30,17,17,30],
    [14,17,17,17,17,17,14], [14,17,17,31,17,17,17], [30,17,17,30,20,18,17], [30,17,17,17,17,17,30],
  ]; // S T O R Y B O A R D
  const scale = Math.max(1, Math.floor(Math.min(width / 72, height / 32)));
  const left = Math.floor((width - (glyphs.length * 6 - 1) * scale) / 2);
  for (const fraction of [0.25, 0.5, 0.75]) {
    const top = Math.floor(height * fraction - 3.5 * scale);
    for (let g = 0; g < glyphs.length; g++) for (let row = 0; row < 7; row++) for (let col = 0; col < 5; col++) {
      if ((glyphs[g]![row]! & (1 << (4 - col))) === 0) continue;
      for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) pixel(left + (g * 6 + col) * scale + dx, top + row * scale + dy, ink);
    }
  }
  return new Uint8Array(PNG.sync.write(png));
}
