import type { LocalServiceCapability } from "../resource-policy/download.js";

const authenticCapabilities = new WeakSet<object>();

export interface LocalServiceSettings {
  readonly host: string;
  readonly port: number;
  readonly protocol: "http:" | "https:";
}

export function createLocalServiceCapability(
  settings: LocalServiceSettings,
): LocalServiceCapability {
  let hostSetting: unknown;
  let portSetting: unknown;
  let protocolSetting: unknown;
  try {
    ({ host: hostSetting, port: portSetting, protocol: protocolSetting } =
      settings as unknown as Record<string, unknown>);
  } catch {
    throw invalidSettings();
  }
  if (
    settings === null ||
    typeof settings !== "object" ||
    (protocolSetting !== "http:" && protocolSetting !== "https:") ||
    !Number.isInteger(portSetting) ||
    (portSetting as number) < 1 ||
    (portSetting as number) > 65_535 ||
    typeof hostSetting !== "string" ||
    hostSetting.length === 0
  ) {
    throw invalidSettings();
  }
  const protocol = protocolSetting;
  const port = portSetting as number;

  let origin: string;
  let host: string;
  try {
    const url = new URL(
      `${protocol}//${formatHost(hostSetting)}:${port}/`,
    );
    if (
      url.username !== "" ||
      url.password !== "" ||
      url.pathname !== "/" ||
      url.search !== "" ||
      url.hash !== ""
    ) {
      throw invalidSettings();
    }
    origin = url.origin;
    host = unbracket(url.hostname).toLowerCase();
  } catch {
    throw invalidSettings();
  }

  const capability = Object.freeze({
    allows(source: string): boolean {
      try {
        const candidate = new URL(source);
        return (
          candidate.username === "" &&
          candidate.password === "" &&
          candidate.protocol === protocol &&
          candidate.origin === origin
        );
      } catch {
        return false;
      }
    },
    host,
    port,
    protocol,
  }) as LocalServiceCapability;
  authenticCapabilities.add(capability);
  return capability;
}

export function isLocalServiceCapability(
  value: unknown,
): value is LocalServiceCapability {
  return (
    typeof value === "object" &&
    value !== null &&
    authenticCapabilities.has(value)
  );
}

function formatHost(host: string): string {
  if (host.includes("@") || host.includes("/") || host.includes("\\")) {
    throw invalidSettings();
  }
  if (host.includes(":") && !(host.startsWith("[") && host.endsWith("]"))) {
    return `[${host}]`;
  }
  return host;
}

function unbracket(value: string): string {
  return value.startsWith("[") && value.endsWith("]")
    ? value.slice(1, -1)
    : value;
}

function invalidSettings(): TypeError {
  return new TypeError("Local service settings are invalid");
}
