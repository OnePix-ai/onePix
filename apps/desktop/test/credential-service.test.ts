import { describe, expect, it } from "vitest";

import {
  CredentialService,
  type AtomicFileAdapter,
  type SafeStorageAdapter,
} from "../src/main/credential-service.js";

class FakeSafeStorage implements SafeStorageAdapter {
  available = true;
  availabilityError: Error | undefined;
  private readonly plaintextByCiphertext = new Map<string, string>();
  private nextCiphertext = 1;

  decryptString(ciphertext: Uint8Array): string {
    const value = new TextDecoder().decode(ciphertext);
    const plaintext = this.plaintextByCiphertext.get(value);
    if (plaintext === undefined) {
      throw new Error("corrupt ciphertext");
    }
    return plaintext;
  }

  encryptString(plaintext: string): Uint8Array {
    const ciphertext = `opaque-ciphertext-${this.nextCiphertext++}`;
    this.plaintextByCiphertext.set(ciphertext, plaintext);
    return new TextEncoder().encode(ciphertext);
  }

  isEncryptionAvailable(): boolean {
    if (this.availabilityError !== undefined) {
      throw this.availabilityError;
    }
    return this.available;
  }
}

class FakeAtomicFile implements AtomicFileAdapter {
  readonly writes: Uint8Array[] = [];
  readError: Error | undefined;
  value: Uint8Array | undefined;
  writeGate: Promise<void> | undefined;

  async readAtomic(): Promise<Uint8Array | undefined> {
    if (this.readError !== undefined) {
      throw this.readError;
    }
    return this.value;
  }

  async writeAtomic(value: Uint8Array): Promise<void> {
    this.writes.push(value);
    await this.writeGate;
    this.value = value;
  }

  async writeNewAtomic(value: Uint8Array): Promise<boolean> {
    if (this.value !== undefined) return false;
    await this.writeAtomic(value);
    return true;
  }
}

describe("CredentialService", () => {
  it("rejects persistence when platform encryption is unavailable", async () => {
    const storage = new FakeSafeStorage();
    storage.available = false;
    const file = new FakeAtomicFile();
    const service = new CredentialService(storage, file);

    await expect(service.save("provider-secret")).rejects.toMatchObject({
      code: "CREDENTIAL_ENCRYPTION_UNAVAILABLE",
      message: "Credential encryption is unavailable",
    });
    expect(file.writes).toEqual([]);
  });

  it("sanitizes encryption availability adapter failures", async () => {
    const storage = new FakeSafeStorage();
    storage.availabilityError = new Error("/private/keychain provider-secret");
    const service = new CredentialService(storage, new FakeAtomicFile());

    await expect(service.load()).rejects.toMatchObject({
      code: "CREDENTIAL_ENCRYPTION_UNAVAILABLE",
      message: "Credential encryption is unavailable",
    });
    await expect(service.save("provider-secret")).rejects.toMatchObject({
      code: "CREDENTIAL_ENCRYPTION_UNAVAILABLE",
      message: "Credential encryption is unavailable",
    });
  });

  it("persists only ciphertext and reads it through injected adapters", async () => {
    const file = new FakeAtomicFile();
    const service = new CredentialService(new FakeSafeStorage(), file);

    await service.save("provider-secret");

    expect(new TextDecoder().decode(file.writes[0])).not.toContain("provider-secret");
    expect(await service.load()).toBe("provider-secret");
  });

  it("treats malformed or corrupt persisted values as absent without leaking their contents", async () => {
    const file = new FakeAtomicFile();
    file.value = new TextEncoder().encode("malformed-secret-bearing-bytes");
    const service = new CredentialService(new FakeSafeStorage(), file);

    await expect(service.load()).resolves.toBeUndefined();
  });

  it("distinguishes atomic read failures from corrupt ciphertext", async () => {
    const file = new FakeAtomicFile();
    file.readError = new Error("/private/credentials.bin provider-secret");
    const service = new CredentialService(new FakeSafeStorage(), file);

    await expect(service.load()).rejects.toMatchObject({
      code: "CREDENTIAL_PERSISTENCE_FAILED",
      message: "Credential persistence failed",
    });
    await expect(service.load()).rejects.not.toThrow(/private|provider-secret/);
  });

  it("serializes concurrent atomic writes", async () => {
    const file = new FakeAtomicFile();
    let releaseFirst: (() => void) | undefined;
    file.writeGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const service = new CredentialService(new FakeSafeStorage(), file);

    const first = service.save("first-secret");
    const second = service.save("second-secret");
    await Promise.resolve();
    expect(file.writes).toHaveLength(1);

    releaseFirst?.();
    await first;
    await second;
    expect(file.writes).toHaveLength(2);
    expect(await service.load()).toBe("second-secret");
  });
});
