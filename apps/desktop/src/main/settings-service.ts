import type { AtomicFileAdapter } from "./credential-service.js";
import { sanitizeSettingsForRenderer } from "../shared/settings-sanitizer.js";

const API_KEY = "api_key";
const API_KEY_CONFIGURED = "api_key_configured";
const PROVIDER_URL = "provider_url";

export class SettingsServiceError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "SettingsServiceError";
  }
}

export class PersistentSettingsService {
  readonly #settingsFile: AtomicFileAdapter;
  #writes: Promise<void> = Promise.resolve();
  readonly #listeners = new Set<(settings: Readonly<Record<string, unknown>>) => void>();

  constructor(settingsFile: AtomicFileAdapter) {
    this.#settingsFile = settingsFile;
  }

  subscribe(listener: (settings: Readonly<Record<string, unknown>>) => void): () => void {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }

  async get(): Promise<Record<string, unknown>> {
    await this.#writes;
    try {
      const ordinary = await this.#loadOrdinarySettings();
      delete ordinary[PROVIDER_URL];
      return ordinary;
    } catch (error) {
      if (error instanceof SettingsServiceError) {
        throw error;
      }
      throw persistenceFailure();
    }
  }

  update(value: unknown): Promise<Record<string, unknown>> {
    const operation = this.#writes.then(() => this.#performUpdate(value));
    this.#writes = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  async #performUpdate(value: unknown): Promise<Record<string, unknown>> {
    if (!isPlainRecord(value)) {
      throw invalidSettings();
    }

    const candidateOrdinary = { ...value };
    delete candidateOrdinary[API_KEY];
    delete candidateOrdinary[API_KEY_CONFIGURED];
    delete candidateOrdinary[PROVIDER_URL];
    const sanitized = sanitizeSettingsForRenderer(candidateOrdinary);
    if (!isPlainRecord(sanitized)) {
      throw invalidSettings();
    }

    let encoded: Uint8Array;
    try {
      encoded = new TextEncoder().encode(JSON.stringify(sanitized));
    } catch {
      throw invalidSettings();
    }

    try {
      await this.#settingsFile.writeAtomic(encoded);
      for (const listener of [...this.#listeners]) {
        try { listener(structuredClone(sanitized)); }
        catch { /* A UI observer cannot invalidate persisted settings. */ }
      }
      return sanitized;
    } catch (error) {
      if (error instanceof SettingsServiceError) {
        throw error;
      }
      throw persistenceFailure();
    }
  }

  async #loadOrdinarySettings(): Promise<Record<string, unknown>> {
    const bytes = await this.#settingsFile.readAtomic();
    if (bytes === undefined) {
      return {};
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      throw persistenceFailure();
    }
    const sanitized = sanitizeSettingsForRenderer(parsed);
    if (!isPlainRecord(sanitized)) {
      throw persistenceFailure();
    }
    delete sanitized[API_KEY_CONFIGURED];
    delete sanitized[API_KEY];
    return sanitized;
  }
}

function invalidSettings(): SettingsServiceError {
  return new SettingsServiceError("SETTINGS_INVALID", "Settings are invalid");
}

function persistenceFailure(): SettingsServiceError {
  return new SettingsServiceError(
    "SETTINGS_PERSISTENCE_FAILED",
    "Settings persistence failed",
  );
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
