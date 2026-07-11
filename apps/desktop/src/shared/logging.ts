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
const CIRCULAR = "[Circular]";
const SENSITIVE_SUFFIXES = [
  "apikey",
  "authorization",
  "credential",
  "credentials",
  "password",
  "secret",
  "token",
] as const;

export function createLogger(sink: LogSink, context: LoggerContext): Logger {
  const write = (level: LogLevel, event: string, data: unknown = {}): void => {
    const record: LogRecord = {
      data: redact(data, new WeakSet<object>()),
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

function redact(value: unknown, seen: WeakSet<object>): unknown {
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (seen.has(value)) {
    return CIRCULAR;
  }

  seen.add(value);
  if (Array.isArray(value)) {
    const redacted = value.map((item) => redact(item, seen));
    seen.delete(value);
    return redacted;
  }

  const redacted: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    redacted[key] = isSensitiveKey(key) ? REDACTED : redact(item, seen);
  }
  seen.delete(value);
  return redacted;
}

function isSensitiveKey(key: string): boolean {
  const normalized = key.toLowerCase().replaceAll(/[^a-z0-9]/g, "");
  return SENSITIVE_SUFFIXES.some((suffix) => normalized.endsWith(suffix));
}
