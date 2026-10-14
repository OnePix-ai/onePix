import { describe, expect, it } from "vitest";

import {
  CredentialService,
  type AtomicFileAdapter,
  type SafeStorageAdapter,
} from "../src/main/credential-service.js";
import { SearchConnectorSettingsService } from "../src/main/search-connector-settings-service.js";

class MemoryFile implements AtomicFileAdapter {
  value: Uint8Array | undefined;

  async readAtomic(): Promise<Uint8Array | undefined> {
    return this.value === undefined ? undefined : new Uint8Array(this.value);
  }

  async writeAtomic(value: Uint8Array): Promise<void> {
    this.value = new Uint8Array(value);
  }

  async writeNewAtomic(value: Uint8Array): Promise<boolean> {
    if (this.value !== undefined) return false;
    await this.writeAtomic(value);
    return true;
  }
}

const safeStorage: SafeStorageAdapter = {
  decryptString(ciphertext) {
    return [...new TextDecoder().decode(ciphertext).replace(/^encrypted:/u, "")]
      .reverse().join("");
  },
  encryptString(plaintext) {
    return new TextEncoder().encode(`encrypted:${[...plaintext].reverse().join("")}`);
  },
  isEncryptionAvailable() {
    return true;
  },
};

describe("SearchConnectorSettingsService", () => {
  it("encrypts replacement keys and keeps ordinary settings secret-free", async () => {
    const ordinaryFile = new MemoryFile();
    const encryptedFile = new MemoryFile();
    const service = new SearchConnectorSettingsService({
      credentials: new CredentialService(safeStorage, encryptedFile),
      settingsFile: ordinaryFile,
    });

    const view = await service.setCredential("tavily", "tvly-fixture-secret");

    expect(view.connectors.find(({ id }) => id === "tavily")).toMatchObject({
      configured: true,
      enabled: false,
    });
    expect(new TextDecoder().decode(ordinaryFile.value)).not.toContain("fixture-secret");
    expect(new TextDecoder().decode(encryptedFile.value)).not.toContain("tvly-fixture-secret");
    await expect(service.resolveCredential("tavily")).resolves.toBe("tvly-fixture-secret");
  });

  it("requires a key before enabling and keeps one deterministic primary", async () => {
    const service = new SearchConnectorSettingsService({
      credentials: new CredentialService(safeStorage, new MemoryFile()),
      settingsFile: new MemoryFile(),
    });

    await expect(service.setEnabled("exa", true)).rejects.toMatchObject({
      code: "SEARCH_CONNECTOR_NOT_CONFIGURED",
    });
    await service.setCredential("exa", "exa-fixture");
    await service.setCredential("tavily", "tvly-fixture");
    await service.setEnabled("exa", true);
    await service.setEnabled("tavily", true);
    const view = await service.setPrimary("tavily");

    expect(view.connectors.filter(({ primary }) => primary)).toEqual([
      expect.objectContaining({ id: "tavily" }),
    ]);
  });

  it("removing a key disables the connector and reselects the primary", async () => {
    const service = new SearchConnectorSettingsService({
      credentials: new CredentialService(safeStorage, new MemoryFile()),
      settingsFile: new MemoryFile(),
    });
    await service.setCredential("exa", "exa-fixture");
    await service.setCredential("tavily", "tvly-fixture");
    await service.setEnabled("exa", true);
    await service.setEnabled("tavily", true);
    await service.setPrimary("exa");

    const view = await service.removeCredential("exa");

    expect(view.connectors.find(({ id }) => id === "exa")).toMatchObject({
      configured: false,
      enabled: false,
      primary: false,
    });
    expect(view.connectors.find(({ id }) => id === "tavily")).toMatchObject({
      enabled: true,
      primary: true,
    });
  });
});
it("pins opaque credential versions across restart and rejects a replaced or removed credential",async()=>{
 const settingsFile=new MemoryFile(),encryptedFile=new MemoryFile();
 const open=()=>new SearchConnectorSettingsService({credentials:new CredentialService(safeStorage,encryptedFile),settingsFile});
 const service=open();await service.setCredential("exa","original-secret");await service.setEnabled("exa",true);
 const pin=await service.pinConnector("exa");
 expect(pin).toMatchObject({connector_id:"exa",adapter_version:"1.0.0"});
 expect(JSON.stringify(pin)).not.toContain("secret");
 const restored=open();expect(await restored.pinConnector("exa")).toEqual(pin);
 await restored.setCredential("tavily","other-secret");await restored.setEnabled("tavily",true);await restored.setPrimary("tavily");
 await expect(restored.resolvePinnedCredential(pin)).resolves.toBe("original-secret");
 await restored.setCredential("exa","replacement-secret");
 await expect(restored.resolvePinnedCredential(pin)).rejects.toThrow("Original search connector is unavailable");
 const replacement=await restored.pinConnector("exa");expect(replacement.credential_version).not.toBe(pin.credential_version);
 await restored.removeCredential("exa");await expect(restored.resolvePinnedCredential(replacement)).rejects.toThrow("Original search connector is unavailable");
});
it("does not race a queued credential replacement when resolving the original pin",async()=>{
 const settingsFile=new MemoryFile(),encryptedFile=new MemoryFile();
 const service=new SearchConnectorSettingsService({credentials:new CredentialService(safeStorage,encryptedFile),settingsFile});
 await service.setCredential("exa","original-secret");await service.setEnabled("exa",true);const pin=await service.pinConnector("exa");
 const write=encryptedFile.writeAtomic.bind(encryptedFile);let unblock!:()=>void;const gate=new Promise<void>(resolve=>{unblock=resolve;});
 encryptedFile.writeAtomic=async bytes=>{await gate;await write(bytes);};
 const replacement=service.setCredential("exa","new-secret");
 let finished=false;const resolved=service.resolvePinnedCredential(pin).finally(()=>{finished=true;});
 const rejected=expect(resolved).rejects.toThrow("Original search connector is unavailable");
 await Promise.resolve();await Promise.resolve();expect(finished).toBe(false);unblock();await replacement;await rejected;
});
