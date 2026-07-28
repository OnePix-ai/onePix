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

  constructor(settingsFile: AtomicFileAdapter) {
    this.#settingsFile = settingsFile;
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

  async readLegacyProviderSettings(): Promise<Record<string, unknown>> {
    await this.#writes;
    try {
      const ordinary = await this.#loadOrdinarySettings();
      const providerUrl = ordinary[PROVIDER_URL];
      return typeof providerUrl === "string"
        ? { [PROVIDER_URL]: providerUrl }
        : {};
    } catch (error) {
      if (error instanceof SettingsServiceError) {
        throw error;
      }
      throw persistenceFailure();
    }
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
