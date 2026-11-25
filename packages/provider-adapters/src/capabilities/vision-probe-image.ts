import { randomBytes } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";

const palette = [
  { name: "red", pixels: Buffer.from([220, 30, 45]) },
  { name: "green", pixels: Buffer.from([30, 170, 60]) },
  { name: "blue", pixels: Buffer.from([25, 85, 220]) },
  { name: "yellow", pixels: Buffer.from([245, 213, 25]) },
] as const;

const columns = 4;
const rows = 2;
const tile = 48;
const gap = 8;
const width = columns * (tile + gap) + gap;
const height = rows * (tile + gap) + gap;

/** Eight independently chosen colors appear only in the PNG pixels. */
export function createVisionProbeImage(): { imageUrl: string; colors: readonly string[] } {
  const pattern = Array.from(randomBytes(columns * rows), value => palette[value % palette.length]!);
  const stride = width * 3 + 1;
  const image = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) image.fill(255, y * stride + 1, (y + 1) * stride);
  for (const [index, { pixels }] of pattern.entries()) {
    const x = (index % columns) * (tile + gap) + gap;
    const top = Math.floor(index / columns) * (tile + gap) + gap;
    for (let y = top; y < top + tile; y++) {
      const start = y * stride + 1 + x * 3;
      image.fill(pixels, start, start + tile * 3);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(image)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
  return { imageUrl: `data:image/png;base64,${png.toString("base64")}`, colors: pattern.map(({ name }) => name) };
}

function pngChunk(type: string, data: Buffer): Buffer {
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, "ascii");
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return chunk;
}
