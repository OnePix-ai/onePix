import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { TaskSessionDetailViewV1 } from "@onepix/contracts";
import type { TaskSessionApi } from "../../../../preload/task-session-api.js";

type Events = TaskSessionDetailViewV1["conversation"];
type Earlier = { owner:string; edge:number|undefined; rows:Events; cursor:number|undefined; target?:number; height?:number };

/** Only a display buffer. Never feed paged rows back into execution, approval or retry. */
export function useEarlierConversation(api:TaskSessionApi, detail:TaskSessionDetailViewV1, timeline:HTMLDivElement|null) {
  const owner = detail.task_session_id, edge = detail.conversation_previous_cursor;
  const [earlier,setEarlier] = useState<Earlier>();
  const active = earlier?.owner===owner && earlier.edge===edge ? earlier : undefined;
  const [loading,setLoading] = useState(false);
  const [failed,setFailed] = useState(false);
  const generation = useRef(0);
  const cursor = active ? active.cursor : edge;
  const conversation = useMemo(()=>active ? [...active.rows,...detail.conversation] : detail.conversation,
    [active,detail.conversation]);
  useLayoutEffect(()=>{
    setLoading(false); setFailed(false); setEarlier(undefined);
    return ()=>{generation.current++;};
  },[owner,edge]);

  useLayoutEffect(()=>{
    if (!timeline || !active) return;
    if (active.target===undefined) {
      if (active.height) timeline.scrollTop += timeline.scrollHeight-active.height;
      return;
    }
    const row = timeline.querySelector<HTMLElement>('[data-turn-sequences~="'+active.target+'"]');
    if (!row) { setFailed(true); return; }
    row.scrollIntoView?.({block:"center"});
    row.dataset.located="true";
    const clear = ()=>{delete row.dataset.located;};
    const timer = setTimeout(clear,2400);
    return ()=>{clearTimeout(timer);clear();};
  },[active,timeline]);

  async function load(target?:number) {
    if (loading) return;
    const revision = ++generation.current;
    setLoading(true); setFailed(false);
    try {
      const pages:Events[] = [];
      let before = cursor;
      let located = target!==undefined && conversation.some(event=>event.sequence===target);
      // Search and context lookups are independent of this cursor. Only an explicit
      // jump requests the intervening pages needed for a continuous live timeline.
      while (!located && before!==undefined) {
        const page = await api.get({schema_version:1,task_session_id:owner,conversation_before_sequence:before,conversation_page_size:100});
        if (revision!==generation.current) return;
        if (page.task_session_id!==owner || page.project_id!==detail.project_id ||
            page.conversation_previous_cursor!==undefined && page.conversation_previous_cursor>=before ||
            page.conversation.some(row=>row.task_session_id!==owner || row.sequence>=before!)) throw Error("conversation_page_changed");
        pages.push(page.conversation);
        before = page.conversation_previous_cursor;
        if (target===undefined) break;
        located = page.conversation.some(row=>row.sequence===target);
        if (!located && (before===undefined || before<=target)) throw Error("conversation_target_missing");
      }
      if (target!==undefined && !located) throw Error("conversation_target_missing");
      setEarlier({owner, edge, cursor:before,rows:[...pages.reverse().flat(),...active?.rows??[]],
        ...(target===undefined ? {height:timeline?.scrollHeight??0} : {target})});
    } catch { if(revision===generation.current) setFailed(true); }
    finally { if(revision===generation.current) setLoading(false); }
  }
  return {conversation, more:cursor!==undefined, load, loading, failed};
}
