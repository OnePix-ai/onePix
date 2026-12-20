import { Camera, Download, Maximize, Minimize, Pause, Play, Volume2, VolumeX } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useI18n } from "../../localization/LocaleProvider.js";
import type { MessageKey } from "../../localization/catalogs.js";
import { readBlobDataUrl } from "./blob-data-url.js";
import "./video-player.css";

/** A verified constant frame rate for a clip whose timeline starts at zero. */
export interface VideoFrameRate {
  readonly numerator: number;
  readonly denominator: number;
}

export interface CapturedVideoFrame {
  readonly blob: Blob;
  readonly timestampMs: number;
  readonly timestampSource: "presented-frame" | "playhead";
  /** Zero-based index in the source clip. Missing for unverified or variable frame rates. */
  readonly frameIndex?: number;
  readonly fps?: VideoFrameRate;
  readonly width: number;
  readonly height: number;
}

export interface VideoPlayerProps {
  readonly src: string;
  readonly label: string;
  readonly poster?: string | undefined;
  readonly muted?: boolean | undefined;
  readonly className?: string | undefined;
  readonly preload?: "none" | "metadata" | "auto" | undefined;
  readonly onError?: (() => void) | undefined;
  readonly onDownload?: (() => void | Promise<void>) | undefined;
  readonly fps?: VideoFrameRate | undefined;
  readonly seams?:readonly {from:string;to:string;frame:number;start_seconds:number;end_seconds:number}[] | undefined;
  readonly onCapture?: ((frame: CapturedVideoFrame) => void | Promise<void>) | undefined;
}

const HAVE_CURRENT_FRAME = 2;

