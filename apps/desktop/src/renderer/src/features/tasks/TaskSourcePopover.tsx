import {useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode} from "react";
import {createPortal} from "react-dom";
import {X} from "lucide-react";
import {useI18n} from "../../localization/LocaleProvider.js";
import {useAttachmentMenu, type ComposerSource} from "./ComposerPopover.js";

/** Shared viewport-bound surface for task resource and project-source choices. */
export function TaskSourcePopover({triggerLabel,label,icon,disabled=false,onOpen,onClose,children,popupClassName,sourceKind}:{
  triggerLabel:string;label:string;icon:ReactNode;disabled?:boolean;onOpen?:()=>void;onClose?:()=>void;
  children:ReactNode | ((close:()=>void)=>ReactNode);popupClassName?:string;sourceKind?:ComposerSource | undefined;
}):React.JSX.Element {
  const {t}=useI18n(),id=useId();
  const [open,setOpen]=useState(false);
  const [layout,setLayout]=useState<{left:number;top:number;width:number;maxHeight:number}>();
  const trigger=useRef<HTMLButtonElement>(null),popup=useRef<HTMLDivElement>(null);
  const menu=useAttachmentMenu();
  const anchor=menu?.anchor??trigger;
  const show = () => { menu?.setOpen(false); setOpen(true); onOpen?.(); };
  useLayoutEffect(() => {
    const requests = menu?.sourceRequest?.current;
    if (!sourceKind || !requests || disabled) return;
    requests[sourceKind] = show;
    return () => { delete requests[sourceKind]; };
  });
  const close=useCallback((restoreFocus:boolean)=>{
    setOpen(false);
    setLayout(undefined);
    if(restoreFocus)anchor.current?.focus({preventScroll:true});
    if(!disabled)onClose?.();
  },[disabled,onClose,anchor]);
  useLayoutEffect(()=>{
    if(!open)return;
    const update=()=>{
      if(!anchor.current||!popup.current)return;
      const margin=16,gap=8,maximumHeight=420,rect=anchor.current.getBoundingClientRect();
      const width=Math.min(360,Math.max(0,window.innerWidth-margin*2));
      const left=Math.min(Math.max(margin,window.innerWidth-margin-width),Math.max(margin,rect.right-width));
      const above=Math.max(0,rect.top-gap-margin),below=Math.max(0,window.innerHeight-rect.bottom-gap-margin);
      const natural=Math.min(maximumHeight,popup.current.scrollHeight);
      const opensAbove=above>=Math.min(natural,160)||above>=below;
      const maxHeight=Math.min(maximumHeight,opensAbove?above:below),height=Math.min(natural,maxHeight);
      setLayout({left,top:opensAbove?rect.top-gap-height:rect.bottom+gap,width,maxHeight});
    };
    update();window.addEventListener("resize",update);window.addEventListener("scroll",update,true);
    const observer=typeof ResizeObserver==="undefined"?undefined:new ResizeObserver(update);
    observer?.observe(popup.current!);
    return()=>{observer?.disconnect();window.removeEventListener("resize",update);window.removeEventListener("scroll",update,true);};
  },[open,children,anchor]);
  useLayoutEffect(()=>{if(open)popup.current?.querySelector<HTMLElement>("button")?.focus({preventScroll:true});},[open]);
  useEffect(()=>{
    if(!open)return;
    const escape=(event:KeyboardEvent)=>{if(event.key==="Escape"){event.preventDefault();close(true);}};
    document.addEventListener("keydown",escape);return()=>document.removeEventListener("keydown",escape);
  },[open,close]);
  useEffect(()=>{if(disabled&&open)close(false);},[disabled,open,close]);
  return <>
    <button aria-label={triggerLabel} aria-controls={id} aria-expanded={open} aria-haspopup="dialog" className="agent-attachment-button" disabled={disabled} ref={trigger} title={triggerLabel} type="button" onClick={()=>open ? close(false) : show()}>{icon}{triggerLabel}</button>
    {open?createPortal(<div className="agent-skill-picker__backdrop" onPointerDown={event=>{if(event.target===event.currentTarget)close(true);}}>
      <div aria-label={label} className={["agent-skill-picker__popup",popupClassName].filter(Boolean).join(" ")} id={id} ref={popup} role="dialog" style={layout??{visibility:"hidden"}}>
        <div className="agent-skill-picker__heading"><strong>{label}</strong><button aria-label={t("common.close")} className="icon-button" type="button" onClick={()=>close(true)}><X aria-hidden="true" size={14}/></button></div>
        {typeof children === "function" ? children(() => close(true)) : children}
      </div>
    </div>,document.body):null}
  </>;
}
