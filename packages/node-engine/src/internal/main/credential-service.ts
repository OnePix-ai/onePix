export interface SafeStorageAdapter {
  decryptString(ciphertext: Uint8Array): string;
  encryptString(plaintext: string): Uint8Array;
  isEncryptionAvailable(): boolean;
}

export interface AtomicFileAdapter {
  readAtomic(): Promise<Uint8Array | undefined>;
  writeAtomic(value: Uint8Array, expected?: Uint8Array): Promise<void>;
  writeNewAtomic(value: Uint8Array): Promise<boolean>;
}

export class CredentialServiceError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export class CredentialService {
  readonly #file: AtomicFileAdapter;
  readonly #safeStorage: SafeStorageAdapter;
  #writes: Promise<void> = Promise.resolve();

  constructor(safeStorage: SafeStorageAdapter, file: AtomicFileAdapter) {
    this.#safeStorage = safeStorage;
    this.#file = file;
  }

  async load(): Promise<string | undefined> {
    this.#assertEncryptionAvailable();
    let ciphertext: Uint8Array | undefined;
    try {
      ciphertext = await this.#file.readAtomic();
    } catch {
      throw new CredentialServiceError(
        "CREDENTIAL_PERSISTENCE_FAILED",
        "Credential persistence failed",
      );
    }
    if (ciphertext === undefined) {
      return undefined;
    }
    try {
      return this.#safeStorage.decryptString(new Uint8Array(ciphertext));
    } catch {
      return undefined;
    }
  }

  async loadStrict(): Promise<string | undefined> {
    this.#assertEncryptionAvailable();
    let ciphertext: Uint8Array | undefined;
    try {
      ciphertext = await this.#file.readAtomic();
    } catch {
      throw new CredentialServiceError(
        "CREDENTIAL_PERSISTENCE_FAILED",
        "Credential persistence failed",
      );
    }
    if (ciphertext === undefined) {
      return undefined;
    }
    try {
      return this.#safeStorage.decryptString(new Uint8Array(ciphertext));
    } catch {
      throw new CredentialServiceError(
        "CREDENTIAL_PERSISTENCE_FAILED",
        "Credential persistence failed",
      );
    }
  }

  save(plaintext: string): Promise<void> {
    const write = this.#writes.then(async () => {
      this.#assertEncryptionAvailable();
      try {
        const ciphertext = this.#safeStorage.encryptString(plaintext);
        await this.#file.writeAtomic(new Uint8Array(ciphertext));
      } catch (error) {
        if (error instanceof CredentialServiceError) {
          throw error;
        }
        throw new CredentialServiceError(
          "CREDENTIAL_PERSISTENCE_FAILED",
          "Credential persistence failed",
        );
      }
    });
    this.#writes = write.catch(() => undefined);
    return write;
  }

  #assertEncryptionAvailable(): void {
    let available = false;
    try {
      available = this.#safeStorage.isEncryptionAvailable();
    } catch {
      // Availability adapter errors are indistinguishable from unavailable encryption.
    }
    if (!available) {
      throw new CredentialServiceError(
        "CREDENTIAL_ENCRYPTION_UNAVAILABLE",
        "Credential encryption is unavailable",
      );
    }
  }
}
