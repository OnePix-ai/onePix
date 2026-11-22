import { Image, X } from "lucide-react";
import { useEffect, useRef, useState, type ClipboardEvent } from "react";
import type { ArtifactRef, TaskMessageImage, TaskMessageImageFrame } from "@onepix/domain";
import type { CapturedVideoFrame } from "../media/VideoPlayer.js";
import type { OnePixApi } from "../../../../preload/api.js";
import { useI18n } from "../../localization/LocaleProvider.js";

export interface DraftMessageImage {
  readonly file: File;
  readonly frame?: TaskMessageImageFrame;
}

export function makeVideoFeedbackImage(
  name: string,
  frame: CapturedVideoFrame,
  source?: { artifact: ArtifactRef; documentRevision: number },
): DraftMessageImage {
  return {
    file: new File([frame.blob], `${name}.png`, {type:"image/png"}),
    frame: {
      ...(source ? { artifact: source.artifact, document_revision: source.documentRevision } : {}),
      timestamp_ms: frame.timestampMs, timestamp_source: frame.timestampSource, width: frame.width, height: frame.height,
      ...(frame.frameIndex === undefined ? {} : { frame_index: frame.frameIndex }),
      ...(frame.fps ? { fps: frame.fps.numerator / frame.fps.denominator } : {}),
    },
  };
}

const supported = new Set(["image/png", "image/jpeg", "image/webp"]);
const maxImageBytes = 9 * 1024 * 1024;

export function pasteMessageImages(event: ClipboardEvent, add: (images: DraftMessageImage[]) => void) {
  const items = Array.from(event.clipboardData.items ?? []).filter(item => item.kind === "file")
    .map(item => item.getAsFile()).filter((file): file is File => file !== null);
  const files = (items.length ? items : Array.from(event.clipboardData.files ?? []))
    .filter(file => file.size > 0 && file.size <= maxImageBytes && supported.has(file.type));
  if (!files.length) return;
  event.preventDefault();
  add(files.map(file => ({file})));
}

function readImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(Error("message_image_read_failed"));
    reader.onerror = reader.onabort = () => reject(Error("message_image_read_failed"));
    reader.readAsDataURL(file);
  });
}

export function uploadMessageImages(project: OnePixApi["project"] | undefined, session: string, images: readonly DraftMessageImage[]): Promise<TaskMessageImage[]> {
  if (images.length && !project?.importMessageImage) throw Error("message_image_upload_unavailable");
  return Promise.all(images.map(async ({file, frame}) => {
    if (!supported.has(file.type) || file.size === 0 || file.size > maxImageBytes) throw Error("message_image_invalid");
    const media_type = file.type as TaskMessageImage["media_type"];
    const reference = await project!.importMessageImage!(session, media_type, (await readImage(file)).split(",", 2)[1]!, file.name);
    return {reference,media_type,...(frame?{frame}:{})};
  }));
}

function ImagePreview({name, load, onClose}: {name:string;load:()=>Promise<string>;onClose:()=>void}) {
  const {t}=useI18n();
  const ref=useRef<HTMLDialogElement>(null);
  const [src,setSrc]=useState<string>();
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    const dialog=ref.current!;
    dialog.showModal();
    let active=true;
    void load().then(url=>{if(active)setSrc(url);},()=>{if(active)setFailed(true);});
    return ()=>{active=false;dialog.close();};
  },[load]);
  return <dialog ref={ref} className="message-image-preview" aria-label={name} onCancel={event=>{event.preventDefault();onClose();}}>
    <div className="task-card-header"><strong>{name}</strong><button type="button" className="icon-button" aria-label={t("agent.images.close")} onClick={onClose}><X size={16}/></button></div>
    {src&&!failed?<img src={src} alt={name} onError={()=>setFailed(true)}/>:<p role="status">{t(failed?"agent.images.unavailable":"agent.images.loading")}</p>}
  </dialog>;
}

export function DraftImageTray({items,disabled,onRemove}:{items:readonly DraftMessageImage[];disabled:boolean;onRemove:(index:number)=>void}) {
  const {t}=useI18n();
  const [preview,setPreview]=useState<{name:string;load:()=>Promise<string>}>();
  if(!items.length)return null;
  return <><div className="agent-composer-attachments agent-message-images" role="group" aria-label={t("agent.images.attachments")}>
    {items.map(({file},index)=><span className="agent-skill-tag agent-composer-attachment" data-kind="image" key={`${index}:${file.name}`} title={file.name}>
      <Image aria-hidden="true" size={12}/><button type="button" className="agent-image-name" aria-label={t("agent.images.preview",{name:file.name})} onClick={()=>setPreview({name:file.name,load:()=>readImage(file)})}>{file.name}</button>
      <button className="icon-button" type="button" disabled={disabled} aria-label={t("agent.files.remove",{name:file.name})} onClick={()=>onRemove(index)}><X size={12}/></button>
    </span>)}
  </div>{preview&&<ImagePreview {...preview} onClose={()=>setPreview(undefined)}/>}</>;
}

function MessageImageThumbnail({item,session,project,onPreview}:{
  item:TaskMessageImage;
  session:string;
  project:OnePixApi["project"]|undefined;
  onPreview:(name:string,load:()=>Promise<string>)=>void;
}) {
  const {t}=useI18n(),{reference,frame}=item;
  const ref=useRef<HTMLButtonElement>(null);
  const [src,setSrc]=useState<string>();
  const request=useRef<Promise<string>|undefined>(undefined);
  const load=()=>{
    if(!project?.previewMessageImage)return Promise.reject(Error("message_image_preview_unavailable"));
    return request.current??=project.previewMessageImage(session,reference).then(result=>
      `data:${result.media_type};base64,${result.base64}`
    ).catch(error=>{request.current=undefined;throw error;});
  };
  useEffect(()=>{
    let active=true;
    const thumbnail=()=>{void load().then(url=>{if(active)setSrc(url);},()=>{});};
    const observer=typeof IntersectionObserver==="undefined" ? undefined : new IntersectionObserver(entries=>{
      if(!entries.some(entry=>entry.isIntersecting))return;
      observer?.disconnect();
      thumbnail();
    });
    if(observer&&ref.current)observer.observe(ref.current);
    else thumbnail();
    return ()=>{active=false;observer?.disconnect();};
  },[project,session,reference.id,reference.digest]);
  return <button ref={ref} type="button" className="sent-message-image" title={reference.display_name}
    aria-label={t("agent.images.preview",{name:reference.display_name})} onClick={()=>onPreview(reference.display_name,load)}>
    {src?<img src={src} alt={reference.display_name} onError={()=>setSrc(undefined)}/>:<Image aria-hidden="true" size={20}/>}
    <span>{reference.display_name}</span>{frame&&<small>{(frame.timestamp_ms/1000).toFixed(3)}s</small>}
  </button>;
}

export function SentMessageImages({items,session,project}:{items:readonly TaskMessageImage[];session:string;project:OnePixApi["project"]|undefined}) {
  const [preview,setPreview]=useState<{name:string;load:()=>Promise<string>}>();
  return <><div className="sent-message-images">{items.map(item=>
    <MessageImageThumbnail key={`${session}:${item.reference.id}:${item.reference.digest}`} item={item} session={session} project={project}
      onPreview={(name,load)=>setPreview({name,load})}/>
  )}</div>{preview&&<ImagePreview {...preview} onClose={()=>setPreview(undefined)}/>}</>;
}
