import type { AtomicFileAdapter } from "./credential-service.js";
import { sanitizeSettingsForRenderer } from "../shared/settings-sanitizer.js";
import { MAX_UPDATE_REMINDERS_PER_VERSION } from "./update-reminders.js";

const API_KEY = "api_key";
const API_KEY_CONFIGURED = "api_key_configured";
const PROVIDER_URL = "provider_url";
const UPDATE_REMINDER_COUNTS = "update_reminder_counts";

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
    const ordinary = await this.#loadOrdinarySettings();
    delete ordinary[PROVIDER_URL];
    delete ordinary[UPDATE_REMINDER_COUNTS];
    return ordinary;
  }

  update(value: unknown): Promise<Record<string, unknown>> {
    return this.#queueWrite(() => this.#performUpdate(value));
  }

  async getUpdateReminderCount(version: string): Promise<number> {
    await this.#writes;
    const settings = await this.#loadOrdinarySettings();
    return reminderCount(settings[UPDATE_REMINDER_COUNTS], version);
  }

  incrementUpdateReminderCount(version: string): Promise<boolean> {
    return this.#changeUpdateReminderCount(version, 1);
  }

  async decrementUpdateReminderCount(version: string): Promise<void> {
    await this.#changeUpdateReminderCount(version, -1);
  }

  #queueWrite<T>(write: () => Promise<T>): Promise<T> {
    const operation = this.#writes.then(write);
    this.#writes = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  #changeUpdateReminderCount(version: string, change: 1 | -1): Promise<boolean> {
    return this.#queueWrite(async () => {
      const settings = await this.#loadOrdinarySettings();
      const stored = settings[UPDATE_REMINDER_COUNTS];
      const count = reminderCount(stored, version) + change;
      if (count < 0 || count > MAX_UPDATE_REMINDERS_PER_VERSION) return false;
      const counts = { ...(isPlainRecord(stored) ? stored : {}), [version]: count };
      if (count === 0) delete counts[version];
      await this.#settingsFile.writeAtomic(new TextEncoder().encode(JSON.stringify({
        ...settings,
        [UPDATE_REMINDER_COUNTS]: counts,
      })));
      return true;
    });
  }

  async #performUpdate(value: unknown): Promise<Record<string, unknown>> {
    if (!isPlainRecord(value) || (Object.hasOwn(value, "beacon_enabled") && typeof value.beacon_enabled !== "boolean")) {
      throw invalidSettings();
    }

    const candidateOrdinary = { ...value };
    delete candidateOrdinary[API_KEY];
    delete candidateOrdinary[API_KEY_CONFIGURED];
    delete candidateOrdinary[PROVIDER_URL];
    delete candidateOrdinary[UPDATE_REMINDER_COUNTS];
    const sanitized = sanitizeSettingsForRenderer(candidateOrdinary);
    if (!isPlainRecord(sanitized)) {
      throw invalidSettings();
    }
    removeLegacyTaskCost(sanitized);

    let encoded: Uint8Array;
    const reminderCounts = (await this.#loadOrdinarySettings())[UPDATE_REMINDER_COUNTS];
    try {
      encoded = new TextEncoder().encode(JSON.stringify({
        ...sanitized,
        ...(reminderCounts === undefined ? {} : { [UPDATE_REMINDER_COUNTS]: reminderCounts }),
      }));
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
    let parsed: unknown;
    try {
      const bytes = await this.#settingsFile.readAtomic();
      if (bytes === undefined) return {};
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
    if (typeof sanitized.beacon_enabled !== "boolean") delete sanitized.beacon_enabled;
    removeLegacyTaskCost(sanitized);
    return sanitized;
  }
}

function removeLegacyTaskCost(settings: Record<string, unknown>): void {
  const configuration = settings.task_configuration;
  if (isPlainRecord(configuration)) delete configuration.cost_policy;
}

function reminderCount(counts: unknown, version: string): number {
  if (!isPlainRecord(counts)) return 0;
  const count = counts[version];
  return typeof count === "number" && Number.isInteger(count) &&
    count > 0 && count <= MAX_UPDATE_REMINDERS_PER_VERSION ? count : 0;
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
