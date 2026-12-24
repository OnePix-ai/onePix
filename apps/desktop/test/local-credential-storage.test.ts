import { chmod, mkdtemp, readFile, realpath, rm, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createStoredProviderCredentials } from "../../../packages/node-engine/src/credentials.js";
import { prepareOnePixUserDataLayout } from "../src/main/onepix-user-data-bootstrap.js";
import { openDesktopCredentials, openCliCredentialStorage, openCliSearchCredentials } from "../src/main/local-credential-storage.js";

const ref = "credential_" + "a".repeat(26);
const profile = "provider_profile_" + "b".repeat(26);
const provider = JSON.stringify({schema_version:1, records:{
  [ref]: {profile_id:profile, provider_id:"openai", credential_kind:"api-key", secret:"example-model-secret"},
}});
const search = JSON.stringify({exa:"example-search-secret",versions:{exa:"65ee7869-ffec-4040-8e6d-787b44b30f6d"}});
const legacyProvider = Buffer.from("v10-test-provider");
const legacySearch = Buffer.from("v11-test-search");
const decrypt = vi.fn((bytes:Uint8Array) => {
  if (legacyProvider.equals(bytes)) return provider;
  if (legacySearch.equals(bytes)) return search;
  throw Error("unexpected OS access");
});
let home:string;
let layout:Awaited<ReturnType<typeof prepareOnePixUserDataLayout>>;
let keyPath:string;
const openStore = () => openDesktopCredentials(layout.configRoot, decrypt);

beforeEach(async () => {
  vi.clearAllMocks();
  home = await mkdtemp(join(await realpath(tmpdir()), "onepix-local-store-"));
  layout = await prepareOnePixUserDataLayout(home);
  keyPath = join(layout.configRoot,"credentials.key");
});
afterEach(async () => { await rm(home, {recursive:true,force:true}); });

async function seedLegacy() {
  await writeFile(layout.credentialsFile, legacyProvider);
  await writeFile(layout.searchCredentialsFile, legacySearch);
}

it("keeps desktop CLI search credentials read-only and never initializes or migrates them", async () => {
  await expect(openCliSearchCredentials(layout.configRoot)).rejects.toThrow();
  await expect(stat(keyPath)).rejects.toMatchObject({ code: "ENOENT" });
  const original = await openStore();
  await original.search.save(search);
  const encrypted = await readFile(layout.searchCredentialsFile);
  const cli = await openCliSearchCredentials(layout.configRoot);
  expect(await cli.loadStrict()).toEqual(search);
  await expect(cli.save("{}")).rejects.toThrow();
  expect(await readFile(layout.searchCredentialsFile)).toEqual(encrypted);
  await writeFile(layout.searchCredentialsFile, legacySearch);
  await expect(cli.loadStrict()).rejects.toThrow();
  expect(await readFile(layout.searchCredentialsFile)).toEqual(legacySearch);
  expect(decrypt).not.toHaveBeenCalled();
});

it("reopens both encrypted stores after an upgrade without calling Electron and shares provider leases with Desktop CLI",async () => {
  expect(await openCliCredentialStorage(layout.configRoot)).toBeUndefined();
  await expect(stat(keyPath)).rejects.toMatchObject({code:"ENOENT"});
  const first = await openStore();
  await Promise.all([first.provider.save(provider), first.search.save(search)]);
  const before = await readFile(layout.credentialsFile);
  await first.provider.save(provider);
  expect(await readFile(layout.credentialsFile)).not.toEqual(before);
  const reopened = await openStore();
  expect(await reopened.provider.loadStrict()).toEqual(provider);
  expect(await reopened.search.loadStrict()).toEqual(search);
  expect(reopened.unavailable).toBe(false);
  expect(decrypt).not.toHaveBeenCalled();
  for (const path of [keyPath,layout.credentialsFile,layout.searchCredentialsFile]) {
    if(process.platform!=="win32") expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect((await readFile(path)).toString()).not.toMatch(/example-model-secret|example-search-secret/);
  }
  const cli = createStoredProviderCredentials(layout.configRoot, (await openCliCredentialStorage(layout.configRoot))!);
  const lease = await cli.resolve(ref,{kind:"provider-http",authorization:"api-key",profile_id:profile,provider_id:"openai"},new AbortController().signal);
  expect(await lease.use(async bytes => new TextDecoder().decode(bytes))).toBe("example-model-secret");
});

