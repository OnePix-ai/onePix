import {closeSync,createReadStream,fstatSync} from "node:fs";
import {Socket} from "node:net";
import type {Readable} from "node:stream";
import {z} from "zod";
import {parse as parseWithoutDuplicateKeys} from "json-dup-key-validator";
import {credentialPurposeSchema,credentialRefSchema,type CredentialPurpose,type CredentialRef,type CredentialResolverPort,type ProviderConfigSnapshot,type ProviderRegistryLease} from "@onepix/model-ports";
import {createAtomicFileAdapter} from "./internal/main/atomic-file-adapter.js";
import {CredentialService,type SafeStorageAdapter} from "./internal/main/credential-service.js";
import {PersistentProviderCredentialService} from "./internal/main/provider-credential-service.js";
import {revocableSingleUseLease} from "./internal/utility/provider/credential-bridge-client.js";
const MAX_BYTES=1024*1024;
const record=z.object({credential_ref:credentialRefSchema,purpose:credentialPurposeSchema,credential_kind:z.enum(["api-key","kling-access-secret","volcengine-access-secret"]).optional(),secret:z.string().min(1).refine(value=>Buffer.byteLength(value)<=65536)}).strict();
const envelope=z.object({schema_version:z.literal(1),records:z.array(record).max(128)}).strict();
const fail=(code:string)=>Object.assign(Error(code),{code});

export function createStoredProviderCredentials(
  configRoot: string,
  safeStorage: SafeStorageAdapter,
): CredentialResolverPort & { configured(reference: CredentialRef): Promise<boolean> } {
  const store = new CredentialService(safeStorage, createAtomicFileAdapter(configRoot, "credentials.bin"));
  const readOnly = (): never => { throw fail("CREDENTIAL_READ_ONLY"); };
  const service = new PersistentProviderCredentialService({
    loadStrict: () => store.loadStrict(),
    save: async () => readOnly(),
  }, readOnly);

  return {
    configured: reference => service.configured(reference),
    async resolve(reference, purpose, signal) {
      signal.throwIfAborted();
      const bytes = await service.resolve(reference, purpose);
      if (signal.aborted) {
        bytes.fill(0);
        signal.throwIfAborted();
      }
      const tracked = revocableSingleUseLease(bytes, () => {
        signal.removeEventListener("abort", tracked.revoke);
      });
      signal.addEventListener("abort", tracked.revoke, { once: true });
      return tracked.lease;
    },
  };
}

