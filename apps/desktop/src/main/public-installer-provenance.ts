import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { open, writeFile } from "node:fs/promises";
import { promisify } from "node:util";

const exec = promisify(execFile);
const quarantineAttribute = "com.apple.quarantine";
const quarantineDownloadFlag = 0x0001;
const quarantineHardFlag = 0x0004;
const quarantineApprovedFlag = 0x0040;
const maximumMetadataBytes = 16_384;

async function runXattr(args: string[]): Promise<string> {
  const { stdout } = await exec("/usr/bin/xattr", args, {
    env: { LANG: "C", LC_ALL: "C", PATH: "/usr/bin:/bin" },
    maxBuffer: maximumMetadataBytes,
    shell: false,
    timeout: 5_000,
  });
  return stdout;
}

function hasRestrictiveQuarantine(value: string): boolean {
  const fields = /^([a-f0-9]{4,8});[a-f0-9]+;[^;\r\n]+;[^\r\n]*$/iu.exec(value.trim());
  if (fields === null) return false;
  const flags = Number.parseInt(fields[1]!, 16);
  return (flags & quarantineHardFlag) !== 0 ||
    ((flags & quarantineDownloadFlag) !== 0 && (flags & quarantineApprovedFlag) === 0);
}

async function markMacInstaller(path: string): Promise<void> {
  const attributes = (await runXattr(["-s", path])).split(/\r?\n/u);
  if (attributes.includes(quarantineAttribute) &&
    hasRestrictiveQuarantine(await runXattr(["-sp", quarantineAttribute, path]))) return;

  // Mark an ordinary internet download without recording a Launch Services event.
  const timestamp = Math.floor(Date.now() / 1_000).toString(16);
  const quarantine = `0081;${timestamp};onePix;`;
  await runXattr(["-sw", quarantineAttribute, quarantine, path]);
  if ((await runXattr(["-sp", quarantineAttribute, path])).trim() !== quarantine) {
    throw new Error("Installer quarantine was not retained");
  }
}

async function readWindowsZone(stream: string): Promise<number | undefined> {
  let handle;
  try {
    handle = await open(stream, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") return undefined;
    throw error;
  }
  try {
    const buffer = Buffer.alloc(maximumMetadataBytes + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset > maximumMetadataBytes) throw new Error("Installer zone metadata is too large");
    const data = buffer.subarray(0, offset);
    const encoding = data[0] === 0xff && data[1] === 0xfe ? "utf16le" : "utf8";
    const lines = data.toString(encoding).split(/\r?\n/u);
    if (lines.shift()?.trim().toLowerCase() !== "[zonetransfer]") return undefined;
    const zone = /^ZoneId[ \t]*=[ \t]*([0-4])$/iu;
    const values: number[] = [];
    for (const line of lines) {
      if (line.trim().startsWith("[")) break;
      const value = zone.exec(line.trim());
      if (value !== null) values.push(Number(value[1]));
    }
    if (values.length > 1) throw new Error("Installer zone metadata contains multiple zone values");
    return values[0];
  } finally {
    await handle.close();
  }
}

async function markWindowsInstaller(path: string): Promise<void> {
  const stream = `${path}:Zone.Identifier`;
  const existing = await readWindowsZone(stream);
  if (existing === 3 || existing === 4) return;

  await writeFile(stream, "[ZoneTransfer]\r\nZoneId=3\r\n", {
    flag: constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0),
  });
  if (await readWindowsZone(stream) !== 3) throw new Error("Installer Internet zone was not retained");
}

export async function markInstallerProvenance(path: string): Promise<void> {
  if (process.platform === "darwin") await markMacInstaller(path);
  if (process.platform === "win32") await markWindowsInstaller(path);
}
