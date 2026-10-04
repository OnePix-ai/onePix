import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { PNG } from "pngjs";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

const repositoryRoot = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const brandRoot = join(repositoryRoot, "resources", "brand");

interface BuilderConfig {
  mac: { icon?: string };
  win: { icon?: string };
}

describe("onePix brand icon", () => {
  it("keeps the approved geometry and oriental-modern treatment in the canonical assets", async () => {
    const [svg, pngBytes] = await Promise.all([
      readFile(join(brandRoot, "onepix-icon.svg"), "utf8"),
      readFile(join(brandRoot, "onepix-icon-1024.png")),
    ]);
    const png = PNG.sync.read(pngBytes);

    expect(svg).toContain('<rect width="1024" height="1024" fill="url(#paper)"/>');
    expect(svg).toContain('<rect y="452" width="1024" height="120" fill="#1B1B19"/>');
    expect(svg).toContain('<rect x="368" y="368" width="288" height="288" fill="#D94B3D"/>');
    expect(svg).toContain('dy="16" stdDeviation="18" flood-color="#5B3029"');
    expect(svg).toContain('dy="3" stdDeviation="4" flood-color="#3A221E"');
    expect(png.width).toBe(1024);
    expect(png.height).toBe(1024);
    expect(png.colorType).toBe(2);

    const rgbaAt = (x: number, y: number): readonly number[] => {
      const offset = (y * png.width + x) * 4;
      return [...png.data.subarray(offset, offset + 4)];
    };
    expect(rgbaAt(0, 0)).toEqual([222, 217, 208, 255]);
    expect(rgbaAt(0, 1023)).toEqual([209, 202, 192, 255]);
    expect(rgbaAt(100, 512)).toEqual([27, 27, 25, 255]);
    expect(rgbaAt(512, 500)).toEqual([217, 75, 61, 255]);
    expect(rgbaAt(367, 512)).not.toEqual([217, 75, 61, 255]);
    expect(rgbaAt(368, 512)).toEqual([217, 75, 61, 255]);
    expect(rgbaAt(655, 512)).toEqual([217, 75, 61, 255]);
    expect(rgbaAt(656, 512)).not.toEqual([217, 75, 61, 255]);
  });

  it("provides valid macOS and Windows application icon containers", async () => {
    const icnsPath = join(brandRoot, "onepix-icon.icns");
    const icoPath = join(brandRoot, "onepix-icon.ico");

    expect(existsSync(icnsPath)).toBe(true);
    expect(existsSync(icoPath)).toBe(true);

    const [icns, ico] = await Promise.all([readFile(icnsPath), readFile(icoPath)]);
    expect(icns.subarray(0, 4).toString("ascii")).toBe("icns");
    expect(icns.readUInt32BE(4)).toBe(icns.byteLength);
    expect([...ico.subarray(0, 4)]).toEqual([0, 0, 1, 0]);
    expect(ico.readUInt16LE(4)).toBe(7);
  });

  it("uses the same canonical mark for macOS and Windows packaging", async () => {
    const config = parseYaml(
      await readFile(join(repositoryRoot, "electron-builder.yml"), "utf8"),
    ) as BuilderConfig;

    expect(config.mac.icon).toBe("../../resources/brand/onepix-icon.icns");
    expect(config.win.icon).toBe("../../resources/brand/onepix-icon.ico");
  });
});