/** Explicit ephemeral credential bindings. Never opens or rewrites Electron ciphertext. */
export class EphemeralCredentials implements CredentialResolverPort {
  #service:PersistentProviderCredentialService|undefined;
  #serialized:string|undefined;
  readonly #purposes=new Map<string,CredentialPurpose>();
  private constructor(){}
  static async parse(bytes:Uint8Array):Promise<EphemeralCredentials>{
    const owner=new EphemeralCredentials();
    try{
      if(bytes.byteLength>MAX_BYTES)throw fail("CREDENTIAL_INVALID");
      const input=envelope.parse(parseWithoutDuplicateKeys(new TextDecoder("utf-8",{fatal:true}).decode(bytes),false));
      const records:Record<string,unknown>={};
      for(const item of input.records){
        if(owner.#purposes.has(item.credential_ref))throw fail("CREDENTIAL_INVALID");
        owner.#purposes.set(item.credential_ref,item.purpose);
        const kind=item.credential_kind??(item.purpose.authorization==="api-key"?"api-key":item.purpose.authorization==="volcengine-access-secret"?"volcengine-access-secret":undefined);
        records[item.credential_ref]={profile_id:item.purpose.profile_id,provider_id:item.purpose.provider_id,secret:item.secret,...(kind?{credential_kind:kind}:{})};
      }
      owner.#serialized=JSON.stringify({schema_version:1,records});
      owner.#service=new PersistentProviderCredentialService({loadStrict:async()=>owner.#serialized,save:async()=>{throw fail("CREDENTIAL_READ_ONLY");}},()=>{throw fail("CREDENTIAL_READ_ONLY");});
      // Existing service validates every credential kind and purpose, including Kling envelopes.
      for(const [ref,purpose] of owner.#purposes){const value=await owner.#service.resolve(ref,purpose);value.fill(0);}
      return owner;
    }catch{owner.dispose();throw fail("CREDENTIAL_INVALID");}
    finally{bytes.fill(0);}
  }
  async configured(reference:CredentialRef):Promise<boolean>{return this.#service?this.#service.configured(reference):false;}
  assertSnapshot(snapshot:ProviderConfigSnapshot):void{
    for(const [reference,purpose] of this.#purposes){
      const profile=snapshot.profiles.find(value=>value.profile_id===purpose.profile_id);
      if(!profile||profile.provider_id!==purpose.provider_id||(purpose.kind==="provider-model-catalog"?profile.model_catalog_credential_ref:profile.credential_ref)!==reference)throw fail("CREDENTIAL_INVALID");
    }
  }
  async resolve(reference:CredentialRef,purpose:CredentialPurpose,signal:AbortSignal){
    signal.throwIfAborted();const service=this.#service;if(!service)throw fail("CREDENTIAL_HOST_UNAVAILABLE");
    const expected=this.#purposes.get(credentialRefSchema.parse(reference));
    if(!expected)throw fail("CREDENTIAL_NOT_FOUND");
    const parsed=credentialPurposeSchema.parse(purpose);
    const speechReuse=expected.kind==="provider-http"&&expected.authorization==="bearer"&&expected.provider_id==="volcengine-agent-plan"&&parsed.kind==="provider-http"&&parsed.authorization==="api-key";
    if(expected.profile_id!==parsed.profile_id||expected.provider_id!==parsed.provider_id||expected.kind!==parsed.kind||expected.authorization!==parsed.authorization&&!speechReuse)throw fail("CREDENTIAL_INVALID");
    // Validate before returning the lease; acquire a fresh bounded buffer only during use.
    const probe=await service.resolve(reference,parsed);probe.fill(0);
    return {use:async<T>(consumer:(secret:Uint8Array)=>Promise<T>)=>{
      signal.throwIfAborted();if(this.#service!==service)throw fail("CREDENTIAL_HOST_UNAVAILABLE");
      const bytes=await service.resolve(reference,parsed);
      try{signal.throwIfAborted();return await consumer(bytes);}finally{bytes.fill(0);}
    }};
  }
  dispose(){this.#serialized=undefined;this.#service=undefined;this.#purposes.clear();}
}
/** Consume one explicitly inherited descriptor. No filename, environment, or argv secret channel. */
export async function readCredentialDescriptor(fd:number,options:{signal?:AbortSignal;timeoutMs?:number}={}):Promise<EphemeralCredentials>{
  if(!Number.isSafeInteger(fd)||fd<3||fd>1024)throw fail("CREDENTIAL_FD_INVALID");
  const timeout=options.timeoutMs??60000;
  if(!Number.isSafeInteger(timeout)||timeout<1||timeout>60000)throw fail("CREDENTIAL_FD_INVALID");
  let stream:Readable;
  try{const metadata=fstatSync(fd);
    if(metadata.isFile()){if(metadata.size>MAX_BYTES)throw fail("CREDENTIAL_INVALID");stream=createReadStream("",{fd,autoClose:true,highWaterMark:65536});}
    else if(metadata.isFIFO()||metadata.isSocket())stream=new Socket({fd,readable:true,writable:false});
    else throw fail("CREDENTIAL_FD_INVALID");
  }catch{try{closeSync(fd);}catch{}throw fail("CREDENTIAL_FD_INVALID");}
  const bytes=Buffer.alloc(MAX_BYTES+1);let offset=0;
  try{
    await new Promise<void>((resolve,reject)=>{
      let ended=false,error:Error|undefined;
      const stop=(code:string)=>{error??=fail(code);stream.destroy();};
      const abort=()=>stop("CREDENTIAL_CANCELLED");
      const timer=setTimeout(()=>stop("CREDENTIAL_TIMEOUT"),timeout);
      stream.on("data",(chunk:Buffer)=>{
        const length=Math.min(chunk.length,bytes.length-offset);chunk.copy(bytes,offset,0,length);offset+=length;chunk.fill(0);
        if(offset>MAX_BYTES)stop("CREDENTIAL_INVALID");
      });
      stream.once("end",()=>{ended=true;stream.destroy();});
      stream.once("error",()=>{error??=fail("CREDENTIAL_INVALID");stream.destroy();});
      stream.once("close",()=>{clearTimeout(timer);options.signal?.removeEventListener("abort",abort);if(error)reject(error);else if(!ended)reject(fail("CREDENTIAL_INVALID"));else resolve();});
      options.signal?.addEventListener("abort",abort,{once:true});if(options.signal?.aborted)abort();
    });
    return await EphemeralCredentials.parse(bytes.subarray(0,offset));
  }finally{bytes.fill(0);}
}

/** Resolve effect ports against this lease's actual selected snapshot, including restored originals. */
export function bindCredentialSnapshot(lease:ProviderRegistryLease,verify:(snapshot:ProviderConfigSnapshot)=>void):ProviderRegistryLease{
 const checked=<A extends unknown[],R>(method:(...args:A)=>R)=>(...args:A):R=>{verify(lease.snapshot);return method.apply(lease,args);};
 return Object.freeze({...lease,
  resolveText:checked(lease.resolveText),resolveImage:checked(lease.resolveImage),resolveVideo:checked(lease.resolveVideo),resolveVision:checked(lease.resolveVision),resolveTranscription:checked(lease.resolveTranscription),resolveSpeech:checked(lease.resolveSpeech),resolveWorkflow:checked(lease.resolveWorkflow),
  ...(lease.resolveManagedText?{resolveManagedText:checked(lease.resolveManagedText)}:{}),
  ...(lease.imageConfiguration?{imageConfiguration:checked(lease.imageConfiguration)}:{}),
  ...(lease.directVideo?{directVideo:checked(lease.directVideo)}:{}),
  retain:()=>bindCredentialSnapshot(lease.retain(),verify),
 });
}
