import { z } from "zod";
/** Fixed trusted programs run only in a private isolated world; no model code. */
export const creatorPageActionSchema=z.discriminatedUnion("type",[
 z.object({type:z.literal("check")}).strict(),
 z.object({type:z.literal("target"),element_id:z.string().regex(/^element_[1-9][0-9]{0,2}$/u),purpose:z.literal("download").optional()}).strict(),
 z.object({type:z.literal("click"),target:z.discriminatedUnion("kind",[z.object({kind:z.literal("element"),element_id:z.string().regex(/^element_[1-9][0-9]{0,2}$/u)}).strict(),z.object({kind:z.literal("point"),x:z.number().nonnegative().max(16384),y:z.number().nonnegative().max(16384)}).strict()])}).strict(),
 z.object({type:z.literal("fill"),element_id:z.string().regex(/^element_[1-9][0-9]{0,2}$/u),value:z.string().max(4096)}).strict(),
 z.object({type:z.literal("select"),element_id:z.string().regex(/^element_[1-9][0-9]{0,2}$/u),value:z.string().max(1024)}).strict(),
 z.object({type:z.literal("scroll"),delta_y:z.number().int().min(-10000).max(10000)}).strict(),
]);
export type CreatorPageAction=z.infer<typeof creatorPageActionSchema>;
export const creatorPageActionFailureSchema=z.enum(["research_page_unavailable","research_stale_observation","research_stale_element","research_stale_viewport","research_action_not_authorized","research_page_action_failed"]);
export class CreatorPageActionError extends Error {
 constructor(readonly reason:z.infer<typeof creatorPageActionFailureSchema>){super(reason);}
}
const helpers=`
 const key="__onePixResearchObservation";
 const visible=e=>!!e&&e.isConnected&&!e.disabled&&e.getAttribute("aria-hidden")!=="true"&&e.getClientRects().length>0&&getComputedStyle(e).visibility!=="hidden"&&getComputedStyle(e).display!=="none";
 const name=e=>(e.innerText||e.getAttribute("aria-label")||e.getAttribute("alt")||e.getAttribute("placeholder")||"").slice(0,160);
 const safeHref=value=>{try{const u=new URL(value,location.href);return u.protocol==="https:"&&!u.username&&!u.password&&!u.hash&&(!u.port||u.port==="443")&&u.toString()===value&&value.length<=2048&&!/(?:delete|remove|purchase|checkout|buy|pay|send|publish|post|upload|logout|signout|unsubscribe)/i.test(u.pathname+u.search);}catch{return false;}};
 // Only the static WordPress uploads directory is exempt from the upload
 // action term; loading an image never authorizes replaying action URLs.
 const safeResourceHref=value=>{try{const u=new URL(value),path=decodeURIComponent(u.pathname),actionPath=path.startsWith("/wp-content/uploads/")?path.slice("/wp-content/uploads".length):path;return u.protocol==="https:"&&!u.username&&!u.password&&!u.hash&&(!u.port||u.port==="443")&&u.toString()===value&&value.length<=2048&&!/(?:delete|remove|purchase|checkout|buy|pay|send|publish|post|upload|logout|signout|unsubscribe)/i.test(actionPath+decodeURIComponent(u.search))&&![...u.searchParams.keys()].some(key=>/(?:token|secret|password|credential|signature|authorization|^(?:auth|key|api[_-]?key|session(?:id)?|sid|sig)$)/i.test(key));}catch{return false;}};
 const searchForm=e=>{const form=e.closest("form");return !!form&&(form.getAttribute("method")||"get").toLowerCase()==="get"&&safeHref(form.action||location.href)&&(form.getAttribute("role")==="search"||!!form.querySelector('input[type="search"],input[name="q"],input[name="query"],input[name="search"]'));};
 const describe=e=>{
  const tag=e.tagName.toLowerCase(),role=e.getAttribute("role"),type=(e.getAttribute("type")||"").toLowerCase();
  if(tag==="a"&&safeHref(e.href))return {role:"link",research_action:"navigate",href:e.href};
  if(tag==="img"&&e.complete&&e.naturalWidth>0&&safeResourceHref(e.currentSrc))return {role:"link",research_action:"navigate",href:e.currentSrc};
  if(tag==="input"&&["search","text",""] .includes(type)&&searchForm(e)&&!/pass|email|user|card|token|address|phone/i.test(e.name||e.autocomplete||""))return {role:"search",research_action:"search"};
  if(tag==="select"&&searchForm(e))return {role:"select",research_action:"filter"};
  if(tag==="canvas")return {role:"canvas",research_action:"inspect_local"};
  if(role==="tab"){
   if(tag==="button"&&!e.form&&!e.closest("form")&&["true","false"].includes(e.getAttribute("aria-selected"))&&e.getAttribute("aria-controls")&&document.getElementById(e.getAttribute("aria-controls"))?.getAttribute("role")==="tabpanel")return {role:"button",research_action:"expand"};
   return {role:"other",research_action:"human_only"};
  }
  if(tag==="button"||role==="button"||tag==="input"&&type==="submit"){
   if(searchForm(e)&&(tag!=="button"||!type||type==="submit"))return {role:"button",research_action:"search"};
   if(e.hasAttribute("aria-expanded")&&e.getAttribute("aria-controls")&&document.getElementById(e.getAttribute("aria-controls"))&&!e.closest("form"))return {role:"button",research_action:"expand"};
  }
  return {role:"other",research_action:"human_only"};
 };
 const viewport=()=>({width:innerWidth,height:innerHeight,device_scale_factor:devicePixelRatio,scroll_x:scrollX,scroll_y:scrollY,url:location.href});
`;
export const CREATOR_OBSERVE_SCRIPT=`(()=>{
 ${helpers}
 const previous=globalThis[key];previous?.observer?.disconnect();previous?.cleanup?.();
 const state={valid:true,elements:[],view:viewport()};
 const invalidate=()=>{state.valid=false;};
 state.observer=new MutationObserver(invalidate);state.observer.observe(document,{subtree:true,childList:true,attributes:true,characterData:true});
 addEventListener("resize",invalidate);addEventListener("scroll",invalidate,true);
 state.cleanup=()=>{removeEventListener("resize",invalidate);removeEventListener("scroll",invalidate,true);};
 const elements=[];
 for(const e of document.querySelectorAll('a[href],img,button,input,select,canvas,[role="button"],[role="tab"]')){
  if(!visible(e))continue;if(elements.length===256)break;
  const description=describe(e);const item={element_id:"element_"+(elements.length+1),name:name(e),...description};elements.push(item);state.elements.push({element:e,item});
 }
 globalThis[key]=state;
 const requires_user_action=!![...document.querySelectorAll('input[type="password"],input[autocomplete="current-password"],iframe[src*="captcha"]')].find(visible);
 const links=[...document.querySelectorAll('a[href]')].filter(visible).slice(0,512).map(e=>({href:e.href,text:name(e)}));
 return {canonical_url:location.href,title:document.title||"",text:(document.body?.innerText||"").slice(0,200000),links,elements,requires_user_action,viewport:{width:innerWidth,height:innerHeight,device_scale_factor:devicePixelRatio}};
})()`;
export function creatorActionScript(raw:CreatorPageAction):string{
 const action=creatorPageActionSchema.parse(raw);
 return `(()=>{${helpers}
 const action=${JSON.stringify(action)};
 const state=globalThis[key];
 // Reading an unchanged download URL is independent of unrelated DOM updates.
 // All interactions still need the complete original observation to be valid.
 const downloadTarget=action.type==="target"&&action.purpose==="download";
 if(!state||!state.valid&&!downloadTarget||JSON.stringify(state.view)!==JSON.stringify(viewport()))throw Error("research_stale_observation");
 if(action.type==="check")return {status:"valid"};
 let selected,hitCanvas=false;
 if(action.type==="click"&&action.target.kind==="point"){
  const hit=document.elementFromPoint(Math.round(action.target.x),Math.round(action.target.y));
  hitCanvas=hit?.tagName?.toLowerCase()==="canvas";
  selected=state.elements.find(item=>item.element===hit)||state.elements.find(item=>item.element.contains(hit));
 }else if(action.type!=="scroll")selected=state.elements.find(item=>item.item.element_id===(action.element_id||action.target?.element_id));
 if(action.type!=="scroll"&&(!selected||!visible(selected.element)||JSON.stringify(describe(selected.element))!==JSON.stringify((({element_id,name,...rest})=>rest)(selected.item))))throw Error("research_stale_element");
 if(action.type==="target"){
  if(selected.element.tagName.toLowerCase()==="img"&&action.purpose!=="download")throw Error("research_action_not_authorized");
  return selected.item;
 }
 if(selected?.element.tagName.toLowerCase()==="img")return {status:"human_required"};
 if(action.type==="click"&&action.target.kind==="point"){
  if(action.target.x>=innerWidth||action.target.y>=innerHeight)throw Error("research_stale_viewport");
  if(selected.item.research_action==="human_only"&&!hitCanvas)return {status:"human_required"};
  state.valid=false;
  return {status:"coordinate",point:{x:Math.round(action.target.x),y:Math.round(action.target.y)},local_only:hitCanvas||selected.item.research_action==="inspect_local"};
 }
 if(selected?.item.research_action==="inspect_local")return {status:"human_required"};
 if(selected?.item.research_action==="human_only")return {status:"human_required"};
 if(action.type==="fill"&&selected.item.research_action!=="search"||action.type==="select"&&selected.item.research_action!=="filter")throw Error("research_action_not_authorized");
 state.valid=false;
 if(action.type==="scroll")scrollBy(0,action.delta_y);
 else if(action.type==="fill"||action.type==="select"){
  selected.element.value=action.value;
  selected.element.dispatchEvent(new Event("input",{bubbles:true}));selected.element.dispatchEvent(new Event("change",{bubbles:true}));
 }else if(selected.item.role==="link")return {status:"navigate",url:selected.item.href};
 else selected.element.click();
 return {status:"performed"};
})()`;
}
