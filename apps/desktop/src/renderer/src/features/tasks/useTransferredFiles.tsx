import {useLayoutEffect, useRef, useState} from "react";
import {RotateCcw, X} from "lucide-react";
import type {WorkspaceFileScopeV1} from "@onepix/contracts";
import type {TaskAgentFileReference} from "@onepix/domain";
import type {OnePixApi} from "../../../../preload/api.js";
import {useI18n} from "../../localization/LocaleProvider.js";
import {appendAgentFileReference} from "./task-file-reference.js";
import {isMessageImage, type DraftMessageImage} from "./MessageImages.js";

type Project = OnePixApi["project"];
type Capture = Awaited<ReturnType<NonNullable<Project["captureAttachment"]>>>;
type Failure = { file: File; directory: boolean; reason:
  Extract<Capture,{status:"rejected"}>["reason"] | "limit" | "busy" | "save" | "unavailable" };
interface Intake {
  project: Project | undefined;
  scope: WorkspaceFileScopeV1;
  session?: string;
  locked: boolean;
  images: readonly DraftMessageImage[];
  addImages: (images: DraftMessageImage[]) => void;
  references: readonly TaskAgentFileReference[];
  save?: ((next: TaskAgentFileReference[]) => Promise<boolean>) | undefined;
}

const messages = {
  attachment_unsupported:"agent.transfer.unsupported",
  attachment_too_large:"agent.transfer.tooLarge",
  attachment_external_directory:"agent.transfer.externalDirectory",
  attachment_document_failed:"agent.transfer.document",
  attachment_unreadable:"agent.transfer.unreadable",
  limit:"agent.transfer.limit",
  busy:"agent.transfer.busy",
  save:"agent.transfer.save",
  unavailable:"agent.transfer.unavailable",
} as const;

/** Store one composition revision per batch. Never apply a late result to a new project or conversation. */
export function useTransferredFiles(options: Intake) {
  const {t}=useI18n();
  const [failed,setFailed]=useState<Failure[]>([]);
  const [progress,setProgress]=useState<{index:number;count:number;name:string}>();
  const [previews,setPreviews]=useState<ReadonlyMap<string,File>>(new Map());
  const key=JSON.stringify([options.scope,options.session]);
  const generation=useRef(0);
  const pending=useRef(false);
  const latest=useRef(options);
  latest.current=options;
  useLayoutEffect(()=>{
    pending.current=false;
    setFailed([]);
    setPreviews(new Map());
    setProgress(undefined);
    return ()=>{generation.current++;};
  },[key]);
  useLayoutEffect(()=>{
    if (previews.size && [...previews.keys()].some(id=>!options.references.some(ref=>ref.id===id))) {
      setPreviews(new Map([...previews].filter(([id])=>options.references.some(ref=>ref.id===id))));
    }
  },[options.references,previews]);

  async function receive(files:readonly File[], directories:ReadonlySet<File>) {
    const {project,scope,session}=options;
    const ticket=generation.current;
    const current=()=>generation.current===ticket;
    const reject=(file:File,reason:Failure["reason"])=>{
      if(current()) setFailed(rows=>[...rows,{file,directory:directories.has(file),reason}]);
    };
    if (pending.current || options.locked) {
      files.forEach(file=>reject(file,"busy"));
      return;
    }
    const images:DraftMessageImage[]=[];
    const ordinary:File[]=[];
    for(const file of files) {
      if (!directories.has(file) && isMessageImage(file) && project?.importMessageImage) {
        if(options.images.length+images.length>=8) reject(file,"limit");
        else images.push({file});
      } else if (!options.save || !project?.captureAttachment) reject(file,"unavailable");
      else ordinary.push(file);
    }
    if(images.length) options.addImages(images);
    if(!ordinary.length || !project?.captureAttachment) return;
    pending.current=true;
    const captured=new Map<string,File>();
    let next=[...options.references];
    try {
      for(const [index,file] of ordinary.entries()) {
        if (!current()) return;
        if (next.length>=16) {reject(file,"limit");continue;}
        setProgress({index:index+1,count:ordinary.length,name:file.name});
        try {
          const result=await project.captureAttachment(scope,file,session);
          if (!current()) return;
          if (result.status==="rejected") {reject(file,result.reason);continue;}
          if (JSON.stringify(result.reference.scope)!==JSON.stringify(scope)) {reject(file,"save");continue;}
          const added=appendAgentFileReference(next,result.reference);
          if (added.length>next.length) captured.set(result.reference.id,file);
          next=added;
        } catch { reject(file,"attachment_unreadable"); }
      }
      if(!current() || captured.size===0) return;
      const active=latest.current;
      const unchanged=active.references.length===options.references.length &&
        active.references.every((ref,index)=>ref.id===options.references[index]?.id);
      if(!unchanged || active.locked || !active.save || !await active.save(next)) {
        captured.forEach(file=>reject(file,"save"));
      } else if(current()) setPreviews(previous=>new Map([...previous,...captured]));
    } catch {
      captured.forEach(file=>reject(file,"save"));
    } finally {
      if(current()){pending.current=false;setProgress(undefined);}
    }
  }

  const remove=(row:Failure)=>setFailed(rows=>rows.filter(other=>other!==row));
  return {
    onFiles:receive, previewFiles:previews, importing:!!progress, blocked:!!progress || failed.length>0,
    status: (progress || failed.length>0) && <div className="composer-transfers">
      {progress && <div role="status">{t("agent.transfer.progress",{...progress})}</div>}
      {failed.map((row,i)=><div key={i} role="alert">
        <span><bdi>{row.file.name}</bdi> · {t(messages[row.reason])}</span>
        <button type="button" className="icon-button" disabled={options.locked || !!progress}
          title={t("agent.transfer.retry",{name:row.file.name})} aria-label={t("agent.transfer.retry",{name:row.file.name})}
          onClick={()=>{remove(row);void receive([row.file],new Set(row.directory?[row.file]:[]));}}>
          <RotateCcw size={14} aria-hidden/>
        </button>
        <button type="button" className="icon-button" aria-label={t("agent.files.remove",{name:row.file.name})} onClick={()=>remove(row)}>
          <X size={14} aria-hidden/>
        </button>
      </div>)}
    </div>,
  };
}
