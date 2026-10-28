import { createHash } from "node:crypto";
import { creationManagementDirectText, hasCreationManagementIntent, taskConversationEventSchema, taskSessionIdSchema, taskSessionEventIdSchema, sameResourceScope, type TaskConversationEventV1, type ResourceScope, type TaskSessionId } from "@onepix/domain";
import { requireOwnerScope, snapshotResourceAccessContext, snapshotResourceOwnerInput, type ResourceAccessContext, type TaskSessionStore, type TaskConversationStore } from "@onepix/application";
import { memoryMessageEvidenceSchema, type MemoryMessageEvidence, type MemoryEvidencePort } from "@onepix/library-management";

interface Options {
  readonly sessions: Pick<TaskSessionStore, "get">;
  readonly conversations: Pick<TaskConversationStore, "page">;
}
const hash = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const encoder = new TextEncoder();

/** A deliberately conservative literal grammar; unrecognized messages remain ordinary evidence. */
function literalPreference(message: string): { content: string } | undefined {
  const text = message.trim();
  const suffix = /^(以后|今后|默认|每次|始终|一直|我偏好|我的偏好)(.+?)[，,。；;]\s*(?:请)?(?:帮我)?(?:记住|记下|记着)[。！!]?$/su.exec(text);
  const chinese = (suffix ? `${suffix[1]}${suffix[2]}` : undefined) ?? /^(?:请)?(?:记住|记下|记着)[\s：:，,]*(.+)$/su.exec(text)?.[1]?.trim();
  const english = /^(?:please\s+)?remember(?:\s+that)?[\s:：]+(.+)$/isu.exec(text)?.[1]?.trim();
  const content = chinese ?? english;
  if (!content || encoder.encode(content).length > 8192) return undefined;
  if (chinese !== undefined) {
    if (!/^(?:以后|今后|默认|每次|始终|一直|我偏好|我的偏好)/u.test(content) || /(?:这次|本次|仅这|只这|当前任务|今天|明天|下次|以后再|今后再|可能|也许|如果)/u.test(content)) return undefined;
  } else if (!/^(?:i prefer\b|always\b|never\b|from now on\b|for future\b)/iu.test(content) || /\b(?:this time|this (?:video|task)|today|tomorrow|only this|next time|maybe|might|perhaps|if)\b/iu.test(content)) return undefined;
  return { content };
}
function stablePreference(message: string): { content: string } | undefined {
  const clauses = message.split(/[；;\n]+/u).map(value => value.trim()).filter(Boolean);
  if (clauses.length === 1) return literalPreference(message);
  const direct = creationManagementDirectText(message);
  if (!direct || /(?:[他她]说|原文|引用)/u.test(direct)) return undefined;
  // Extract one exact, unquoted directive. Other requested operations are not
  // preference content; multiple directives need separate evidence messages.
  const originals = new Set(clauses);
  const directClauses = direct.split(/[；;\n]+/u).map(value => value.trim()).filter(Boolean);
  const preferences = directClauses.flatMap((clause, index) => {
    if (!originals.has(clause)) return [];
    const preference = literalPreference(clause);
    return preference ? [{preference, index}] : [];
  });
  const selected = preferences.length === 1 ? preferences[0] : undefined;
  if (!selected || selected.index !== directClauses.length - 1 ||
      directClauses.slice(0, selected.index).some(clause => !hasCreationManagementIntent(clause) || /^(?:但|仅|只|除非|不过|but\b|only\b|except\b)/iu.test(clause))) return undefined;
  return selected.preference;
}
function excerpt(text: string): string {
  let output = "", bytes = 0;
  for (const point of text) {
    const size = encoder.encode(point).length;
    if (bytes + size > 4096) break;
    output += point; bytes += size;
  }
  return output.trim();
}

