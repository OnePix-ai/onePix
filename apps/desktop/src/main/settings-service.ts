import type { AtomicFileAdapter } from "./credential-service.js";
import { sanitizeSettingsForRenderer } from "../shared/settings-sanitizer.js";

const API_KEY = "api_key";
const API_KEY_CONFIGURED = "api_key_configured";
const MAX_API_KEY_LENGTH = 65_536;

interface CredentialStore {
  load(): Promise<string | undefined>;
  save(plaintext: string): Promise<void>;
}

export class SettingsServiceError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "SettingsServiceError";
  }
}

export class PersistentSettingsService {
  readonly #credentialStore: CredentialStore;
  readonly #settingsFile: AtomicFileAdapter;
  #writes: Promise<void> = Promise.resolve();

  constructor(settingsFile: AtomicFileAdapter, credentialStore: CredentialStore) {
    this.#settingsFile = settingsFile;
    this.#credentialStore = credentialStore;
  }

  async get(): Promise<Record<string, unknown>> {
    await this.#writes;
    try {
      const ordinary = await this.#loadOrdinarySettings();
      return {
        ...ordinary,
        [API_KEY_CONFIGURED]: await this.#hasApiKey(),
      };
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

    let apiKey: string | undefined;
    if (Object.prototype.hasOwnProperty.call(value, API_KEY)) {
      const candidate = value[API_KEY];
      if (
        typeof candidate !== "string" ||
        candidate.length === 0 ||
        candidate.length > MAX_API_KEY_LENGTH
      ) {
        throw invalidSettings();
      }
      apiKey = candidate;
    }

    const candidateOrdinary = { ...value };
    delete candidateOrdinary[API_KEY];
    delete candidateOrdinary[API_KEY_CONFIGURED];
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
      if (apiKey !== undefined) {
        await this.#credentialStore.save(JSON.stringify({ [API_KEY]: apiKey }));
      }
      await this.#settingsFile.writeAtomic(encoded);
      return {
        ...sanitized,
        [API_KEY_CONFIGURED]: apiKey !== undefined || (await this.#hasApiKey()),
      };
    } catch (error) {
      if (error instanceof SettingsServiceError) {
        throw error;
      }
      throw persistenceFailure();
    }
  }

  async #hasApiKey(): Promise<boolean> {
    const serialized = await this.#credentialStore.load();
    if (serialized === undefined) {
      return false;
    }
    try {
      const parsed: unknown = JSON.parse(serialized);
      return (
        isPlainRecord(parsed) &&
        typeof parsed[API_KEY] === "string" &&
        parsed[API_KEY].length > 0
      );
    } catch {
      return false;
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
