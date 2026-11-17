import { z } from "zod";

function normalizeProviderBasePath(value: string): string | undefined {
  if (value === "" || value === "/") return "";
  if (
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("//") ||
    /[%\\?#\p{White_Space}\p{Cc}\p{Cf}]/u.test(value) ||
    !/^\/(?:[A-Za-z0-9._~-]+\/)*[A-Za-z0-9._~-]+\/?$/u.test(value)
  ) {
    return undefined;
  }
  const canonical = value.endsWith("/") ? value.slice(0, -1) : value;
  if (canonical.split("/").some((segment) => segment === "." || segment === "..")) {
    return undefined;
  }
  return canonical;
}

export const providerBasePathSchema = z.string().transform((value, context) => {
  const normalized = normalizeProviderBasePath(value);
  if (normalized === undefined) {
    context.addIssue({
      code: "custom",
      message: "Provider base path is invalid",
    });
    return z.NEVER;
  }
  return normalized;
});

function parseExactOrigin(value: string, protocols: readonly string[]): URL | undefined {
  try {
    const url = new URL(value);
    const exact = protocols.includes(url.protocol) &&
      !url.hostname.includes("*") &&
      url.username === "" &&
      url.password === "" &&
      url.pathname === "/" &&
      url.search === "" &&
      url.hash === "" &&
      value === url.origin;
    return exact ? url : undefined;
  } catch {
    return undefined;
  }
}

const exactHttpsOriginSchema = z.string().refine(
  (value) => parseExactOrigin(value, ["https:"]) !== undefined,
  "Expected an exact HTTPS origin",
);

export const resultOriginsSchema = z.array(exactHttpsOriginSchema).max(8)
  .refine(
    (items) => items.every(
      (item, index) => index === 0 || items[index - 1]! < item,
    ),
    "Result origins must be unique and sorted",
  );

function isExactLoopbackHttpOrigin(value: string): boolean {
  const match = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/u.exec(value);
  if (match === null) return false;
  const port = Number(match[1]);
  return Number.isSafeInteger(port) && port <= 65_535;
}

const exactLocalComfyUiOriginSchema = z.string().refine(
  isExactLoopbackHttpOrigin,
  "Expected an exact local ComfyUI origin",
);
const exactLoopbackHttpOriginSchema = z.string().refine(
  isExactLoopbackHttpOrigin,
  "Expected an exact loopback HTTP origin",
);
const edgeSpeechOrigin = "https://speech.platform.bing.com" as const;
const durationSchema = z.number().int().safe().positive();

export interface ProviderExecutionLimits {
  readonly concurrency: number;
  readonly connect_timeout_ms: number;
  readonly first_byte_timeout_ms: number;
  readonly idle_timeout_ms: number;
  readonly max_attempts: number;
  readonly retry_base_delay_ms: number;
  readonly retry_max_delay_ms: number;
  readonly total_timeout_ms: number;
}

export const providerExecutionLimitsSchema = z.object({
  concurrency: z.number().int().safe().positive(),
  connect_timeout_ms: durationSchema,
  first_byte_timeout_ms: durationSchema,
  idle_timeout_ms: durationSchema,
  max_attempts: z.number().int().safe().positive(),
  retry_base_delay_ms: durationSchema,
  retry_max_delay_ms: durationSchema,
  total_timeout_ms: durationSchema,
}).strict().superRefine((value, context) => {
  if (value.retry_max_delay_ms < value.retry_base_delay_ms) {
    context.addIssue({
      code: "custom",
      message: "Retry maximum delay must not be less than retry base delay",
      path: ["retry_max_delay_ms"],
    });
  }
});

export interface SafeProviderProxy {
  readonly origin: string;
}

export const safeProviderProxySchema = z.object({
  origin: z.string().refine((value) => {
    const url = parseExactOrigin(value, ["http:", "https:"]);
    return url !== undefined && url.port !== "0";
  }, "Expected an exact HTTP or HTTPS proxy origin"),
}).strict();

export type ProviderEndpoint =
  | {
      readonly kind: "https";
      readonly origin: string;
      readonly proxy: SafeProviderProxy | null;
    }
  | {
      readonly kind: "comfyui-local";
      readonly origin: string;
      readonly progress: "http" | "websocket";
      readonly proxy: null;
    }
  | {
      readonly kind: "local-http";
      readonly origin: string;
      readonly proxy: null;
    }
  | {
      readonly kind: "edge-speech";
      readonly origin: typeof edgeSpeechOrigin;
      readonly proxy: null;
    };

export const providerEndpointSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("https"),
    origin: exactHttpsOriginSchema,
    proxy: safeProviderProxySchema.nullable(),
  }).strict(),
  z.object({
    kind: z.literal("comfyui-local"),
    origin: exactLocalComfyUiOriginSchema,
    progress: z.enum(["http", "websocket"]),
    proxy: z.null(),
  }).strict(),
  z.object({
    kind: z.literal("local-http"),
    origin: exactLoopbackHttpOriginSchema,
    proxy: z.null(),
  }).strict(),
  z.object({
    kind: z.literal("edge-speech"),
    origin: z.literal(edgeSpeechOrigin),
    proxy: z.null(),
  }).strict(),
]);
