import {Context} from "@deepseek-ai/cordis";
import {ToolCallId} from "@deepseek-ai/dsh-llm";
import {SESSION_FORMAT_VERSION, SessionId, SessionSeq, type SessionHeader} from "@deepseek-ai/dsh-session";
import {
  compileSessionTextFilter, filterSessionEventDocuments, filterSessionResults, SessionQueryEngine,
  type SessionSearchExecContext, type SessionSearchHit, type SessionSearchRequest, type SessionTitleObservationResult,
} from "@deepseek-ai/dsh-session-query";
import * as SessionTools from "@deepseek-ai/dsh-tool-session-query";
import {registerHostServices} from "./host-services.js";

export interface HistorySession {
  id: string;
  workspace: string;
  created: number;
  title: string;
  events: {seq:number; role:"user"|"assistant"; text:string; time:number}[];
}

/** Use the same literal matching rules for user-selected history and the search tool. */
export function sessionTextLocator(query: string): (text: string) => number {
  const pattern = compileSessionTextFilter(query);
  return text => text.search(pattern);
}

/** DSH owns the literal filter, workspace checks and presentation. The caller
 * supplies a bounded projection. No profile, filesystem or persistence plugin
 * is mounted, and no arbitrary DSH tool name can be dispatched. */
export async function searchSessions(input: {
  session:string; workspace:string; query:string; limit:number; signal:AbortSignal;
  history(signal:AbortSignal): AsyncIterable<HistorySession>;
}):Promise<string> {
  input.signal.throwIfAborted();
  const host = new Context();
  const cwd = "/onepix/" + encodeURIComponent(input.workspace);
  const titles = new Map<SessionId,{header:SessionHeader; title:string}>();
  class WorkspaceHistory extends SessionQueryEngine {
    static override inject = SessionQueryEngine.inject;
    override async searchEvents(): Promise<never> { throw Error("session_event_search_unavailable"); }
    override async searchSessions(request:SessionSearchRequest, exec?:SessionSearchExecContext) {
      const signal = exec?.signal ?? input.signal;
      const literal = compileSessionTextFilter(request.query);
      const items:SessionSearchHit[] = [];
      for await (const source of input.history(signal)) {
        signal.throwIfAborted();
        if (source.workspace !== input.workspace || source.id === input.session) continue;
        const header:SessionHeader = {id:SessionId(source.id),cwd,createdAt:source.created,isSeeded:false,version:SESSION_FORMAT_VERSION};
        const record = {header,live:false,persisted:true};
        if (!filterSessionResults([record],request.sessionFilters).length) continue;
        const docs = source.events.map(event=>({
          type:event.role === "user" ? "user/message" as const : "assistant/message" as const, sessionId:header.id,
          seq:SessionSeq(event.seq), time:event.time, surface:"current" as const, text:event.text,
        }));
        const match = filterSessionEventDocuments(docs,[...(request.eventFilters ?? []),{kind:"text",text:request.query}]).at(-1);
        if (!match) continue;
        const {text,...event} = match;
        const start = Math.max(0,text.search(literal) - 100);
        const snippet = text.slice(start,start+480);
        items.push({...record,bestMatch:{...event,snippet}});
        titles.set(header.id,{header,title:source.title});
        if (items.length >= input.limit) break;
      }
      return {items};
    }
    override async readTitleSnapshots(ids: readonly SessionId[],signal?:AbortSignal):Promise<SessionTitleObservationResult[]> {
      signal?.throwIfAborted();
      return ids.map(sessionId=>{
        const result=titles.get(sessionId);
        if (!result) throw Error("session_title_unauthorized");
        return {sessionId,status:"fulfilled",value:{session:result.header,title:{
          title:result.title,source:{kind:"fallback"},messageSeqs:[],eventSeq:SessionSeq(0),updatedAt:result.header.createdAt,
        }}};
      });
    }
  }
  try {
    await registerHostServices(host);
    await host.plugin(WorkspaceHistory);
    await host.plugin(SessionTools,{maxSearchResults:input.limit});
    const {agent} = await host.agents.create({sessionId:SessionId(input.session),meta:{cwd},
      agentOptions:{provider:"onepix",model:"history"}});
    const {results} = await host.tools.execute({agent,signal:input.signal,calls:[
      {type:"tool-call",id:ToolCallId("history"),name:"session_search",arguments:JSON.stringify({query:input.query})},
    ]});
    input.signal.throwIfAborted();
    const result=results[0]?.result;
    if (!result || result.isError || typeof result.value !== "string") throw Error("session_search_failed");
    return result.value;
  } finally {
    await host.fiber.dispose();
  }
}

/** Return attributable current user messages only, without text normalization
 * or assistant/tool messages. The host supplies a verified session projection. */
export function markedUserMessages(session:string,events:HistorySession["events"],markers:readonly string[]) {
  const documents=events.map(event=>({
    type:event.role==="user"?"user/message" as const:"assistant/message" as const,
    sessionId:SessionId(session),seq:SessionSeq(event.seq),time:event.time,surface:"current" as const,text:event.text,
  }));
  const matches=new Set(markers.flatMap(text=>filterSessionEventDocuments(documents,[
    {kind:"type",values:["user/message"]},{kind:"surface",values:["current"]},{kind:"text",text},
  ])));
  return documents.filter(record=>matches.has(record));
}
