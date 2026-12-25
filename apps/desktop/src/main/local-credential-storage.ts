import { createCipheriv, createDecipheriv, createSecretKey, randomBytes, type KeyObject } from "node:crypto";

import { createAtomicFileAdapter } from "./atomic-file-adapter.js";
import { CredentialService, type SafeStorageAdapter } from "./credential-service.js";
import { validateProviderCredentialBundle } from "./provider-credential-service.js";
import { validateSearchCredentialBundle } from "./search-connector-settings-service.js";

const marker = Buffer.from("onePix-local\0");
const nonceSize = 12;
const tagSize = 16;
const keySize = 32;
const providerFile = "credentials.bin";
const searchFile = "search-credentials.bin";
type StoreName = typeof providerFile | typeof searchFile;
function unavailable(): never { throw Error("credential_storage_unavailable"); }
const locked: SafeStorageAdapter = {
  isEncryptionAvailable: () => false,
  encryptString: unavailable,
  decryptString: unavailable,
};

async function openKey(root: string, allowCreate: boolean): Promise<KeyObject> {
  const file = createAtomicFileAdapter(root, "credentials.key", { ownerOnly: true });
  let bytes = await file.readAtomic();
  if (bytes === undefined && allowCreate) {
    const candidate = randomBytes(keySize);
    try {
      // If another process got here first, both must use the winning key.
      await file.writeNewAtomic(candidate);
    } finally {
      candidate.fill(0);
    }
    bytes = await file.readAtomic();
  }
  if (!bytes) return unavailable();
  try {
    if (bytes.length !== keySize) return unavailable();
    return createSecretKey(bytes);
  } finally {
    bytes.fill(0);
  }
}

function local(bytes: Uint8Array) {
  return marker.equals(bytes.subarray(0, marker.length));
}

function legacy(bytes: Uint8Array) {
  // Never send a damaged local file to the operating system for decryption.
  return bytes.length > 3 && ["v10", "v11", "v20"].includes(Buffer.from(bytes.subarray(0, 3)).toString("latin1"));
}

function storage(key: KeyObject, name: StoreName): SafeStorageAdapter {
  const aad = Buffer.concat([marker, Buffer.from(name)]);
  return {
    isEncryptionAvailable: () => true,
    encryptString(value) {
      const nonce = randomBytes(nonceSize);
      const cipher = createCipheriv("aes-256-gcm", key, nonce);
      cipher.setAAD(aad);
      const bytes = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
      return Buffer.concat([marker, nonce, cipher.getAuthTag(), bytes]);
    },
    decryptString(bytes) {
      const tagStart = marker.length + nonceSize;
      const dataStart = tagStart + tagSize;
      if (!local(bytes) || bytes.length < dataStart) return unavailable();
      const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(marker.length, tagStart));
      decipher.setAAD(aad);
      decipher.setAuthTag(bytes.subarray(tagStart, dataStart));
      const plain = decipher.update(bytes.subarray(dataStart));
      try {
        decipher.final();
        return new TextDecoder("utf-8", { fatal: true }).decode(plain);
      } finally {
        plain.fill(0);
      }
    },
  };
}

/** Desktop CLI only reads an already initialized store. Never create a key or prompt. */
export async function openCliCredentialStorage(root: string): Promise<SafeStorageAdapter | undefined> {
  try {
    const bytes = await createAtomicFileAdapter(root, providerFile).readAtomic();
    if (bytes && !local(bytes)) return undefined;
    return storage(await openKey(root, false), providerFile);
  } catch {
    return undefined;
  }
}

/** A CLI invocation cannot create, migrate or modify the desktop search store. */
export async function openCliSearchCredentials(root: string): Promise<CredentialService> {
  const adapter = storage(await openKey(root, false), searchFile);
  const file = createAtomicFileAdapter(root, searchFile);
  return new CredentialService({ ...adapter, encryptString: unavailable }, {
    readAtomic: file.readAtomic,
    writeAtomic: unavailable,
    writeNewAtomic: unavailable,
  });
}

/** Only the desktop can import older Electron envelopes. New files and ordinary
 * launches never call the legacy decryptor. Each replacement is independently
 * durable so a restart can finish the other store without touching this one. */
export async function openDesktopCredentials(
  root: string,
  decryptLegacy: (bytes: Uint8Array) => string,
) {
  const read = async (name: StoreName) => {
    const file = createAtomicFileAdapter(root, name);
    try {
      return { name, file, bytes: await file.readAtomic() };
    } catch {
      return { name, file, bytes: null };
    }
  };
  const entries = await Promise.all([read(providerFile), read(searchFile)]);
  // An inaccessible or damaged store is never permission to generate a new key.
  const allowCreate = entries.every(({ bytes }) => bytes === undefined || (bytes !== null && legacy(bytes)));
  const key = await openKey(root, allowCreate).catch(() => undefined);
  let denied = false;
  let unavailable = false;
  const prepare = async ({ file, name, bytes }: typeof entries[number]) => {
    if (key && bytes !== null) {
      const adapter = storage(key, name);
      try {
        if (bytes && legacy(bytes)) {
          if (denied) throw Error("legacy_access_denied");
          let value: string;
          try {
            value = decryptLegacy(bytes);
          } catch {
            // Avoid asking the OS again for the second file after a refusal.
            denied = true;
            throw Error("legacy_access_denied");
          }
          if (name === providerFile) validateProviderCredentialBundle(value);
          else validateSearchCredentialBundle(value);
          const converted = adapter.encryptString(value);
          if (adapter.decryptString(converted) !== value) throw Error("credential_conversion_failed");
          await file.writeAtomic(converted, bytes);
        } else if (bytes) {
          // Reject a wrong local key or corrupt ciphertext before accepting writes.
          adapter.decryptString(bytes);
        }
        return new CredentialService(adapter, file);
      } catch {
        // Keep the original file for a later launch. Do not expose decryption errors.
      }
    }
    unavailable = true;
    return new CredentialService(locked, file);
  };
  const provider = await prepare(entries[0]);
  const search = await prepare(entries[1]);
  return { provider, search, unavailable };
}