/** Resolves original conversation events, including preferences recorded before the first media run. */
export class DesktopMemoryEvidence implements MemoryEvidencePort {
  readonly #options: Options;
  constructor(options: Options) { this.#options = { ...options }; }

  async describe(rawContext: ResourceAccessContext, rawSession: TaskSessionId, rawEvent: string): Promise<MemoryMessageEvidence | undefined> {
    const context = snapshotResourceAccessContext(rawContext), session = taskSessionIdSchema.parse(rawSession), event = taskSessionEventIdSchema.parse(rawEvent);
    const original = await this.#original(context, session, event);
    if (!original || !excerpt(original.text)) return undefined;
    return memoryMessageEvidenceSchema.parse({ kind: "user_message", task_session_id: session, event_id: event, digest: hash(original.text), excerpt: excerpt(original.text) });
  }
  /** Already verified bounded journal projection, avoiding one full scan per message. Resolve remains authoritative. */
  async describeMessages(rawContext:ResourceAccessContext,rawSession:TaskSessionId,rawEvents:readonly TaskConversationEventV1[]):Promise<readonly MemoryMessageEvidence[]> {
    if(rawEvents.length>8)throw Error("memory_context_evidence_limit");
    const context=snapshotResourceAccessContext(rawContext),session=taskSessionIdSchema.parse(rawSession);
    if(!await this.#scope(context,session))throw Error("memory_context_session_missing");
    const result:MemoryMessageEvidence[]=[];let previous=-1;
    for(const raw of rawEvents){
      const event=taskConversationEventSchema.parse(raw);
      if(event.task_session_id!==session||event.sequence<=previous)throw Error("memory_context_event_mismatch");
      previous=event.sequence;
      if(event.payload.type!=="user.message")continue;
      const text=event.payload.message,part=excerpt(text);if(!part)continue;
      result.push(memoryMessageEvidenceSchema.parse({kind:"user_message",task_session_id:session,event_id:event.event_id,digest:hash(text),excerpt:part}));
    }
    return result;
  }
  async resolve(rawContext: ResourceAccessContext, rawSource: MemoryMessageEvidence) {
    const context = snapshotResourceAccessContext(rawContext), source = snapshotResourceOwnerInput(rawSource, memoryMessageEvidenceSchema);
    const original = await this.#original(context, source.task_session_id, source.event_id);
    if (!original || hash(original.text) !== source.digest || !original.text.includes(source.excerpt)) return undefined;
    const preference = stablePreference(original.text);
    return { speaker: "user" as const, text: original.text, task_session_id: source.task_session_id, event_id: source.event_id, digest: source.digest, scope: original.scope, ...(preference ? { preference } : {}) };
  }
  async #scope(context: ResourceAccessContext, session: TaskSessionId): Promise<ResourceScope | undefined> {
    const metadata = await this.#options.sessions.get(session);
    if (!metadata || metadata.task_session_id !== session) return undefined;
    const scope: ResourceScope = metadata.project_id ? { kind: "project", project_id: metadata.project_id } : { kind: "global" };
    requireOwnerScope(context, scope);
    return scope;
  }
  async #original(context: ResourceAccessContext, session: TaskSessionId, eventId: string): Promise<{ text: string; scope: ResourceScope } | undefined> {
    const scope = await this.#scope(context, session);
    if (!scope) return undefined;
    let after = -1;
    for (;;) {
      const page = await this.#options.conversations.page(session, { after_sequence: after, limit: 100 });
      const current = await this.#scope(context, session);
      if (!current || !sameResourceScope(scope, current)) throw new Error("Memory source scope changed while reading");
      let previous = after;
      for (const event of page.items) {
        if (event.task_session_id !== session || event.sequence <= previous) throw new Error("Memory source conversation page is invalid");
        previous = event.sequence;
        if (event.event_id === eventId) return event.payload.type === "user.message" ? { text: event.payload.message, scope } : undefined;
      }
      if (page.next_cursor === undefined) return undefined;
      if (!Number.isSafeInteger(page.next_cursor) || page.next_cursor <= after || page.next_cursor !== previous) throw new Error("Memory source cursor did not advance");
      after = page.next_cursor;
    }
  }
}
