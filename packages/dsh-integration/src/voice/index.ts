import { Context } from "@deepseek-ai/cordis";
import SpeechToText from "@deepseek-ai/dsh-experimental-speech-to-text";
import * as SenseVoice from "@deepseek-ai/dsh-experimental-speech-to-text-sensevoice";
import LocalSubprocessRuntime from "@deepseek-ai/dsh-subprocess-local";

// This independent entry runs only after a deliberate dictation request.
// There is no account, remote provider or automatic fallback in this host.
export async function openDictation(dataRoot:string) {
  const ctx = new Context();
  const lifetime = new AbortController();
  try {
    await ctx.plugin(LocalSubprocessRuntime);
    await ctx.plugin(SpeechToText,{defaultProvider:"sensevoice-local"});
    await ctx.plugin(SenseVoice,{dataRoot,maxAudioBytes:1_920_044});
    const service = ctx.speechToText;
    const provider = service.listProviders()[0];
    if (!provider || provider.id !== "sensevoice-local") throw Error("voice_provider_unavailable");
    function status() {
      switch (service.snapshot().providers[0]?.preparation.phase) {
        case "ready": case "standby": return "ready" as const;
        case "unprepared": case "cancelled": return "unprepared" as const;
        case "failed": case "unavailable": case undefined: return "failed" as const;
        default: return "preparing" as const;
      }
    }
    return {
      status,
      async prepare(){
        // Activation starts an asynchronous cache inspection. Preparing during
        // that job only joins it and would otherwise miss the download.
        while(service.snapshot().providers[0]?.preparation.phase === "checking") {
          lifetime.signal.throwIfAborted();
          await new Promise(resolve=>setTimeout(resolve,50));
        }
        if(status()==="ready")return;
        service.prepare(provider.id);
        await new Promise<void>(resolve=>setImmediate(resolve));
      },
      cancel:()=>service.cancelPreparation(provider.id),
      async transcribe(audio:Uint8Array) {
        const spec = service.resolve({audio,providerId:provider.id,language:"auto"});
        return (await service.transcribe(spec,lifetime.signal)).text;
      },
      async close(){ lifetime.abort(); await ctx.fiber.dispose(); },
    };
  } catch(error) {await ctx.fiber.dispose(); throw error;}
}
