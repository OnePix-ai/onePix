import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type {
  CredentialPurpose,
  CredentialRef,
  ProviderProfileId,
} from "@onepix/model-ports";
import { credentialPurposeSchema } from "@onepix/model-ports";

import { createAtomicFileAdapter } from "../src/main/atomic-file-adapter.js";
import {
  CredentialService,
  type AtomicFileAdapter,
  type SafeStorageAdapter,
} from "../src/main/credential-service.js";
import {
  PersistentProviderCredentialService,
  ProviderCredentialServiceError,
} from "../src/main/provider-credential-service.js";
import { ProviderRemovalReservationBarrier } from
  "../src/utility/provider/profile-references.js";
import { ProviderCredentialBridgeClient } from
  "../src/utility/provider/credential-bridge-client.js";
import {
  createCredentialBridgeCommand,
  type CredentialBridgeMessagePort,
} from "../src/shared/provider-credential-bridge.js";

const PROFILE_ID =
  "provider_profile_01j00000000000000000000000" as ProviderProfileId;
const OTHER_PROFILE_ID =
  "provider_profile_01j00000000000000000000001" as ProviderProfileId;
const PROVIDER_ID = "openai-compatible";
const REMOVAL_RESERVATION_ID =
  "provider_removal_01j00000000000000000000000" as const;
const PURPOSE: CredentialPurpose = {
  authorization: "bearer",
  kind: "provider-http",
  profile_id: PROFILE_ID,
  provider_id: PROVIDER_ID,
};
const OTHER_PURPOSE: CredentialPurpose = {
  ...PURPOSE,
  profile_id: OTHER_PROFILE_ID,
};
const API_KEY_PURPOSE: CredentialPurpose = {
  ...PURPOSE,
  authorization: "api-key",
};
const KLING_PURPOSE: CredentialPurpose = {
  authorization: "bearer",
  kind: "provider-http",
  profile_id: PROFILE_ID,
  provider_id: "kling",
};

class FakeSafeStorage implements SafeStorageAdapter {
  available = true;
  corrupt = false;
  readonly plaintextInputs: string[] = [];
  private readonly plaintextByCiphertext = new Map<string, string>();
  private nextCiphertext = 1;

  decryptString(ciphertext: Uint8Array): string {
    if (this.corrupt) {
      throw new Error("corrupt provider-secret");
    }
    const plaintext = this.plaintextByCiphertext.get(
      new TextDecoder().decode(ciphertext),
    );
    if (plaintext === undefined) {
      throw new Error("missing provider-secret");
    }
    return plaintext;
  }

  encryptString(plaintext: string): Uint8Array {
    this.plaintextInputs.push(plaintext);
    const ciphertext = `opaque-${this.nextCiphertext++}`;
    this.plaintextByCiphertext.set(ciphertext, plaintext);
    return new TextEncoder().encode(ciphertext);
  }

  isEncryptionAvailable(): boolean {
    return this.available;
  }
}

class GateFile implements AtomicFileAdapter {
  readonly writes: Uint8Array[] = [];
  failWriteAt: number | undefined;
  value: Uint8Array | undefined;
  writeGate: Promise<void> | undefined;

  async readAtomic(): Promise<Uint8Array | undefined> {
    return this.value === undefined ? undefined : new Uint8Array(this.value);
  }

  async writeAtomic(value: Uint8Array): Promise<void> {
    const writeNumber = this.writes.length + 1;
    this.writes.push(new Uint8Array(value));
    await this.writeGate;
    if (writeNumber === this.failWriteAt) {
      throw new Error("credential restore persistence failed");
    }
    this.value = new Uint8Array(value);
  }

  async writeNewAtomic(value: Uint8Array): Promise<boolean> {
    if (this.value !== undefined) return false;
    await this.writeAtomic(value);
    return true;
  }
}

type PortListener = (...args: unknown[]) => void;

class PassiveCredentialPort implements CredentialBridgeMessagePort {
  readonly listeners = {
    close: new Set<PortListener>(),
    message: new Set<PortListener>(),
  };
  readonly posted: unknown[] = [];

  close(): void {
    for (const listener of [...this.listeners.close]) listener();
  }

