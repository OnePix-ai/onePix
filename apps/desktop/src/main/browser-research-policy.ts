import { isIP } from "node:net";

export interface PublicAddressRecord {
  readonly address: string;
  readonly family: number;
}

export interface PublicAddressResolver {
  resolve(hostname: string): Promise<readonly PublicAddressRecord[]>;
}

const blockedHostnames = new Set([
  "instance-data",
  "instance-data.ec2.internal",
  "localhost",
  "metadata",
  "metadata.google.internal",
]);

export async function validatePublicResearchUrl(
  value: string,
  resolver: PublicAddressResolver,
): Promise<URL> {
  try {
    const url = new URL(value);
    const hostname = stripIpv6Brackets(url.hostname).toLowerCase();
    if (
      url.protocol !== "https:" ||
      url.username !== "" ||
      url.password !== "" ||
      url.hash !== "" ||
      (url.port !== "" && url.port !== "443") ||
      hostname === "" ||
      blockedHostnames.has(hostname) ||
      hostname.endsWith(".localhost") ||
      hostname.endsWith(".local") ||
      hostname.endsWith(".internal")
    ) {
      throw new Error("unsafe");
    }
    const literalFamily = isIP(hostname);
    const addresses = literalFamily === 0
      ? await resolver.resolve(hostname)
      : [{ address: hostname, family: literalFamily }];
    if (
      addresses.length === 0 ||
      addresses.length > 32 ||
      addresses.some(({ address, family }) =>
        (family !== 4 && family !== 6) || !isPublicResearchAddress(address)
      )
    ) {
      throw new Error("unsafe");
    }
    return url;
  } catch {
    throw new Error("Browser research URL is unsafe");
  }
}

export function isPublicResearchAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return isPublicIpv4(address);
  if (family === 6) return isPublicIpv6(address);
  return false;
}

function isPublicIpv4(address: string): boolean {
  const parts = address.split(".").map(Number);
  if (
    parts.length !== 4 ||
    parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  ) return false;
  const value = parts.reduce((result, part) => (result << 8) | part, 0) >>> 0;
  return ![
    ["0.0.0.0", 8],
    ["10.0.0.0", 8],
    ["100.64.0.0", 10],
    ["127.0.0.0", 8],
    ["169.254.0.0", 16],
    ["172.16.0.0", 12],
    ["192.0.0.0", 24],
    ["192.0.2.0", 24],
    ["192.168.0.0", 16],
    ["198.18.0.0", 15],
    ["198.51.100.0", 24],
    ["203.0.113.0", 24],
    ["224.0.0.0", 4],
    ["240.0.0.0", 4],
  ].some(([network, prefix]) => inIpv4Prefix(value, ipv4Number(network as string), prefix as number));
}

function ipv4Number(address: string): number {
  return address.split(".").map(Number)
    .reduce((result, part) => (result << 8) | part, 0) >>> 0;
}

function inIpv4Prefix(value: number, network: number, prefix: number): boolean {
  const mask = prefix === 0 ? 0 : (0xffff_ffff << (32 - prefix)) >>> 0;
  return (value & mask) === (network & mask);
}

function isPublicIpv6(address: string): boolean {
  const value = ipv6Number(address);
  if (value === undefined) return false;
  const globalNetwork = 0x2000n << 112n;
  if (!inIpv6Prefix(value, globalNetwork, 3)) return false;
  const documentationNetwork = 0x20010db8n << 96n;
  return !inIpv6Prefix(value, documentationNetwork, 32);
}

function inIpv6Prefix(value: bigint, network: bigint, prefix: number): boolean {
  const shift = BigInt(128 - prefix);
  return (value >> shift) === (network >> shift);
}

function ipv6Number(address: string): bigint | undefined {
  let normalized = stripIpv6Brackets(address).toLowerCase();
  const zoneIndex = normalized.indexOf("%");
  if (zoneIndex >= 0) normalized = normalized.slice(0, zoneIndex);
  const halves = normalized.split("::");
  if (halves.length > 2) return undefined;
  const left = halves[0] === "" ? [] : halves[0]!.split(":");
  const right = halves.length === 1 || halves[1] === "" ? [] : halves[1]!.split(":");
  const expandIpv4 = (segments: string[]): string[] => {
    const last = segments.at(-1);
    if (last === undefined || !last.includes(".")) return segments;
    const value = ipv4Number(last);
    return [...segments.slice(0, -1), ((value >>> 16) & 0xffff).toString(16), (value & 0xffff).toString(16)];
  };
  const expandedLeft = expandIpv4(left);
  const expandedRight = expandIpv4(right);
  const omitted = 8 - expandedLeft.length - expandedRight.length;
  if ((halves.length === 1 && omitted !== 0) || omitted < 0) return undefined;
  const segments = [
    ...expandedLeft,
    ...Array.from({ length: omitted }, () => "0"),
    ...expandedRight,
  ];
  if (segments.length !== 8 || segments.some((segment) => !/^[a-f0-9]{1,4}$/u.test(segment))) {
    return undefined;
  }
  return segments.reduce((result, segment) => (result << 16n) | BigInt(`0x${segment}`), 0n);
}

function stripIpv6Brackets(value: string): string {
  return value.startsWith("[") && value.endsWith("]") ? value.slice(1, -1) : value;
}