it("automatically upgrades both old stores on first desktop startup and never calls the OS again", async () => {
  await seedLegacy();
  expect(await openCliCredentialStorage(layout.configRoot)).toBeUndefined();
  const migrated = await openStore();
  expect(migrated.unavailable).toBe(false);
  expect(await migrated.provider.loadStrict()).toBe(provider);
  expect(await migrated.search.loadStrict()).toBe(search);
  expect(decrypt).toHaveBeenCalledTimes(2);
  const reopened = await openStore();
  expect(await reopened.provider.loadStrict()).toBe(provider);
  expect(await reopened.search.loadStrict()).toBe(search);
  expect(decrypt).toHaveBeenCalledTimes(2);
  expect(await readFile(layout.credentialsFile)).not.toEqual(legacyProvider);
  expect(await readFile(layout.searchCredentialsFile)).not.toEqual(legacySearch);
  expect((await readFile(layout.credentialsFile)).toString()).not.toContain("example-model-secret");
});

it.each(["denied", "malformed"] as const)("preserves original ciphertext after %s and retries at next launch", async scenario => {
  await seedLegacy();
  if (scenario === "denied") decrypt.mockImplementationOnce(() => { throw Error("example-model-secret"); });
  else decrypt.mockReturnValueOnce(search);
  const deferred = await openStore();
  expect(deferred.unavailable).toBe(true);
  await expect(deferred.provider.save(provider)).rejects.toThrow();
  expect(await readFile(layout.credentialsFile)).toEqual(legacyProvider);
  expect(await openCliCredentialStorage(layout.configRoot)).toBeUndefined();
  if (scenario === "denied") {
    expect(decrypt).toHaveBeenCalledTimes(1);
    expect(await readFile(layout.searchCredentialsFile)).toEqual(legacySearch);
  }
  const retry = await openStore();
  expect(await retry.provider.loadStrict()).toBe(provider);
  expect(await retry.search.loadStrict()).toBe(search);
});

it("rejects store swaps and altered ciphertext instead of trying the keychain", async () => {
  const original = await openStore();
  await original.provider.save(provider);
  const bytes = await readFile(layout.credentialsFile);
  await writeFile(layout.searchCredentialsFile,bytes);
  bytes[bytes.length-1] = bytes[bytes.length-1]! ^ 1;
  await writeFile(layout.credentialsFile,bytes);
  const current = await openStore();
  await expect(current.provider.loadStrict()).rejects.toThrow();
  await expect(current.search.loadStrict()).rejects.toThrow();
  expect(decrypt).not.toHaveBeenCalled();
});

it("keeps the independent search credentials available if the provider file is damaged",async () => {
  const original = await openStore();
  await original.provider.save(provider);
  await original.search.save(search);
  await writeFile(layout.credentialsFile,"bad-data");
  const reopened = await openStore();
  await expect(reopened.provider.save(provider)).rejects.toThrow();
  await expect(reopened.search.loadStrict()).resolves.toBe(search);
  expect(decrypt).not.toHaveBeenCalled();
});

it("retries just the remaining legacy file after an interrupted upgrade",async () => {
  const first = await openStore();
  await first.provider.save(provider);
  const existing = await readFile(layout.credentialsFile);
  await writeFile(layout.searchCredentialsFile,legacySearch);
  const second = await openStore();
  expect(decrypt).toHaveBeenCalledTimes(1);
  expect(await second.search.loadStrict()).toBe(search);
  expect(await readFile(layout.credentialsFile)).toEqual(existing);
});

it.each(["missing","truncated",...(process.platform==="win32"?[]:["public"])])("does not replace a %s key when data exists",async scenario => {
  const first = await openStore();
  await first.provider.save(provider);
  const before = await readFile(layout.credentialsFile);
  if (scenario==="missing") await unlink(keyPath);
  else if (scenario==="truncated") await writeFile(keyPath,"x");
  else await chmod(keyPath,0o644);
  const next = await openStore();
  await expect(next.provider.save(provider)).rejects.toThrow();
  expect(await openCliCredentialStorage(layout.configRoot)).toBeUndefined();
  if (scenario==="missing") await expect(stat(keyPath)).rejects.toMatchObject({code:"ENOENT"});
  expect(await readFile(layout.credentialsFile)).toEqual(before);
  expect(decrypt).not.toHaveBeenCalled();
  expect(next.unavailable).toBe(true);
});
