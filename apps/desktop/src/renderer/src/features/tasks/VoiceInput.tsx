import { LoaderCircle, Mic, Square } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { useI18n } from "../../localization/LocaleProvider.js";

type Phase = "idle"|"voiceReady"|"checking"|"setup"|"recording"|"transcribing"|"voiceDenied"|"voiceEmpty"|"voiceError";
type Capture = {recorder:MediaRecorder; timer:number; release():void};

/** Format accepted by DSH's WAV validator. Keep the PCM and encoded data in memory only. */
export function voiceWave(samples:Float32Array):string {
  if (samples.length < 1 || samples.length > 960000) throw Error("voice_length");
  const bytes = new Uint8Array(44 + samples.length*2);
  const view = new DataView(bytes.buffer);
  const tag = (at:number,text:string)=>bytes.set(new TextEncoder().encode(text),at);
  tag(0,"RIFF"); view.setUint32(4,bytes.length-8,true); tag(8,"WAVEfmt ");
  view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);
  view.setUint32(24,16000,true);view.setUint32(28,32000,true);
  view.setUint16(32,2,true);view.setUint16(34,16,true);
  tag(36,"data");view.setUint32(40,samples.length*2,true);
  samples.forEach((v,i)=>view.setInt16(44+2*i,Math.round(Math.max(-1,Math.min(1,v))*32767),true));
  let binary="";
  for(let start=0;start<bytes.length;start+=16384)binary+=String.fromCharCode(...bytes.subarray(start,start+16384));
  return btoa(binary);
}

async function pcm(recording:Blob) {
  const decoder = new OfflineAudioContext(1,1,16000);
  const data = await decoder.decodeAudioData(await recording.arrayBuffer());
  // A microphone may be stereo even when a mono constraint was requested.
  const merged = new Float32Array(Math.min(data.length,960000));
  for(let c=0;c<data.numberOfChannels;c++){
    const samples=data.getChannelData(c);
    for(let i=0;i<merged.length;i++)merged[i]=merged[i]! + samples[i]! / data.numberOfChannels;
  }
  return voiceWave(merged);
}

export function VoiceInput({append,onBusy}:{append:(text:string)=>void;onBusy:(busy:boolean)=>void}) {
  const {t}=useI18n();
  const [phase,setPhase]=useState<Phase>("idle");
  const recording=useRef<Capture|undefined>(undefined);
  const generation=useRef(0);
  const pending=useRef<number|undefined>(undefined);
  const accept=useRef(append);
  useLayoutEffect(()=>{accept.current=append;},[append]);
  useLayoutEffect(()=>()=> {
    generation.current++;
    window.clearTimeout(pending.current);
    recording.current?.release();
    recording.current=undefined;
    onBusy(false);
  },[onBusy]);

  function change(value:Phase){
    setPhase(value);
    onBusy(["checking","setup","recording","transcribing"].includes(value));
  }
  async function start(prepare=false,installing=prepare){
    const epoch=++generation.current;
    const current=()=>generation.current===epoch;
    change("checking");
    try{
      const request=window.onePix.settings.voiceInput;
      if(!request)throw Error("voice_missing");
      const result=await request({action:prepare?"prepare":"status"});
      if(!current())return;
      if(result.status==="preparing"){
        pending.current=window.setTimeout(()=>void start(false,installing),650);
        return;
      }
      if(!installing && (result.status==="unprepared" || result.status==="failed")){change("setup");return;}
      if(result.status!=="ready"){change("voiceError");return;}
      if(installing){change("voiceReady");return;}
      let stream:MediaStream;
      try{stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1},video:false});}
      catch{if(current())change("voiceDenied");return;}
      const releaseTracks=()=>stream.getTracks().forEach(track=>track.stop());
      if(!current()){releaseTracks();return;}
      try{
        const recorder=new MediaRecorder(stream);
        const chunks:Blob[]=[];
        const stop=()=>{if(recorder.state!=="inactive")recorder.stop();releaseTracks();};
        const timer=window.setTimeout(stop,59500);
        const release=()=>{window.clearTimeout(timer);stop();};
        recording.current={recorder,timer,release};
        recorder.ondataavailable=({data})=>{if(current() && data.size)chunks.push(data);};
        recorder.onerror=()=>{
          if(current()){generation.current++;change("voiceError");}
          release();
        };
        recorder.onstop=async()=>{
          window.clearTimeout(timer);
          releaseTracks();
          if(!current())return;
          recording.current=undefined;
          change("transcribing");
          try{
            const audio=await pcm(new Blob(chunks,{type:recorder.mimeType}));
            if(!current())return;
            const response=await request({action:"transcribe",audio});
            if(!current())return;
            if(response.status!=="ready"){change("voiceError");return;}
            const text=response.text?.trim();
            if(text)accept.current(text);
            change(text?"idle":"voiceEmpty");
          }catch{if(current())change("voiceError");}
        };
        recorder.start();
        change("recording");
      }catch(error){releaseTracks();window.clearTimeout(recording.current?.timer);throw error;}
    } catch {if(current())change("voiceError");}
  }
  const live=phase==="recording";
  const waiting=phase==="checking" || phase==="transcribing";
  const caption=t(live?"conversation.voiceStop":"conversation.voiceInput");
  function cancel(){
    generation.current++;
    window.clearTimeout(pending.current);
    if(phase==="checking")void window.onePix.settings.voiceInput?.({action:"cancel"}).catch(()=>{});
    change("idle");
  }
  return <>
    {phase!=="idle" && <div className="voice-notice" role="status">
      <span>{phase==="setup"?t("conversation.voicePrompt"):phase==="checking"?t("conversation.voicePreparing"):
        phase==="recording"?t("conversation.voiceRecording"):phase==="transcribing"?t("conversation.voiceBusy"):
        t(`conversation.${phase}`)}</span>
      {phase==="setup" && <button type="button" onClick={()=>void start(true)}>{t("conversation.voiceDownload")}</button>}
      {!live && <button type="button" onClick={cancel}>{t("conversation.voiceCancel")}</button>}
    </div>}
    <button type="button" aria-label={caption} title={caption} aria-pressed={live}
      className="icon-button voice-input" disabled={waiting || phase==="setup"}
      onClick={()=>live?recording.current?.release():void start()}>
      {live?<Square size={15} fill="currentColor"/>:waiting?<LoaderCircle className="spin" size={17}/>:<Mic size={18}/>}
    </button>
  </>;
}
