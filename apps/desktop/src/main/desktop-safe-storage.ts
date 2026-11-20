import { safeStorage } from "electron";

import type { SafeStorageAdapter } from "./credential-service.js";

export const desktopSafeStorage: SafeStorageAdapter = {
  decryptString: ciphertext => safeStorage.decryptString(Buffer.from(ciphertext)),
  encryptString: plaintext => new Uint8Array(safeStorage.encryptString(plaintext)),
  isEncryptionAvailable: () => safeStorage.isEncryptionAvailable(),
};
