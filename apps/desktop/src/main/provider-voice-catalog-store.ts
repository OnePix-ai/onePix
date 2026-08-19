import { z } from "zod";

import {
  voiceCatalogSchema,
  type ProviderProfileId,
  type VoiceCatalog,
} from "@onepix/model-ports";
import { parseBoundedProviderJson } from "@onepix/provider-adapters";

import type { AtomicFileAdapter } from "./credential-service.js";

const textEncoder = new TextEncoder();

const providerVoiceCatalogRecordSchema = z.object({
  catalog: voiceCatalogSchema,
  custom_voice_id_allowed: z.boolean(),
}).strict().transform((value) => Object.freeze({
  catalog: value.catalog,
  custom_voice_id_allowed: value.custom_voice_id_allowed,
}));

const persistedVoiceCatalogsSchema = z.object({
  catalogs: z.array(providerVoiceCatalogRecordSchema).max(2_048),
  schema_version: z.literal(1),
}).strict().superRefine((value, context) => {
  const keys = new Set<string>();
  for (const [index, record] of value.catalogs.entries()) {
    const key = voiceCatalogKey(
      record.catalog.profile_id,
      record.catalog.model_id,
    );
    if (keys.has(key)) {
      context.addIssue({
        code: "custom",
        message: "Voice catalog identities must be unique",
        path: ["catalogs", index],
      });
    }
    keys.add(key);
  }
}).transform((value) => Object.freeze({
  catalogs: Object.freeze([...value.catalogs].sort((left, right) =>
    voiceCatalogKey(left.catalog.profile_id, left.catalog.model_id).localeCompare(
      voiceCatalogKey(right.catalog.profile_id, right.catalog.model_id),
      "en",
    )
  )),
  schema_version: 1 as const,
}));

export type ProviderVoiceCatalogRecord = z.output<
  typeof providerVoiceCatalogRecordSchema
>;

export class ProviderVoiceCatalogStoreError extends Error {
  constructor() {
    super("Voice catalog persistence failed");
    this.name = "ProviderVoiceCatalogStoreError";
  }
}

export class ProviderVoiceCatalogStore {
  readonly #file: AtomicFileAdapter;
  #writes: Promise<void> = Promise.resolve();

  constructor(file: AtomicFileAdapter) {
    this.#file = file;
  }

  async load(
    profileId: ProviderProfileId | string,
    modelId: string,
  ): Promise<ProviderVoiceCatalogRecord | undefined> {
    const state = await this.#read();
    return state.catalogs.find((record) =>
      record.catalog.profile_id === profileId && record.catalog.model_id === modelId
    );
  }

  save(value: unknown): Promise<ProviderVoiceCatalogRecord> {
    return this.#enqueue(async () => {
      const record = providerVoiceCatalogRecordSchema.parse(value);
      const state = await this.#read();
      const key = voiceCatalogKey(record.catalog.profile_id, record.catalog.model_id);
      const catalogs = state.catalogs.filter((candidate) =>
        voiceCatalogKey(candidate.catalog.profile_id, candidate.catalog.model_id) !== key
      );
      const next = persistedVoiceCatalogsSchema.parse({
        catalogs: [...catalogs, record],
        schema_version: 1,
      });
      await this.#write(next);
      return next.catalogs.find((candidate) =>
        voiceCatalogKey(candidate.catalog.profile_id, candidate.catalog.model_id) === key
      )!;
    });
  }

  markStale(
    profileId: ProviderProfileId | string,
    modelId: string,
  ): Promise<ProviderVoiceCatalogRecord | undefined> {
    return this.#enqueue(async () => {
      const state = await this.#read();
      const current = state.catalogs.find((record) =>
        record.catalog.profile_id === profileId && record.catalog.model_id === modelId
      );
      if (current === undefined || current.catalog.stale) return current;
      const staleCatalog: VoiceCatalog = voiceCatalogSchema.parse({
        ...current.catalog,
        stale: true,
      });
      const stale = providerVoiceCatalogRecordSchema.parse({
        catalog: staleCatalog,
        custom_voice_id_allowed: current.custom_voice_id_allowed,
      });
      const next = persistedVoiceCatalogsSchema.parse({
        catalogs: state.catalogs.map((record) =>
          record === current ? stale : record
        ),
        schema_version: 1,
      });
      await this.#write(next);
      return stale;
    });
  }

  #enqueue<Value>(operation: () => Promise<Value>): Promise<Value> {
    const result = this.#writes.then(operation);
    this.#writes = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async #read(): Promise<z.output<typeof persistedVoiceCatalogsSchema>> {
    try {
      const bytes = await this.#file.readAtomic();
      if (bytes === undefined) {
        return persistedVoiceCatalogsSchema.parse({ catalogs: [], schema_version: 1 });
      }
      return persistedVoiceCatalogsSchema.parse(parseBoundedProviderJson(bytes));
    } catch {
      throw new ProviderVoiceCatalogStoreError();
    }
  }

  async #write(value: z.output<typeof persistedVoiceCatalogsSchema>): Promise<void> {
    try {
      await this.#file.writeAtomic(textEncoder.encode(JSON.stringify(value)));
    } catch {
      throw new ProviderVoiceCatalogStoreError();
    }
  }
}

function voiceCatalogKey(profileId: string, modelId: string): string {
  return JSON.stringify([profileId, modelId]);
}
