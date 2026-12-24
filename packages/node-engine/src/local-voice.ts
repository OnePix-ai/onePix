import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { voiceRequestSchema, voiceResponseSchema, type VoiceRequest, type VoiceResponse } from "@onepix/contracts/settings";

type Pending = { resolve(result: VoiceResponse): void; reject(error: Error): void };

/** Both paths belong to the installation host, never to an IPC payload. */
export function createLocalVoice(runtimeRoot:string, cacheRoot:string) {
  let current: Worker | undefined;
  let closing: Promise<void> | undefined;
  let nextId = 0;
  const pending = new Map<number, Pending>();

  function disconnected(worker: Worker) {
    if (current !== worker) return;
    current = undefined;
    for (const call of pending.values()) call.reject(Error("voice_host_disconnected"));
    pending.clear();
  }

  function open() {
    const worker = new Worker(join(runtimeRoot,"lib","host.js"), {
      workerData: join(cacheRoot,"sensevoice"), execArgv: [],
    });
    worker.on("message", (message: {id:number; value?:unknown; failed?:boolean}) => {
      if (current !== worker) return;
      const call = pending.get(message?.id);
      if (!call) return;
      pending.delete(message.id);
      const result = voiceResponseSchema.safeParse(message.value);
      if (message.failed || !result.success) call.reject(Error("voice_request_failed"));
      else call.resolve(result.data);
    });
    worker.once("error", () => disconnected(worker));
    worker.once("exit", () => disconnected(worker));
    worker.once("messageerror", () => { disconnected(worker); void worker.terminate(); });
    return worker;
  }

  function send(worker: Worker, action: VoiceRequest["action"] | "close", audio?: Uint8Array) {
    const id = ++nextId;
    return new Promise<VoiceResponse>((resolve,reject) => {
      pending.set(id,{resolve,reject});
      try { worker.postMessage({id,action,audio}); }
      catch { pending.delete(id); reject(Error("voice_host_disconnected")); }
    });
  }

  async function shutdown(worker: Worker | undefined) {
    if (!worker) return;
    const timer = setTimeout(() => disconnected(worker), 10_000);
    try {
      await send(worker,"close");
    } finally {
      clearTimeout(timer);
      disconnected(worker);
      await worker.terminate();
    }
  }
  return {
    async request(raw:VoiceRequest):Promise<VoiceResponse>{
      const input=voiceRequestSchema.parse(raw);
      if (closing) return {status:"disabled"};
      let audio: Buffer | undefined;
      if(input.action==="transcribe"){
        audio=Buffer.from(input.audio,"base64");
        if(audio.length>1_920_044 || audio.toString("base64")!==input.audio)throw Error("voice_audio_invalid");
      }
      return send(current ??= open(),input.action,audio);
    },
    close(){return closing ??= shutdown(current);}
  };
}
