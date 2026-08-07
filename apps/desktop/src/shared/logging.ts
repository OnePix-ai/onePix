export type LogLevel = "debug" | "error" | "info" | "warn";

export interface LogClock {
  now(): Date;
}

export interface LoggerContext {
  clock: LogClock;
  process: string;
}

export interface LogRecord {
  data: unknown;
  event: string;
  level: LogLevel;
  process: string;
  timestamp: string;
}

export interface Logger {
  debug(event: string, data?: unknown): void;
  error(event: string, data?: unknown): void;
  info(event: string, data?: unknown): void;
  warn(event: string, data?: unknown): void;
}

export type LogSink = (record: string) => void;

const REDACTED = "[REDACTED]";
const ACCESSOR = "[ACCESSOR]";
const BIGINT = "[BIGINT]";
const CIRCULAR = "[CIRCULAR]";
const FUNCTION = "[FUNCTION]";
const INVALID_DATE = "[INVALID_DATE]";
const SYMBOL = "[SYMBOL]";
const UNDEFINED = "[UNDEFINED]";
const UNSERIALIZABLE = "[UNSERIALIZABLE]";
const MAX_ARRAY_LENGTH = 10_000;
const SECRET_QUERY_PARAMETER =
  /([?&](?:x-(?:amz|goog)-(?:credential|security-token|signature)|(?:set-)?cookie|api[_-]key|access[_-]?token|authorization|credential|security[_-]?token|sig|signature|token)=)([^&#\s]*)/giu;
const BEARER_VALUE = /\bBearer\s+[^\s,;]+/giu;
const COOKIE_HEADER_VALUE = /\b((?:set-)?cookie\s*:\s*)[^\r\n]*/giu;

export function createLogger(sink: LogSink, context: LoggerContext): Logger {
  const write = (level: LogLevel, event: string, data: unknown = {}): void => {
    const record: LogRecord = {
      data: sanitize(data, new WeakSet<object>()),
      event,
      level,
      process: context.process,
      timestamp: context.clock.now().toISOString(),
    };
    sink(JSON.stringify(record));
  };

  return {
    debug: (event, data) => write("debug", event, data),
    error: (event, data) => write("error", event, data),
    info: (event, data) => write("info", event, data),
    warn: (event, data) => write("warn", event, data),
  };
}

function sanitize(value: unknown, seen: WeakSet<object>): unknown {
  try {
    return sanitizeInspectable(value, seen);
  } catch {
    return UNSERIALIZABLE;
  }
}

function sanitizeInspectable(value: unknown, seen: WeakSet<object>): unknown {
  switch (typeof value) {
    case "bigint":
      return BIGINT;
    case "function":
      return FUNCTION;
    case "symbol":
      return SYMBOL;
    case "undefined":
      return UNDEFINED;
    case "string":
      return sanitizeString(value);
    case "boolean":
    case "number":
      return value;
    case "object":
      break;
  }

  if (value === null) {
    return null;
  }
  if (value instanceof Date) {
    const time = Date.prototype.getTime.call(value);
    return Number.isFinite(time) ? new Date(time).toISOString() : INVALID_DATE;
  }
  if (value instanceof Error) {
    return sanitizeError(value);
  }
  if (seen.has(value)) {
    return CIRCULAR;
  }

  seen.add(value);
  try {
    const descriptors = Object.getOwnPropertyDescriptors(value);
    if (Array.isArray(value)) {
      return sanitizeArray(descriptors, seen);
    }
    return sanitizeObject(descriptors, seen);
  } finally {
    seen.delete(value);
  }
}

function sanitizeError(error: Error): Readonly<{ message: string; name: string }> {
  const descriptors = Object.getOwnPropertyDescriptors(error);
  const message = descriptors.message;
  let prototype: object | null = Object.getPrototypeOf(error) as object | null;
  let name = "Error";
  for (let depth = 0; prototype !== null && depth < 8; depth += 1) {
    const nameDescriptor = Object.getOwnPropertyDescriptor(prototype, "name");
    if (typeof nameDescriptor?.value === "string") {
      name = nameDescriptor.value;
      break;
    }
    prototype = Object.getPrototypeOf(prototype) as object | null;
  }
  return {
    message: typeof message?.value === "string"
      ? sanitizeString(message.value)
      : "Unknown error",
    name: sanitizeString(name),
  };
}

function sanitizeArray(
  descriptors: Record<string, PropertyDescriptor>,
  seen: WeakSet<object>,
): unknown {
  const length = descriptors.length?.value;
  if (
    typeof length !== "number" ||
    !Number.isSafeInteger(length) ||
    length < 0 ||
    length > MAX_ARRAY_LENGTH
  ) {
    return UNSERIALIZABLE;
  }

  return Array.from({ length }, (_, index) => {
    const descriptor = descriptors[String(index)];
    return descriptor === undefined ? UNDEFINED : sanitizeDescriptor(descriptor, seen);
  });
}

function sanitizeObject(
  descriptors: Record<string, PropertyDescriptor>,
  seen: WeakSet<object>,
): Record<string, unknown> {
  const sanitized: Record<string, unknown> = Object.create(null) as Record<
    string,
    unknown
  >;
  for (const [key, descriptor] of Object.entries(descriptors)) {
    if (descriptor.enumerable !== true) {
      continue;
    }
    sanitized[key] = isSensitiveKey(key)
      ? REDACTED
      : sanitizeDescriptor(descriptor, seen);
  }
  return sanitized;
}

function sanitizeDescriptor(
  descriptor: PropertyDescriptor,
  seen: WeakSet<object>,
): unknown {
  return "value" in descriptor ? sanitize(descriptor.value, seen) : ACCESSOR;
}

function sanitizeString(value: string): string {
  return value
    .replace(SECRET_QUERY_PARAMETER, (_match, prefix: string) => `${prefix}${REDACTED}`)
    .replace(BEARER_VALUE, `Bearer ${REDACTED}`)
    .replace(COOKIE_HEADER_VALUE, (_match, prefix: string) => `${prefix}${REDACTED}`);
}

function isSensitiveKey(key: string): boolean {
  const normalized = key.toLowerCase().replaceAll(/[^a-z0-9]/g, "");
  return (
    normalized === "authorization" ||
    normalized === "bearer" ||
    normalized === "cookie" ||
    normalized === "setcookie" ||
    normalized.endsWith("apikey") ||
    normalized.includes("credential") ||
    normalized.includes("password") ||
    normalized.includes("privatekey") ||
    normalized.includes("secret") ||
    normalized.includes("token")
  );
}
