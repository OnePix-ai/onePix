import {expect,it} from "vitest";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const ref=`credential_${"a".repeat(26)}`,profile=`provider_profile_${"b".repeat(26)}`;
const purpose={kind:"provider-http" as const,authorization:"api-key" as const,profile_id:profile,provider_id:"openai"};
const source=()=>new TextEncoder().encode(JSON.stringify({schema_version:1,records:[{credential_ref:ref,purpose,secret:"synthetic-test-token"}]}));

it("uses the desktop credential store through a single-use, profile-bound lease", async () => {
  const { createStoredProviderCredentials } = await import("../src/credentials.js");
  const configRoot = await mkdtemp(join(await realpath(tmpdir()), "onepix-stored-credential-"));
  const file = join(configRoot, "credentials.bin");
  const ciphertext = new Uint8Array([1, 2, 3, 4]);
  let decryptions = 0;
  try {
    await writeFile(file, ciphertext, { mode: 0o600 });
    const credentials = createStoredProviderCredentials(configRoot, {
      isEncryptionAvailable: () => true,
      encryptString: () => { throw new Error("The CLI must not write desktop credentials"); },
      decryptString: value => {
        expect(value).toEqual(ciphertext);
        decryptions += 1;
        return JSON.stringify({
          schema_version: 1,
          records: {
            [ref]: {
              credential_kind: "api-key",
              profile_id: profile,
              provider_id: purpose.provider_id,
              secret: "synthetic-test-token",
            },
          },
        });
      },
    });
    const signal = new AbortController().signal;
    const lease = await credentials.resolve(ref, purpose, signal);
    expect(decryptions).toBe(1);
    let held: Uint8Array | undefined;
    await expect(lease.use(async bytes => {
      held = bytes;
      expect(new TextDecoder().decode(bytes)).toBe("synthetic-test-token");
      throw new Error("consumer failure");
    })).rejects.toThrow("consumer failure");
    expect(held?.every(byte => byte === 0)).toBe(true);
    await expect(lease.use(async () => undefined)).rejects.toMatchObject({ code: "CREDENTIAL_LEASE_USED" });
    await expect(credentials.resolve(ref, {
      ...purpose,
      profile_id: `provider_profile_${"c".repeat(26)}`,
    }, signal)).rejects.toMatchObject({ code: "CREDENTIAL_INVALID" });
    const caller = new AbortController();
    const cancelled = await credentials.resolve(ref, purpose, caller.signal);
    caller.abort();
    await expect(cancelled.use(async () => undefined)).rejects.toMatchObject({ code: "CREDENTIAL_LEASE_REVOKED" });
    expect(await credentials.configured(ref)).toBe(true);
    expect(await readFile(file)).toEqual(Buffer.from(ciphertext));
  } finally {
    await rm(configRoot, { recursive: true, force: true });
  }
});
it("resolves only the supplied original credential purpose and clears each consumed byte lease",async()=>{
 const {EphemeralCredentials}=await import("../src/credentials.js");
 const credentials=await EphemeralCredentials.parse(source());
 expect(await credentials.configured(ref)).toBe(true);
 const lease=await credentials.resolve(ref,purpose,new AbortController().signal);let held:Uint8Array|undefined;
 expect(await lease.use(async bytes=>{held=bytes;return bytes.length;})).toBe(20);
 expect(held?.every(byte=>byte===0)).toBe(true);
 await expect(credentials.resolve(ref,{...purpose,profile_id:`provider_profile_${"c".repeat(26)}`},new AbortController().signal)).rejects.toMatchObject({code:"CREDENTIAL_INVALID"});
 await expect(credentials.resolve(ref,{...purpose,authorization:"bearer"},new AbortController().signal)).rejects.toMatchObject({code:"CREDENTIAL_INVALID"});
 credentials.dispose();await expect(credentials.resolve(ref,purpose,new AbortController().signal)).rejects.toMatchObject({code:"CREDENTIAL_HOST_UNAVAILABLE"});
});
it("refuses duplicate references, empty secrets and unrecognized authority fields",async()=>{
 const {EphemeralCredentials}=await import("../src/credentials.js");
 const text=new TextDecoder().decode(source()),value=JSON.parse(text);
 for(const raw of [{...value,approval:true},{...value,records:[value.records[0],value.records[0]]},{...value,records:[{...value.records[0],secret:""}]}])await expect(EphemeralCredentials.parse(new TextEncoder().encode(JSON.stringify(raw)))).rejects.toMatchObject({code:"CREDENTIAL_INVALID"});
 await expect(EphemeralCredentials.parse(new TextEncoder().encode(text.replace('"schema_version":1','"schema_version":1,"schema_version":1')))).rejects.toMatchObject({code:"CREDENTIAL_INVALID"});
});
it("binds dispatch to a restored original snapshot even after live profiles are removed",async()=>{
 const {EphemeralCredentials,bindCredentialSnapshot}=await import("../src/credentials.js");
 const credentials=await EphemeralCredentials.parse(source());
 const original={profiles:[{profile_id:profile,provider_id:"openai",credential_ref:ref}]} as never;
 let calls=0;const lease={snapshot:original,resolveText(){calls++;return{};},imageConfiguration(){return undefined;},directVideo(){return undefined;}};
 const restored=bindCredentialSnapshot(lease as never,snapshot=>credentials.assertSnapshot(snapshot));
 expect(()=>restored.resolveText({} as never)).not.toThrow();expect(calls).toBe(1);
 const current=bindCredentialSnapshot({...lease,snapshot:{profiles:[]}} as never,snapshot=>credentials.assertSnapshot(snapshot));
 expect(()=>current.resolveText({} as never)).toThrow();expect(calls).toBe(1);expect(()=>current.imageConfiguration!({profile_id:profile,provider_id:"openai",model_id:"original"})).toThrow();
 expect(()=>current.directVideo!({profile_id:profile,provider_id:"openai",model_id:"original"})).toThrow();credentials.dispose();
});
it("binds separate Ark catalog signing keys to their catalog slot and narrows the speech reuse exception",async()=>{
 const {EphemeralCredentials}=await import("../src/credentials.js");
 const invocationPurpose={...purpose,provider_id:"volcengine-agent-plan",authorization:"bearer" as const};
 const catalogPurpose={kind:"provider-model-catalog" as const,authorization:"volcengine-access-secret" as const,provider_id:"volcengine-agent-plan" as const,profile_id:profile};
 const catalogRef=`credential_${"c".repeat(26)}`,secret=JSON.stringify({schema_version:1,kind:"volcengine-access-secret",access_key:"catalog-ak",secret_key:"catalog-sk"});
 const credentials=await EphemeralCredentials.parse(new TextEncoder().encode(JSON.stringify({schema_version:1,records:[{credential_ref:ref,purpose:invocationPurpose,secret:"invocation"},{credential_ref:catalogRef,purpose:catalogPurpose,credential_kind:"volcengine-access-secret",secret}]})));
 const snapshot={profiles:[{profile_id:profile,provider_id:"volcengine-agent-plan",credential_ref:ref,model_catalog_credential_ref:catalogRef}]} as never;
 expect(()=>credentials.assertSnapshot(snapshot)).not.toThrow();
 expect(()=>credentials.assertSnapshot({profiles:[{profile_id:profile,provider_id:"volcengine-agent-plan",credential_ref:catalogRef,model_catalog_credential_ref:ref}]} as never)).toThrow();
 const catalog=await credentials.resolve(catalogRef,catalogPurpose,new AbortController().signal);
 expect(await catalog.use(async bytes=>new TextDecoder().decode(bytes))).toContain('"access_key":"catalog-ak"');
 const speech=await credentials.resolve(ref,{...invocationPurpose,authorization:"api-key"},new AbortController().signal);
 expect(await speech.use(async bytes=>new TextDecoder().decode(bytes))).toBe("invocation");
 await expect(credentials.resolve(catalogRef,{...invocationPurpose,authorization:"api-key"},new AbortController().signal)).rejects.toMatchObject({code:"CREDENTIAL_INVALID"});
 credentials.dispose();
});
