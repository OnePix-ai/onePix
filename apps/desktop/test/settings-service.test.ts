import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createAtomicFileAdapter } from "../src/main/atomic-file-adapter.js";
import {
  CredentialService,
  type SafeStorageAdapter,
} from "../src/main/credential-service.js";
import { PersistentSettingsService } from "../src/main/settings-service.js";

class FakeSafeStorage implements SafeStorageAdapter {
  readonly plaintextByCiphertext = new Map<string, string>();
  readonly plaintextInputs: string[] = [];
  private nextCiphertext = 1;

  decryptString(ciphertext: Uint8Array): string {
    const plaintext = this.plaintextByCiphertext.get(new TextDecoder().decode(ciphertext));
    if (plaintext === undefined) {
      throw new Error("corrupt ciphertext");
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
    return true;
  }
}

describe("PersistentSettingsService", () => {
  let root = "";

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "onepix-settings-service-"));
  });

  afterEach(async () => {
    await rm(root, { force: true, recursive: true });
  });

  function createService(storage: FakeSafeStorage): PersistentSettingsService {
    return new PersistentSettingsService(
      createAtomicFileAdapter(root, "settings.json"),
      new CredentialService(
        storage,
        createAtomicFileAdapter(root, "credentials.bin"),
      ),
    );
  }

  it("persists ordinary settings and an encrypted fixed api_key across reconstruction", async () => {
    const storage = new FakeSafeStorage();
    const service = createService(storage);

    const updated = await service.update({
      api_key: "provider-secret",
      provider_url: "https://api.onepix.invalid",
      theme: "dark",
    });

    expect(updated).toEqual({
      api_key_configured: true,
      provider_url: "https://api.onepix.invalid",
      theme: "dark",
    });
    expect(await createService(storage).get()).toEqual(updated);
    expect(storage.plaintextInputs).toEqual(['{"api_key":"provider-secret"}']);
    expect(await readFile(join(root, "settings.json"), "utf8")).not.toContain(
      "provider-secret",
    );
    expect(await readFile(join(root, "credentials.bin"), "utf8")).not.toContain(
      "provider-secret",
    );
  });

  it("drops unknown and nested secret-like fields instead of persisting or encrypting them", async () => {
    const storage = new FakeSafeStorage();
    const service = createService(storage);

    const result = await service.update({
      access_token: "access-secret",
      api_key: "accepted-secret",
      api_key_configured: false,
      nested: {
        label: "ordinary",
        password: "nested-secret",
      },
      provider_url: "https://safe.onepix.invalid",
    });

    expect(result).toEqual({
      api_key_configured: true,
      nested: { label: "ordinary" },
      provider_url: "https://safe.onepix.invalid",
    });
    expect(storage.plaintextInputs).toEqual(['{"api_key":"accepted-secret"}']);
    const persisted = await readFile(join(root, "settings.json"), "utf8");
    expect(persisted).not.toMatch(/access-secret|accepted-secret|nested-secret/);
  });

  it("preserves an existing credential when an ordinary settings update omits api_key", async () => {
    const storage = new FakeSafeStorage();
    const service = createService(storage);
    await service.update({ api_key: "existing-secret", theme: "dark" });

    await expect(service.update({ theme: "light" })).resolves.toEqual({
      api_key_configured: true,
      theme: "light",
    });
    expect(storage.plaintextInputs).toHaveLength(1);
  });

  it("sanitizes malformed input and persistence errors", async () => {
    const storage = new FakeSafeStorage();
    const service = createService(storage);

    await expect(service.update({ api_key: 7 })).rejects.toMatchObject({
      code: "SETTINGS_INVALID",
      message: "Settings are invalid",
    });
    await expect(service.update({ api_key: 7 })).rejects.not.toThrow(/api_key|7/);

    await rm(root, { recursive: true });
    await mkdir(join(root, "settings.json"), { recursive: true });
    await expect(service.update({ api_key: "provider-secret", theme: "dark" }))
      .rejects.not.toThrow(/provider-secret|onepix-settings-service/);
  });
});