  off(event: "close" | "message", listener: PortListener): void {
    this.listeners[event].delete(listener);
  }

  on(event: "close" | "message", listener: PortListener): void {
    this.listeners[event].add(listener);
  }

  postMessage(value: unknown): void {
    this.posted.push(value);
  }

  start(): void {}
}

class ManualRemovalTimer {
  readonly callbacks = new Map<number, () => void>();
  #next = 0;

  clearTimeout(handle: unknown): void {
    this.callbacks.delete(Number(handle));
  }

  fireNext(): void {
    const entry = this.callbacks.entries().next().value;
    if (entry === undefined) throw new Error("No timer scheduled");
    const [handle, callback] = entry;
    this.callbacks.delete(handle);
    callback();
  }

  setTimeout(callback: () => void): number {
    const handle = ++this.#next;
    this.callbacks.set(handle, callback);
    return handle;
  }
}

describe("PersistentProviderCredentialService", () => {
  let root = "";

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "onepix-provider-credentials-"));
  });

  afterEach(async () => {
    await rm(root, { force: true, recursive: true });
  });

  function createService(
    storage: FakeSafeStorage,
    ids: string[] = [
      "credential_01j00000000000000000000000",
      "credential_01j00000000000000000000001",
      "credential_01j00000000000000000000002",
    ],
    file: AtomicFileAdapter = createAtomicFileAdapter(
      root,
      "provider-credentials.bin",
    ),
    hasCredentialReferences: (reference: CredentialRef) => Promise<boolean> =
      async () => false,
  ): PersistentProviderCredentialService {
    const credentials = new CredentialService(storage, file);
    return new PersistentProviderCredentialService(
      credentials,
      () => ids.shift() ?? "credential_01j00000000000000000000009",
      {
        async protectRemovalReservation() {},
        async releaseRemovalReservation() {},
        async renewRemovalReservation() {},
        async reserveCredentialRemoval(reference) {
          if (await hasCredentialReferences(reference)) {
            throw new Error("credential retained");
          }
          return REMOVAL_RESERVATION_ID;
        },
      },
    );
  }

  it("creates immutable refs, retains old records, and resolves fresh copied bytes", async () => {
    const storage = new FakeSafeStorage();
    const service = createService(storage);

    const first = await service.set(PROFILE_ID, PROVIDER_ID, "first-secret");
    const second = await service.set(PROFILE_ID, PROVIDER_ID, "second-secret");

    expect(first).not.toBe(second);
    const firstBytes = await service.resolve(first, PURPOSE);
    const firstCopy = await service.resolve(first, PURPOSE);
    expect(new TextDecoder().decode(firstBytes)).toBe("first-secret");
    expect(firstCopy).not.toBe(firstBytes);
    firstBytes.fill(0);
    expect(new TextDecoder().decode(firstCopy)).toBe("first-secret");
    expect(await service.configured(second)).toBe(true);
    expect(JSON.stringify(await service.summary())).not.toMatch(
      /first-secret|second-secret/,
    );

    const reconstructed = createService(storage);
    expect(
      new TextDecoder().decode(await reconstructed.resolve(first, PURPOSE)),
    ).toBe("first-secret");
    expect(await readFile(join(root, "provider-credentials.bin"), "utf8"))
      .not.toMatch(/first-secret|second-secret/);
  });

  it("binds API-key records to their exact closed purpose without projecting it", async () => {
    const storage = new FakeSafeStorage();
    const service = createService(storage);
    const reference = await service.set(PROFILE_ID, PROVIDER_ID, {
      kind: "api-key",
      secret: "fixture-api-key",
    });

    await expect(service.resolve(reference, API_KEY_PURPOSE)).resolves.toEqual(
      new TextEncoder().encode("fixture-api-key"),
    );
    await expect(service.resolve(reference, PURPOSE)).rejects.toMatchObject({
      code: "CREDENTIAL_INVALID",
      message: "Provider credential operation failed",
    });
    await expect(service.resolve(reference, {
      ...API_KEY_PURPOSE,
      authorization: "API-key",
    } as never)).rejects.toMatchObject({ code: "CREDENTIAL_INVALID" });

    const reconstructed = createService(storage);
    await expect(reconstructed.resolve(reference, API_KEY_PURPOSE)).resolves
      .toEqual(new TextEncoder().encode("fixture-api-key"));
    const safeSummary = JSON.stringify(await service.summary());
    expect(safeSummary).not.toMatch(
      /fixture-api-key|api-key|header-api-key|query-api-key|authorization/u,
    );

    await expect(service.removeUnreferenced(reference, [])).resolves.toBe(true);
    await expect(service.resolve(reference, API_KEY_PURPOSE)).rejects
      .toMatchObject({ code: "CREDENTIAL_NOT_FOUND" });
  });

  it("stores a strict versioned Kling access/secret envelope only inside encrypted storage", async () => {
    const storage = new FakeSafeStorage();
    const service = createService(storage);
    const reference = await service.set(PROFILE_ID, "kling", {
      access_key: "fixture-access",
      kind: "kling-access-secret",
      secret_key: "fixture-secret",
    });

    const resolved = await service.resolve(reference, KLING_PURPOSE);
    expect(new TextDecoder("utf-8", { fatal: true }).decode(resolved)).toBe(
      '{"access_key":"fixture-access","kind":"kling-access-secret","schema_version":1,"secret_key":"fixture-secret"}',
    );
    expect(JSON.stringify(await service.summary())).not.toMatch(
      /fixture-access|fixture-secret/u,
    );
    expect(await readFile(join(root, "provider-credentials.bin"), "utf8"))
      .not.toMatch(/fixture-access|fixture-secret|kling-access-secret/u);

    const reconstructed = createService(storage);
    const reconstructedBytes = await reconstructed.resolve(reference, KLING_PURPOSE);
    expect(new TextDecoder().decode(reconstructedBytes)).toBe(
      new TextDecoder().decode(resolved),
    );
    resolved.fill(0);
    reconstructedBytes.fill(0);
  });

  it("encrypts separate Ark catalog keys and resolves them only for the exact catalog purpose", async () => {
    const storage = new FakeSafeStorage(), service = createService(storage);
    const purpose = { kind: "provider-model-catalog", authorization: "volcengine-access-secret", provider_id: "volcengine-agent-plan", profile_id: PROFILE_ID } satisfies CredentialPurpose;
    const reference = await service.set(PROFILE_ID, "volcengine-agent-plan", { kind: "volcengine-access-secret", access_key: "fixture-access", secret_key: "fixture-secret" });
    const bytes = await service.resolve(reference, purpose);
    expect(JSON.parse(new TextDecoder().decode(bytes))).toEqual({ schema_version: 1, kind: "volcengine-access-secret", access_key: "fixture-access", secret_key: "fixture-secret" });
    for (const invalid of [{ ...purpose, profile_id: "provider_profile_01j00000000000000000000999" }, { ...PURPOSE, provider_id: "volcengine-agent-plan" }]) {
      await expect(service.resolve(reference, invalid)).rejects.toMatchObject({ code: "CREDENTIAL_INVALID" });
    }
    expect(() => credentialPurposeSchema.parse({ ...purpose, provider_id: "other" })).toThrow();
    expect(new TextDecoder().decode(await createService(storage).resolve(reference, purpose))).toBe(new TextDecoder().decode(bytes));
    expect(JSON.stringify(await service.summary())).not.toMatch(/fixture-access|fixture-secret|volcengine-access-secret/);
    expect(await readFile(join(root, "provider-credentials.bin"), "utf8")).not.toMatch(/fixture-access|fixture-secret|volcengine-access-secret/);
    bytes.fill(0);
  });

  it("permits only Ark's exact retained bearer record to supply its official speech API-key purpose", async () => {
    const service = createService(new FakeSafeStorage());
    const reference = await service.set(PROFILE_ID, "volcengine-agent-plan", "fixture-plan-key");
    const purpose = { ...API_KEY_PURPOSE, provider_id: "volcengine-agent-plan" };
    expect(new TextDecoder().decode(await service.resolve(reference, purpose))).toBe("fixture-plan-key");
    await expect(service.resolve(reference, { ...purpose, profile_id: "provider_profile_01j00000000000000000000999" })).rejects.toMatchObject({ code: "CREDENTIAL_INVALID" });
    const unrelated = await service.set(PROFILE_ID, PROVIDER_ID, "unrelated-bearer");
    await expect(service.resolve(unrelated, API_KEY_PURPOSE)).rejects.toMatchObject({ code: "CREDENTIAL_INVALID" });
  });

  it("rejects malformed Kling envelopes, unknown fields, wrong kinds, and exact key bounds", async () => {
    const service = createService(new FakeSafeStorage(), [
      "credential_01j00000000000000000000000",
      "credential_01j00000000000000000000001",
      "credential_01j00000000000000000000002",
      "credential_01j00000000000000000000003",
    ]);
    const valid = {
      access_key: "a",
      kind: "kling-access-secret" as const,
      secret_key: "s",
    };

    await expect(service.set(PROFILE_ID, "kling", {
      ...valid,
      kind: "bearer",
    } as never)).rejects.toMatchObject({ code: "CREDENTIAL_INVALID" });
    await expect(service.set(PROFILE_ID, "kling", {
      ...valid,
      unknown: true,
    } as never)).rejects.toMatchObject({ code: "CREDENTIAL_INVALID" });
    await expect(service.set(PROFILE_ID, "kling", {
      ...valid,
      access_key: "x".repeat(257),
    })).rejects.toMatchObject({ code: "CREDENTIAL_INVALID" });
    await expect(service.set(PROFILE_ID, "kling", {
      ...valid,
      secret_key: "x".repeat(513),
    })).rejects.toMatchObject({ code: "CREDENTIAL_INVALID" });
    await expect(service.set(PROFILE_ID, "kling", {
      ...valid,
      access_key: "access key",
    })).rejects.toMatchObject({ code: "CREDENTIAL_INVALID" });
    await expect(service.set(PROFILE_ID, "kling", {
      ...valid,
      access_key: "x".repeat(256),
      secret_key: "y".repeat(512),
    })).resolves.toMatch(/^credential_/u);
  });

  it("fails closed when encrypted storage reconstructs a malformed Kling envelope", async () => {
    const storage = new FakeSafeStorage();
    const file = createAtomicFileAdapter(root, "corrupt-kling-credentials.bin");
    const encrypted = new CredentialService(storage, file);
    await encrypted.save(JSON.stringify({
      records: {
        credential_01j00000000000000000000000: {
          credential_kind: "kling-access-secret",
          profile_id: PROFILE_ID,
          provider_id: "kling",
          secret: '{"access_key":"fixture-access","kind":"kling-access-secret","schema_version":1,"secret_key":"fixture-secret","unknown":true}',
        },
      },
      schema_version: 1,
    }));
    const service = new PersistentProviderCredentialService(
      encrypted,
      () => "credential_01j00000000000000000000001",
    );

    await expect(service.summary()).rejects.toMatchObject({
      code: "CREDENTIAL_PERSISTENCE_FAILED",
      message: "Provider credential operation failed",
    });
    await expect(service.summary()).rejects.not.toThrow(
      /fixture-access|fixture-secret|unknown/u,
    );
  });

  it("binds refs to exact profile and provider identity", async () => {
    const service = createService(new FakeSafeStorage());
    const reference = await service.set(
      PROFILE_ID,
      PROVIDER_ID,
      "provider-secret",
    );

    await expect(
      service.resolve(reference, { ...PURPOSE, profile_id: OTHER_PROFILE_ID }),
    ).rejects.toMatchObject({ code: "CREDENTIAL_INVALID" });
    await expect(
      service.resolve(reference, { ...PURPOSE, provider_id: "other" }),
    ).rejects.toMatchObject({ code: "CREDENTIAL_INVALID" });
  });

  it("rejects invalid identities, refs, duplicate generated IDs, and exact secret limits", async () => {
    const service = createService(new FakeSafeStorage(), [
      "credential_01j00000000000000000000000",
      "credential_01j00000000000000000000000",
    ]);
    const first = await service.set(PROFILE_ID, PROVIDER_ID, "a");

    await expect(service.set(PROFILE_ID, PROVIDER_ID, "")).rejects.toMatchObject({
      code: "CREDENTIAL_INVALID",
    });
    await expect(
      service.set(PROFILE_ID, PROVIDER_ID, "x".repeat(65_537)),
    ).rejects.toMatchObject({ code: "CREDENTIAL_INVALID" });
    await expect(
      service.set(PROFILE_ID, "INVALID PROVIDER", "secret"),
    ).rejects.toMatchObject({ code: "CREDENTIAL_INVALID" });
    await expect(
      service.set(
        "bad-profile" as ProviderProfileId,
        PROVIDER_ID,
        "secret",
      ),
    ).rejects.toMatchObject({ code: "CREDENTIAL_INVALID" });
    await expect(
      service.set(PROFILE_ID, PROVIDER_ID, "duplicate"),
    ).rejects.toMatchObject({ code: "CREDENTIAL_INVALID" });
    const maximum = await service.set(
      PROFILE_ID,
      PROVIDER_ID,
      "b".repeat(65_536),
    );
    expect((await service.resolve(maximum, PURPOSE)).byteLength).toBe(65_536);
    expect(await service.configured(first)).toBe(true);
    await expect(
      service.resolve(
        "credential_01j00000000000000000000999" as CredentialRef,
        PURPOSE,
      ),
    ).rejects.toMatchObject({ code: "CREDENTIAL_NOT_FOUND" });
  });

  it("enforces the exact secret limit in UTF-8 bytes for live and reconstructed bundles", async () => {
    const storage = new FakeSafeStorage();
    const service = createService(storage);
    const exactMultibyteSecret = "\u00e9".repeat(32_768);
    const oversizedMultibyteSecret = `${exactMultibyteSecret}a`;

    const reference = await service.set(
      PROFILE_ID,
      PROVIDER_ID,
      exactMultibyteSecret,
    );
    expect((await service.resolve(reference, PURPOSE)).byteLength).toBe(65_536);
    await expect(
      service.set(PROFILE_ID, PROVIDER_ID, oversizedMultibyteSecret),
    ).rejects.toMatchObject({
      code: "CREDENTIAL_INVALID",
      message: "Provider credential operation failed",
    });
    await expect(
      service.set(PROFILE_ID, PROVIDER_ID, oversizedMultibyteSecret),
    ).rejects.not.toThrow(/\u00e9|65537/);

    const reconstructedFile = createAtomicFileAdapter(
      root,
      "reconstructed-provider-credentials.bin",
    );
    const reconstructedStore = new CredentialService(storage, reconstructedFile);
    await reconstructedStore.save(JSON.stringify({
      records: {
        credential_01j00000000000000000000008: {
          profile_id: PROFILE_ID,
          provider_id: PROVIDER_ID,
          secret: oversizedMultibyteSecret,
        },
      },
      schema_version: 1,
    }));
    const reconstructed = new PersistentProviderCredentialService(
      reconstructedStore,
      () => "credential_01j00000000000000000000009",
    );

    await expect(reconstructed.summary()).rejects.toMatchObject({
      code: "CREDENTIAL_PERSISTENCE_FAILED",
      message: "Provider credential operation failed",
    });
    await expect(reconstructed.summary()).rejects.not.toThrow(/\u00e9|65537/);
  });

  it("serializes concurrent bundle writes without losing records", async () => {
    const storage = new FakeSafeStorage();
    const file = new GateFile();
    let releaseFirst: (() => void) | undefined;
    file.writeGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const service = createService(storage, undefined, file);

    const first = service.set(PROFILE_ID, PROVIDER_ID, "first-secret");
    const second = service.set(PROFILE_ID, PROVIDER_ID, "second-secret");
    await expect.poll(() => file.writes.length).toBe(1);

    file.writeGate = undefined;
    releaseFirst?.();
    const [firstRef, secondRef] = await Promise.all([first, second]);
    expect(file.writes).toHaveLength(2);
    expect(
      new TextDecoder().decode(await service.resolve(firstRef, PURPOSE)),
    ).toBe("first-secret");
    expect(
      new TextDecoder().decode(await service.resolve(secondRef, PURPOSE)),
    ).toBe("second-secret");
  });

  it("sanitizes unavailable encryption and corrupt bundle failures", async () => {
    const storage = new FakeSafeStorage();
    storage.available = false;
    const unavailable = createService(storage);

    await expect(
      unavailable.set(PROFILE_ID, PROVIDER_ID, "provider-secret"),
    ).rejects.toEqual(
      new ProviderCredentialServiceError(
        "CREDENTIAL_ENCRYPTION_UNAVAILABLE",
        "Provider credential operation failed",
      ),
    );

    storage.available = true;
    const service = createService(storage);
    const reference = await service.set(
      PROFILE_ID,
      PROVIDER_ID,
      "provider-secret",
    );
    const reconstructed = createService(storage);
    storage.corrupt = true;
    await expect(service.resolve(reference, PURPOSE)).rejects.toMatchObject({
      code: "CREDENTIAL_PERSISTENCE_FAILED",
      message: "Provider credential operation failed",
    });
    await expect(service.summary()).rejects.toMatchObject({
      code: "CREDENTIAL_PERSISTENCE_FAILED",
      message: "Provider credential operation failed",
    });
    await expect(reconstructed.summary()).rejects.toMatchObject({
      code: "CREDENTIAL_PERSISTENCE_FAILED",
      message: "Provider credential operation failed",
    });
    await expect(service.resolve(reference, PURPOSE)).rejects.not.toThrow(
      /provider-secret|onepix-provider-credentials/,
    );
  });

  it("requires strict loading and never overwrites retained records through a permissive fallback", async () => {
    let saves = 0;
    const permissiveOnlyStore = {
      async load(): Promise<undefined> {
        return undefined;
      },
      async save(): Promise<void> {
        saves += 1;
      },
    };
    const service = new PersistentProviderCredentialService(
      permissiveOnlyStore as never,
      () => "credential_01j00000000000000000000000",
    );

    await expect(
      service.set(PROFILE_ID, PROVIDER_ID, "replacement-secret"),
    ).rejects.toMatchObject({
      code: "CREDENTIAL_PERSISTENCE_FAILED",
      message: "Provider credential operation failed",
    });
    expect(saves).toBe(0);

    const corruptStrictStore = {
      async loadStrict(): Promise<never> {
        throw new Error("/private/provider-credentials.bin retained-secret");
      },
      async save(): Promise<void> {
        saves += 1;
      },
    };
    const corrupt = new PersistentProviderCredentialService(
      corruptStrictStore,
      () => "credential_01j00000000000000000000001",
    );
    await expect(
      corrupt.set(PROFILE_ID, PROVIDER_ID, "replacement-secret"),
    ).rejects.toMatchObject({
      code: "CREDENTIAL_PERSISTENCE_FAILED",
      message: "Provider credential operation failed",
    });
    await expect(
      corrupt.set(PROFILE_ID, PROVIDER_ID, "replacement-secret"),
    ).rejects.not.toThrow(/private|retained-secret|replacement-secret/);
    expect(saves).toBe(0);
  });

  it("garbage-collects only credentials absent from live and retained references", async () => {
    const storage = new FakeSafeStorage();
    let retained = true;
    const service = createService(
      storage,
      undefined,
      undefined,
      async () => retained,
    );
    const first = await service.set(PROFILE_ID, PROVIDER_ID, "first-secret");
    const second = await service.set(PROFILE_ID, PROVIDER_ID, "second-secret");

    await expect(service.removeUnreferenced(first, [first])).resolves.toBe(false);
    await expect(service.removeUnreferenced(first, [])).resolves.toBe(false);
    expect(await service.configured(first)).toBe(true);

    retained = false;
    await expect(service.removeUnreferenced(first, [])).resolves.toBe(true);
    expect(await service.configured(first)).toBe(false);
    expect(await service.configured(second)).toBe(true);
  });

  it("holds a Utility credential-removal reservation through atomic deletion", async () => {
    const storage = new FakeSafeStorage();
    const file = new GateFile();
    const events: string[] = [];
    const credentials = new CredentialService(storage, file);
    const service = new PersistentProviderCredentialService(
      credentials,
      () => "credential_01j00000000000000000000000",
      {
        async protectRemovalReservation(value) {
          events.push(`protect:${value}`);
        },
        async releaseRemovalReservation(value) {
          events.push(`release:${value}`);
        },
        async renewRemovalReservation(value) {
          events.push(`renew:${value}`);
        },
        async reserveCredentialRemoval(reference) {
          events.push(`reserve:${reference}`);
          return REMOVAL_RESERVATION_ID;
        },
      },
    );
    const reference = await service.set(
      PROFILE_ID,
      PROVIDER_ID,
      "provider-secret",
    );
    events.length = 0;
    const originalWrite = file.writeAtomic.bind(file);
    file.writeAtomic = async (value) => {
      events.push("credential.persist");
      await originalWrite(value);
    };

    await expect(service.removeUnreferenced(reference, []))
      .resolves.toBe(true);
    expect(events).toEqual([
      `reserve:${reference}`,
      `renew:${REMOVAL_RESERVATION_ID}`,
      `protect:${REMOVAL_RESERVATION_ID}`,
      `renew:${REMOVAL_RESERVATION_ID}`,
      "credential.persist",
      `release:${REMOVAL_RESERVATION_ID}`,
    ]);
  });

  it("restores an exact credential before releasing a lease lost during save", async () => {
    const storage = new FakeSafeStorage();
    const file = new GateFile();
    const utilityTimer = new ManualRemovalTimer();
    const mainTimer = new ManualRemovalTimer();
    const barrier = new ProviderRemovalReservationBarrier({
      nextReservationId: () => REMOVAL_RESERVATION_ID,
      references: {
        hasCredentialReferences: async () => false,
        hasProfileReferences: async () => false,
      },
      reservationTimeoutMs: 3,
      timer: utilityTimer,
    });
    const service = new PersistentProviderCredentialService(
      new CredentialService(storage, file),
      (() => {
        const references = [
          "credential_01j00000000000000000000000",
          "credential_01j00000000000000000000001",
        ];
        return () => references.shift()!;
      })(),
      {
        async protectRemovalReservation(value) {
          barrier.protect(value);
        },
        async releaseRemovalReservation(value) {
          barrier.release(value);
        },
        async renewRemovalReservation(value) {
          barrier.renew(value);
        },
        async reserveCredentialRemoval(reference) {
          const result = await barrier.reserveCredential(reference, []);
          if (result.reservation_id === undefined) throw new Error("retained");
          return result.reservation_id as typeof REMOVAL_RESERVATION_ID;
        },
      },
      { renewalIntervalMs: 1, timer: mainTimer },
    );
    const reference = await service.set(
      PROFILE_ID,
      PROVIDER_ID,
      "provider-secret",
    );
    const unrelatedReference = await service.set(
      OTHER_PROFILE_ID,
      PROVIDER_ID,
      "unrelated-secret",
    );
    const saveGate = Promise.withResolvers<void>();
    file.writeGate = saveGate.promise;

    const removing = service.removeUnreferenced(reference, []);
    while (file.writes.length < 3) await Promise.resolve();
    utilityTimer.fireNext();
    mainTimer.fireNext();
    await Promise.resolve();
    expect(() => barrier.trackCredential(reference)).toThrowError(
      expect.objectContaining({ code: "PROVIDER_REMOVAL_RESERVED" }),
    );
    const resolving = service.resolve(reference, PURPOSE);
    let resolved = false;
    void resolving.then(() => {
      resolved = true;
    });
    await Promise.resolve();
    expect(resolved).toBe(false);

    saveGate.resolve();
    await expect(removing).resolves.toBe(false);
    await expect(resolving).resolves.toEqual(
      new TextEncoder().encode("provider-secret"),
    );
    await expect(service.resolve(unrelatedReference, OTHER_PURPOSE)).resolves
      .toEqual(new TextEncoder().encode("unrelated-secret"));
    await expect(service.summary()).resolves.toEqual({
      records: [
        {
          credential_ref: reference,
          profile_id: PROFILE_ID,
          provider_id: PROVIDER_ID,
        },
        {
          credential_ref: unrelatedReference,
          profile_id: OTHER_PROFILE_ID,
          provider_id: PROVIDER_ID,
        },
      ],
      schema_version: 1,
    });
    const release = barrier.trackCredential(reference);
    release();
    expect(file.writes).toHaveLength(4);
  });

  it("keeps credential bridge resolution unregistered when exact-bundle restoration save fails", async () => {
    const storage = new FakeSafeStorage();
    const file = new GateFile();
    const utilityTimer = new ManualRemovalTimer();
    const mainTimer = new ManualRemovalTimer();
    const barrier = new ProviderRemovalReservationBarrier({
      nextReservationId: () => REMOVAL_RESERVATION_ID,
      references: {
        hasCredentialReferences: async () => false,
        hasProfileReferences: async () => false,
      },
      reservationTimeoutMs: 3,
      timer: utilityTimer,
    });
    const references = [
      "credential_01j00000000000000000000000",
      "credential_01j00000000000000000000001",
    ];
    const service = new PersistentProviderCredentialService(
      new CredentialService(storage, file),
      () => references.shift()!,
      {
        async protectRemovalReservation(value) {
          barrier.protect(value);
        },
        async releaseRemovalReservation(value) {
          barrier.release(value);
        },
        async renewRemovalReservation(value) {
          barrier.renew(value);
        },
        async reserveCredentialRemoval(reference) {
          const result = await barrier.reserveCredential(reference, []);
          if (result.reservation_id === undefined) throw new Error("retained");
          return result.reservation_id as typeof REMOVAL_RESERVATION_ID;
        },
      },
      { renewalIntervalMs: 1, timer: mainTimer },
    );
    const reference = await service.set(
      PROFILE_ID,
      PROVIDER_ID,
      "provider-secret",
    );
    const unrelatedReference = await service.set(
      OTHER_PROFILE_ID,
      PROVIDER_ID,
      "unrelated-secret",
    );
    const saveGate = Promise.withResolvers<void>();
    file.writeGate = saveGate.promise;
    file.failWriteAt = 4;

    const removing = service.removeUnreferenced(reference, []);
    while (file.writes.length < 3) await Promise.resolve();
    utilityTimer.fireNext();
    mainTimer.fireNext();
    await Promise.resolve();
    saveGate.resolve();

    await expect(removing).resolves.toBe(false);
    expect(file.writes).toHaveLength(4);
    await expect(service.resolve(unrelatedReference, OTHER_PURPOSE)).resolves
      .toEqual(new TextEncoder().encode("unrelated-secret"));
    expect(() => barrier.trackCredential(reference)).toThrowError(
      expect.objectContaining({ code: "PROVIDER_REMOVAL_RESERVED" }),
    );

    const port = new PassiveCredentialPort();
    const client = new ProviderCredentialBridgeClient({
      nextRequestId: () =>
        "credential_request_01j00000000000000000000000",
      removalReservations: barrier,
      requestTimeoutMs: 5_000,
      timer: mainTimer,
    });
    client.attach(createCredentialBridgeCommand(
      "credential_bridge_01j00000000000000000000000",
      { now: () => new Date("2026-08-15T00:00:00.000Z") },
    ), port);
    await expect(client.resolve(
      reference,
      PURPOSE,
      new AbortController().signal,
    )).rejects.toMatchObject({ code: "CREDENTIAL_REMOVAL_RESERVED" });
    expect(port.posted).toEqual([]);

    client.dispose();
    barrier.dispose();
  });

  it("fails closed when the retained-reference query or credential bundle is corrupt", async () => {
    const storage = new FakeSafeStorage();
    let queryFails = true;
    const service = createService(
      storage,
      undefined,
      undefined,
      async () => {
        if (queryFails) throw new Error("/private/task retained-secret");
        return false;
      },
    );
    const reference = await service.set(PROFILE_ID, PROVIDER_ID, "provider-secret");

    await expect(service.removeUnreferenced(reference, [])).resolves.toBe(false);
    expect(await service.configured(reference)).toBe(true);

    queryFails = false;
    storage.corrupt = true;
    await expect(service.removeUnreferenced(reference, []))
      .resolves.toBe(false);
    storage.corrupt = false;
    expect(await service.configured(reference)).toBe(true);
  });
});
