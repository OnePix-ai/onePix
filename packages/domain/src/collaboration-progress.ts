import { z } from "zod";
import type { TaskConversationEventV1 } from "./task-session.js";

export const collaborationRoleSchema = z.enum([
  "editor", "continuity", "sound", "director", "cinematographer", "screenwriter",
  "art", "researcher", "librarian", "producer", "critic", "diagnostician",
]);
const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/u);
const count = z.number().int().safe().nonnegative();
const text = (limit: number) => z.string().min(1).max(limit).refine(
  value => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value),
);

/** Only these fields may appear in copied receipts. Parsing strips task and result text. */
export const collaborationReceiptSchema = z.object({
  role: collaborationRoleSchema,
  round: z.union([z.literal(1), z.literal(2)]),
  status: z.enum(["queued", "running", "succeeded", "failed", "cancelled", "interrupted"]),
  tools: z.array(id).max(12),
  elapsed_ms: count.optional(),
  input_tokens: count.optional(),
  output_tokens: count.optional(),
  reply_to: id.optional(),
  peers: z.array(collaborationRoleSchema).max(12).optional(),
  skill: id.optional(),
});

export const collaborationProgressSchema = collaborationReceiptSchema.extend({
  task: text(1024),
  advice: text(4096).optional(),
  sources: z.array(text(128)).max(32).optional(),
}).strict();
export type CollaborationProgress = z.infer<typeof collaborationProgressSchema>;

type Stage = Extract<TaskConversationEventV1["payload"],{type:"creation.stage"}>;
export type CollaborationPanel = {
  first: TaskConversationEventV1;
  reports: CollaborationProgress[];
  parentStatus: Stage["status"] | undefined;
};

/** Use the original receipts in the timeline. Only a *current* status inferred
 * for display changes when the host stopped before all children settled. */
export function effectiveCollaborationStatus(
  status: CollaborationProgress["status"], live: boolean, cancelled: boolean,
): CollaborationProgress["status"] {
  if (live || (status !== "queued" && status !== "running")) return status;
  return cancelled ? "cancelled" : "interrupted";
}

/** The first child anchors the UI card. Follow-up links require an unambiguous
 * action, and each round keeps only its most recent report per specialist. */
export function collaborationIndex(events: readonly TaskConversationEventV1[]) {
  const panels = new Map<string,CollaborationPanel>();
  const byAction = new Map<string,CollaborationPanel>();
  const byBinding = new Map<string,CollaborationPanel>();
  const ambiguous = new Set<string>();
  for (const event of [...events].sort((a,b)=>a.sequence-b.sequence)) {
    const {creation, payload} = event;
    if (payload.type !== "creation.stage") continue;
    if (!creation?.action_event_id) {
      if (payload.status === "cancelled" && payload.label === "Creation cancelled") {
        for (const panel of panels.values()) {
          if (panel.first.task_session_id === event.task_session_id && (!panel.parentStatus || panel.parentStatus === "running"))
            panel.parentStatus = "cancelled";
        }
      }
      continue;
    }
    const action = creation.action_event_id;
    if (!id.safeParse(action).success) continue;
    const key = JSON.stringify([event.task_session_id, action, creation.stage, creation.document_revision]);
    let panel = byBinding.get(key);
    const progress = payload.collaboration;
    if (!progress) {
      // A text policy can withhold the whole child report while preserving
      // its process label. Only the parent may settle its sibling reports.
      if (panel && payload.label !== "Collaboration progress") panel.parentStatus = payload.status;
      continue;
    }
    if (!panel) {
      panel = {first:event, reports:[], parentStatus:undefined};
      panels.set(event.event_id,panel);
      byBinding.set(key,panel);
      if (byAction.delete(action)) ambiguous.add(action);
      if (!ambiguous.has(action)) byAction.set(action,panel);
    }
    const index = panel.reports.findIndex(item=>item.role===progress.role && item.round===progress.round);
    if (index < 0) panel.reports.push(progress);
    else panel.reports[index] = progress;
  }
  return {panels,byAction};
}

/** Reserve malformed addresses too, so a typo cannot accidentally start an edit. */
export function isCollaborationAddress(text:string):boolean {
  return /^@\w+#/u.test(text.trim());
}