function timestamp(seconds: number): string {
  const ms = Math.round(seconds * 1000);
  const whole = Math.floor(ms / 1000);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor(whole / 60) % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${hours ? `${hours}:` : ""}${pad(minutes)}:${pad(whole % 60)}.${String(ms % 1000).padStart(3, "0")}`;
}

function frameRate(fps: VideoFrameRate | undefined): VideoFrameRate | undefined {
  return fps && Number.isSafeInteger(fps.numerator) && fps.numerator > 0 && Number.isSafeInteger(fps.denominator) && fps.denominator > 0 ? fps : undefined;
}

function defaultDownload(src: string): boolean {
  try {
    const url = new URL(src, document.baseURI);
    return url.protocol === "blob:" || ((url.protocol === "https:" || url.protocol === "http:" || url.protocol === "onepix:") && url.origin === location.origin && url.host === location.host);
  } catch { return false; }
}

function Control({label, children, action, disabled}: {label: string; children: ReactNode; action: () => void; disabled?: boolean}): React.JSX.Element {
  return <button type="button" className="video-player-icon" onClick={action} aria-label={label} title={label} disabled={disabled}>{children}</button>;
}

/** Each source owns its decode callbacks and uncommitted captures. */
export function VideoPlayer(props: VideoPlayerProps): React.JSX.Element {
  return <SourcePlayer key={props.src} {...props} />;
}

function SourcePlayer({src, label, poster, muted = false, className, preload = "metadata", onError, onDownload, fps, seams, onCapture}: VideoPlayerProps): React.JSX.Element {
  const { t, locale } = useI18n();
  const container = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const active = useRef(false);
  const stopAt=useRef<number|undefined>(undefined);
  const presented = useRef<number | undefined>(undefined);
  const pendingFrame = useRef<((time: number) => void) | undefined>(undefined);
  const [clock, setClock] = useState(0);
  const [duration, setDuration] = useState(0);
  const [hasFrame, setHasFrame] = useState(false);
  const [presentedTime, setPresentedTime] = useState<number>();
  const [playing, setPlaying] = useState(false);
  const [silent, setSilent] = useState(muted);
  const [volume, setVolume] = useState(1);
  const [speed, setSpeed] = useState(1);
  const [fullscreen, setFullscreen] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<MessageKey>();
  const rate = frameRate(fps);
  const localPlayback = src.startsWith("onepix-media://") || src.startsWith("onepix-project://");
  const copyScreenshot = localPlayback ? window.onePix?.app?.copyVideoScreenshot : undefined;
  const captureAvailable = onCapture !== undefined || copyScreenshot !== undefined;
  const watchFrames = captureAvailable || !!rate;
  const displayedIndex = rate && presentedTime !== undefined ? Math.round(presentedTime * rate.numerator / rate.denominator) : undefined;

  useEffect(() => {
    active.current = true;
    const onFullscreen = () => setFullscreen(document.fullscreenElement === container.current);
    document.addEventListener("fullscreenchange", onFullscreen);
    return () => {
      active.current = false;
      pendingFrame.current = undefined;
      document.removeEventListener("fullscreenchange", onFullscreen);
    };
  }, []);

  useEffect(() => {
    const media = video.current;
    if (!media || !watchFrames || typeof media.requestVideoFrameCallback !== "function") return;
    let stopped = false;
    let handle: number;
    const frame: VideoFrameRequestCallback = (_now, metadata) => {
      if (stopped) return;
      if (Number.isFinite(metadata.mediaTime) && metadata.mediaTime >= 0) {
        presented.current = metadata.mediaTime;
        setPresentedTime(metadata.mediaTime);
        const take = pendingFrame.current;
        pendingFrame.current = undefined;
        take?.(metadata.mediaTime);
      }
      handle = media.requestVideoFrameCallback(frame);
    };
    handle = media.requestVideoFrameCallback(frame);
    return () => { stopped = true; media.cancelVideoFrameCallback(handle); };
  }, [watchFrames]);

  function previewCut(index:number) {
    const media=video.current,cut=seams?.[index];
    if(!media||!cut)return;
    invalidateFrame();
    setMessage(undefined);
    stopAt.current=cut.end_seconds;
    media.currentTime=cut.start_seconds;
    void media.play().catch(()=>{
      stopAt.current=undefined;
      if(active.current)setMessage("videoPlayer.playFailed");
    });
  }

  function syncClock(): void {
    const media = video.current;
    if (!media) return;
    if(stopAt.current!==undefined&&media.currentTime>=stopAt.current){
      stopAt.current=undefined;
      media.pause();
    }
    setClock(Number.isFinite(media.currentTime) ? media.currentTime : 0);
    setDuration(Number.isFinite(media.duration) ? Math.max(0, media.duration) : 0);
    setHasFrame(media.readyState >= HAVE_CURRENT_FRAME && media.videoWidth > 0 && !media.seeking);
  }

  function invalidateFrame(): void {
    presented.current = undefined;
    setPresentedTime(undefined);
    setHasFrame(false);
    if (pendingFrame.current) {
      pendingFrame.current = undefined;
      setCapturing(false);
    }
  }

  function pause(): void {
    setPlaying(false);
    const take = pendingFrame.current;
    if (take && presented.current !== undefined) {
      pendingFrame.current = undefined;
      take(presented.current);
    }
    syncClock();
  }

  async function togglePlay(): Promise<void> {
    const media = video.current;
    if (!media) return;
    setMessage(undefined);
    if (!media.paused) { media.pause(); return; }
    try { await media.play(); } catch { if (active.current) setMessage("videoPlayer.playFailed"); }
  }

  async function toggleFullscreen(): Promise<void> {
    setMessage(undefined);
    try {
      if (document.fullscreenElement === container.current) await document.exitFullscreen();
      else await container.current?.requestFullscreen();
    } catch { if (active.current) setMessage("videoPlayer.fullscreenFailed"); }
  }

  async function saveVideo(): Promise<void> {
    if (!onDownload || saving) return;
    setSaving(true); setMessage(undefined);
    try { await onDownload(); } catch { if (active.current) setMessage("videoPlayer.downloadFailed"); }
    finally { if (active.current) setSaving(false); }
  }

  function capture(): void {
    const media = video.current;
    if (!media || !captureAvailable || capturing || !hasFrame || media.seeking) return;
    setCapturing(true); setMessage(undefined);
    const encodeFrame = async (time: number, timestampSource: CapturedVideoFrame["timestampSource"]) => {
      try {
        if (media.seeking || media.readyState < HAVE_CURRENT_FRAME) throw Error();
        const canvas = document.createElement("canvas");
        const width=media.videoWidth,height=media.videoHeight;
        const fontSize=Math.max(12,Math.round(width/90));
        const frameIndex=rate && timestampSource==="presented-frame" ? Math.round(time*rate.numerator/rate.denominator):undefined;
        canvas.width=width;
        canvas.height=height+fontSize*2;
        const context = canvas.getContext("2d");
        if (!context || !width || !height) throw Error();
        context.drawImage(media, 0, 0);
        context.fillStyle="#121719";
        context.fillRect(0,height,width,fontSize*2);
        context.fillStyle="#fff";
        context.font=`${fontSize}px sans-serif`;
        context.textBaseline="middle";
        const information=[timestamp(time),frameIndex===undefined?undefined:t("videoPlayer.frame",{index:frameIndex}),`${width} × ${height}`,rate?`${(rate.numerator/rate.denominator).toLocaleString(locale,{maximumFractionDigits:3})} fps`:undefined];
        context.fillText(information.filter(Boolean).join("   ·   "),fontSize,height+fontSize,width-fontSize*2);
        const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
        if (!active.current) return;
        if (!blob) throw Error();
        if (onCapture) {
          await onCapture({blob, width, height, timestampMs: Math.round(time * 1000), timestampSource,
            ...(rate ? {fps:rate} : {}), ...(frameIndex===undefined?{}:{frameIndex})});
        } else if (copyScreenshot) {
          const base64 = (await readBlobDataUrl(blob)).split(",", 2)[1];
          if (!base64) throw Error("Screenshot bytes missing");
          if (!active.current) return;
          await copyScreenshot(base64);
        }
        if (active.current) setMessage(onCapture ? "videoPlayer.captured" : "videoPlayer.copied");
      } catch { if (active.current) setMessage("videoPlayer.captureFailed"); }
      finally { if (active.current) setCapturing(false); }
    };
    if (presented.current !== undefined) {
      void encodeFrame(presented.current, "presented-frame");
    } else if (!media.paused && typeof media.requestVideoFrameCallback === "function") {
      // With no prior presentation yet, read the first frame and its PTS together.
      pendingFrame.current = time => { void encodeFrame(time, "presented-frame"); };
    } else {
      void encodeFrame(media.currentTime, "playhead");
    }
  }

  const time = presentedTime ?? clock;
  const fullscreenLabel = t(fullscreen ? "videoPlayer.exitFullscreen" : "videoPlayer.fullscreen");
  const downloadLabel = t("videoPlayer.download");
  return <div ref={container} className={["video-player", className].filter(Boolean).join(" ")}>
    <video ref={video} aria-label={label} src={src} poster={poster} muted={muted} preload={preload} playsInline disablePictureInPicture
      crossOrigin={captureAvailable ? "anonymous" : undefined} onClick={() => void togglePlay()} onLoadedMetadata={syncClock} onLoadedData={syncClock}
      onDurationChange={syncClock} onTimeUpdate={syncClock} onSeeking={invalidateFrame} onSeeked={syncClock} onEmptied={invalidateFrame}
      onPlay={() => setPlaying(true)} onPause={pause} onEnded={pause} onVolumeChange={e => { setSilent(e.currentTarget.muted); setVolume(e.currentTarget.volume); }} onRateChange={e => setSpeed(e.currentTarget.playbackRate)}
      onError={() => { invalidateFrame(); setPlaying(false); onError?.(); }} />
    <div className="video-player-controls" role="group" aria-label={t("videoPlayer.controls")}>
      <input type="range" className="video-player-seek" aria-label={t("videoPlayer.seek")} aria-valuetext={timestamp(time)} min="0" max={duration} step="any" value={Math.min(time,duration)} disabled={!duration}
        onChange={e => { const media=video.current; if(media) { const target=e.currentTarget.valueAsNumber; stopAt.current=undefined; invalidateFrame(); media.currentTime=target; setClock(target); } }} />
      <div className="video-player-actions">
        <Control label={t(playing ? "videoPlayer.pause" : "videoPlayer.play")} action={() => void togglePlay()}>{playing ? <Pause/> : <Play/>}</Control>
        <span className="video-player-clock">{timestamp(time)} / {timestamp(duration)}</span>
        {displayedIndex !== undefined && <span className="video-player-frame" title={t("videoPlayer.frameNumbering")}>{t("videoPlayer.frame",{index:displayedIndex})}</span>}
        <span className="video-player-spacer" />
        {captureAvailable && <Control label={t(onCapture ? "videoPlayer.capture" : "videoPlayer.captureClipboard")} disabled={!hasFrame || capturing} action={capture}><Camera/></Control>}
        <div className="video-player-sound">
          <Control label={t(silent ? "videoPlayer.unmute" : "videoPlayer.mute")} action={() => {
            if(video.current) video.current.muted=!video.current.muted;
          }}>{silent || volume===0 ? <VolumeX/> : <Volume2/>}</Control>
          <input type="range" className="video-player-volume" aria-label={t("videoPlayer.volume")} min={0} max={1} step={0.05} value={silent?0:volume}
            onChange={event=>{if(video.current){video.current.muted=false;video.current.volume=event.currentTarget.valueAsNumber;}}} />
        </div>
        <select className="video-player-speed" aria-label={t("videoPlayer.speed")} title={t("videoPlayer.speed")} value={speed}
          onChange={e => { const value=Number(e.currentTarget.value); if(video.current) video.current.playbackRate=value; setSpeed(value); }}>
          {[0.5,0.75,1,1.25,1.5,2].map(value=><option key={value} value={value}>{value.toLocaleString(locale)}×</option>)}
        </select>
        {onDownload ? <Control label={downloadLabel} disabled={saving} action={() => void saveVideo()}><Download/></Control> : defaultDownload(src) &&
          <a className="video-player-icon" href={src} download aria-label={downloadLabel} title={downloadLabel}><Download aria-hidden="true"/></a>}
        <Control label={fullscreenLabel} action={() => void toggleFullscreen()}>{fullscreen ? <Minimize/> : <Maximize/>}</Control>
      </div>
    </div>
    {seams?.length ? <select aria-label={t("videoPlayer.cut")} value="" disabled={!duration}
      onChange={event=>{if(event.currentTarget.value!=="")previewCut(Number(event.currentTarget.value));}}>
      <option value="" disabled>{t("videoPlayer.cut")}</option>
      {seams.map((cut,i)=><option key={i} value={i}>{cut.from} → {cut.to} · {timestamp(cut.start_seconds)}–{timestamp(cut.end_seconds)}</option>)}
    </select>:null}
    {message && <span className="video-player-status" role="status">{t(message)}</span>}
  </div>;
}
