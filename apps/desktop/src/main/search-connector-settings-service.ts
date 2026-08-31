import {
  searchConnectorIdSchema,
  searchConnectorSettingsViewSchema,
  type SearchConnectorId,
  type SearchConnectorSettingsViewV1,
} from "@onepix/contracts";
import { z } from "zod";

import type { AtomicFileAdapter } from "./credential-service.js";
import { CredentialService } from "./credential-service.js";

const connectorIds = ["exa", "tavily"] as const;
const persistentSettingsSchema = z.object({
  connectors: z.object({
    exa: z.object({ enabled: z.boolean(), primary: z.boolean() }).strict(),
    tavily: z.object({ enabled: z.boolean(), primary: z.boolean() }).strict(),
  }).strict(),
  schema_version: z.literal(1),
}).strict();
const credentialsSchema = z.object({
  exa: z.string().min(1).max(4_096).optional(),
  tavily: z.string().min(1).max(4_096).optional(),
}).strict();

type PersistentSettings = z.infer<typeof persistentSettingsSchema>;
type Credentials = z.infer<typeof credentialsSchema>;

export class SearchConnectorSettingsError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "SearchConnectorSettingsError";
  }
}

export class SearchConnectorSettingsService {
  readonly #credentials: CredentialService;
  readonly #settingsFile: AtomicFileAdapter;
  #writes: Promise<void> = Promise.resolve();

  constructor(options: {
    readonly credentials: CredentialService;
    readonly settingsFile: AtomicFileAdapter;
  }) {
    this.#credentials = options.credentials;
    this.#settingsFile = options.settingsFile;
  }

  async get(): Promise<SearchConnectorSettingsViewV1> {
    await this.#writes;
    const [settings, credentials] = await Promise.all([
      this.#loadSettings(),
      this.#loadCredentials(),
    ]);
    return projectView(settings, credentials);
  }

  setCredential(rawId: SearchConnectorId, rawSecret: string): Promise<SearchConnectorSettingsViewV1> {
    const id = searchConnectorIdSchema.parse(rawId);
    const secret = z.string().trim().min(1).max(4_096).parse(rawSecret);
    return this.#mutate(async (settings, credentials) => {
      credentials[id] = secret;
      await this.#saveCredentials(credentials);
      return settings;
    });
  }

  removeCredential(rawId: SearchConnectorId): Promise<SearchConnectorSettingsViewV1> {
    const id = searchConnectorIdSchema.parse(rawId);
    return this.#mutate(async (settings, credentials) => {
      delete credentials[id];
      settings.connectors[id].enabled = false;
      settings.connectors[id].primary = false;
      selectPrimary(settings);
      await this.#saveCredentials(credentials);
      return settings;
    });
  }

  setEnabled(rawId: SearchConnectorId, enabled: boolean): Promise<SearchConnectorSettingsViewV1> {
    const id = searchConnectorIdSchema.parse(rawId);
    return this.#mutate((settings, credentials) => {
      if (enabled && credentials[id] === undefined) {
        throw new SearchConnectorSettingsError(
          "SEARCH_CONNECTOR_NOT_CONFIGURED",
          "Search connector is not configured",
        );
      }
      settings.connectors[id].enabled = enabled;
      if (!enabled) settings.connectors[id].primary = false;
      selectPrimary(settings);
      return settings;
    });
  }

  setPrimary(rawId: SearchConnectorId): Promise<SearchConnectorSettingsViewV1> {
    const id = searchConnectorIdSchema.parse(rawId);
    return this.#mutate((settings, credentials) => {
      if (!settings.connectors[id].enabled || credentials[id] === undefined) {
        throw new SearchConnectorSettingsError(
          "SEARCH_CONNECTOR_NOT_ENABLED",
          "Search connector is not enabled",
        );
      }
      for (const connectorId of connectorIds) {
        settings.connectors[connectorId].primary = connectorId === id;
      }
      return settings;
    });
  }

  async resolveCredential(rawId: SearchConnectorId): Promise<string> {
    const id = searchConnectorIdSchema.parse(rawId);
    const credentials = await this.#loadCredentials();
    const secret = credentials[id];
    if (secret === undefined) {
      throw new SearchConnectorSettingsError(
        "SEARCH_CONNECTOR_NOT_CONFIGURED",
        "Search connector is not configured",
      );
    }
    return secret;
  }

  #mutate(
    update: (settings: PersistentSettings, credentials: Credentials) =>
      PersistentSettings | Promise<PersistentSettings>,
  ): Promise<SearchConnectorSettingsViewV1> {
    let result!: SearchConnectorSettingsViewV1;
    const operation = this.#writes.then(async () => {
      const [settings, credentials] = await Promise.all([
        this.#loadSettings(),
        this.#loadCredentials(),
      ]);
      const updated = await update(settings, credentials);
      await this.#settingsFile.writeAtomic(new TextEncoder().encode(JSON.stringify(updated)));
      result = projectView(updated, credentials);
    });
    this.#writes = operation.then(() => undefined, () => undefined);
    return operation.then(() => result);
  }

  async #loadSettings(): Promise<PersistentSettings> {
    const bytes = await this.#settingsFile.readAtomic();
    if (bytes === undefined) return defaultSettings();
    try {
      return persistentSettingsSchema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
    } catch {
      throw persistenceFailure();
    }
  }

  async #loadCredentials(): Promise<Credentials> {
    const serialized = await this.#credentials.loadStrict();
    if (serialized === undefined) return {};
    try {
      return credentialsSchema.parse(JSON.parse(serialized));
    } catch {
      throw persistenceFailure();
    }
  }

  async #saveCredentials(credentials: Credentials): Promise<void> {
    await this.#credentials.save(JSON.stringify(credentialsSchema.parse(credentials)));
  }
}

function defaultSettings(): PersistentSettings {
  return {
    connectors: {
      exa: { enabled: false, primary: false },
      tavily: { enabled: false, primary: false },
    },
    schema_version: 1,
  };
}

function selectPrimary(settings: PersistentSettings): void {
  const current = connectorIds.find((id) =>
    settings.connectors[id].enabled && settings.connectors[id].primary
  );
  if (current !== undefined) return;
  const next = connectorIds.find((id) => settings.connectors[id].enabled);
  for (const id of connectorIds) settings.connectors[id].primary = id === next;
}

function projectView(
  settings: PersistentSettings,
  credentials: Credentials,
): SearchConnectorSettingsViewV1 {
  return searchConnectorSettingsViewSchema.parse({
    connectors: connectorIds.map((id) => ({
      configured: credentials[id] !== undefined,
      enabled: settings.connectors[id].enabled,
      id,
      primary: settings.connectors[id].primary,
    })),
    schema_version: 1,
  });
}

function persistenceFailure(): SearchConnectorSettingsError {
  return new SearchConnectorSettingsError(
    "SEARCH_CONNECTOR_PERSISTENCE_FAILED",
    "Search connector persistence failed",
  );
}
