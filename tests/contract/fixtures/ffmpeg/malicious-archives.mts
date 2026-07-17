import { writeFile } from "node:fs/promises";
import { join } from "node:path";

// Generates tiny malformed archives without checking binary fixtures into git.

export interface ZipFixtureEntry {
  data?: Buffer | string;
  externalAttributes?: number;
  name: string;
  uncompressedSize?: number;
  versionMadeBy?: number;
}

export interface MaliciousZipCase {
  entries: ZipFixtureEntry[];
  error: RegExp;
  name: string;
}

const ZIP_VERSION = 20;
const UTF8_FLAG = 0x0800;
const UNIX_VERSION_MADE_BY = (3 << 8) | ZIP_VERSION;
const REGULAR_FILE_ATTRIBUTES = 0o100644 << 16;
const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024;

const expectedExecutableEntries: ZipFixtureEntry[] = [
  { name: "bin/ffmpeg", data: "ffmpeg" },
  { name: "bin/ffprobe", data: "ffprobe" },
];

export const maliciousZipCases: MaliciousZipCase[] = [
  {
    name: "absolute entry",
    entries: [{ name: "/bin/ffmpeg" }],
    error: /absolute/iu,
  },
  {
    name: "traversal entry",
    entries: [{ name: "bin/../ffmpeg" }],
    error: /traversal/iu,
  },
  {
    name: "backslash entry",
    entries: [{ name: "bin\\ffmpeg" }],
    error: /backslash/iu,
  },
  {
    name: "symbolic link",
    entries: [
      {
        name: "bin/ffmpeg",
        data: "../outside",
        externalAttributes: 0o120777 << 16,
        versionMadeBy: UNIX_VERSION_MADE_BY,
      },
    ],
    error: /regular file/iu,
  },
  {
    name: "non-regular file",
    entries: [
      {
        name: "bin/ffmpeg",
        externalAttributes: 0o010644 << 16,
        versionMadeBy: UNIX_VERSION_MADE_BY,
      },
    ],
    error: /regular file/iu,
  },
  {
    name: "duplicate normalized name",
    entries: [
      { name: "bin/ffmpeg", data: "first" },
      { name: "bin//ffmpeg", data: "second" },
    ],
    error: /duplicate normalized/iu,
  },
  {
    name: "oversized entry",
    entries: [
      {
        name: "bin/ffmpeg",
        data: "small body with a dishonest central directory",
        uncompressedSize: MAX_ARCHIVE_BYTES + 1,
      },
    ],
    error: /entry.*512 MiB|512 MiB.*entry/iu,
  },
  {
    name: "unexpected executable candidate",
    entries: [
      ...expectedExecutableEntries,
      { name: "bin/ffplay.exe", data: "unexpected" },
    ],
    error: /unexpected executable/iu,
  },
];

export async function writeZipFixture(
  root: string,
  name: string,
  entries: ZipFixtureEntry[],
): Promise<string> {
  const path = join(root, `${name.replaceAll(" ", "-")}.zip`);
  await writeFile(path, createZip(entries));
  return path;
}

function createZip(entries: ZipFixtureEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let localOffset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const data = Buffer.isBuffer(entry.data)
      ? entry.data
      : Buffer.from(entry.data ?? "fixture", "utf8");
    const checksum = crc32(data);
    const declaredSize = entry.uncompressedSize ?? data.length;
    const versionMadeBy = entry.versionMadeBy ?? UNIX_VERSION_MADE_BY;
    const externalAttributes = entry.externalAttributes ?? REGULAR_FILE_ATTRIBUTES;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(ZIP_VERSION, 4);
    localHeader.writeUInt16LE(UTF8_FLAG, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(data.length, 18);
    localHeader.writeUInt32LE(declaredSize, 22);
    localHeader.writeUInt16LE(name.length, 26);
    localParts.push(localHeader, name, data);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(versionMadeBy, 4);
    centralHeader.writeUInt16LE(ZIP_VERSION, 6);
    centralHeader.writeUInt16LE(UTF8_FLAG, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(data.length, 20);
    centralHeader.writeUInt32LE(declaredSize, 24);
    centralHeader.writeUInt16LE(name.length, 28);
    centralHeader.writeUInt32LE(externalAttributes >>> 0, 38);
    centralHeader.writeUInt32LE(localOffset, 42);
    centralParts.push(centralHeader, name);

    localOffset += localHeader.length + name.length + data.length;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(localOffset, 16);
  return Buffer.concat([...localParts, centralDirectory, end]);
}

function crc32(data: Buffer): number {
  let checksum = 0xffffffff;
  for (const byte of data) {
    checksum = (checksum >>> 8) ^ crcTable[(checksum ^ byte) & 0xff]!;
  }
  return (checksum ^ 0xffffffff) >>> 0;
}

const crcTable = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = (value & 1) === 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  return value >>> 0;
});
