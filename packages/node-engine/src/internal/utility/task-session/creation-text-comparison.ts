import type { CreationSessionStore, CreationStateV2 } from "@onepix/application";
import type { TaskSessionDetailViewV1, TaskSessionGetRequestV1 } from "@onepix/contracts";
import { sameResourceScope, taskOwnershipScope, type ScreenplayV1, type TaskSessionV1, type VideoCreationDocumentV2 } from "@onepix/domain";
import { FileWorkspaceOwnerStore } from "@onepix/persistence";

type Comparison = NonNullable<TaskSessionDetailViewV1["creation_text_comparison"]>;
type Change = Comparison["changes"][number];
type Text = Omit<Change, "before" | "after"> & {text:string};
export type ReadComparisonScreenplay = (
  session: CreationStateV2["session"], document: VideoCreationDocumentV2, signal: AbortSignal,
) => Promise<ScreenplayV1>;

/** Snapshots retain all earlier artifact revisions. Compare each logical script's last revision. */
function fields(document: VideoCreationDocumentV2, script?: ScreenplayV1) {
  const result = new Map<string, Text>();
  const add = (kind: Text["kind"], source_id: string, text: string | undefined, shot_id?: string) => {
    if (text === undefined) return;
    result.set(JSON.stringify([kind, source_id, shot_id]), {kind, source_id, text, ...(shot_id && {shot_id})});
  };
  const scripts = new Map<string, {revision:number; content:string}>();
  for (const artifact of document.artifacts) {
    if (artifact.kind === "text" && artifact.revision > (scripts.get(artifact.id)?.revision ?? -1)) scripts.set(artifact.id, artifact);
  }
  for (const [id, artifact] of scripts) add("script", id, artifact.content);
  const shots = new Map<string, string>();
  for (const shot of document.shots) {
    add("intent", shot.id, shot.intent, shot.id);
    if (shot.performance?.action !== shot.intent) add("action", shot.id, shot.performance?.action, shot.id);
    add("narration", shot.id, shot.narration?.parts.join("\n"), shot.id);
    add("title", shot.id, shot.recipe?.title, shot.id);
    if (!shot.dialogue_captions) add("caption", shot.id, shot.caption, shot.id);
    for (const cue of shot.dialogue_captions?.cues ?? []) {
      add("caption", cue.utterance_id, cue.text, shot.id);
      shots.set(cue.utterance_id, shot.id);
    }
  }
  for (const scene of script?.scenes ?? []) {
    add("scene", scene.scene_id, scene.heading + "\n" + scene.action);
    for (const line of scene.utterances) add("dialogue", line.utterance_id, line.text, shots.get(line.utterance_id));
  }
  return result;
}

export async function readCreationText(
  query: Pick<TaskSessionGetRequestV1,"creation_text_comparison"|"creation_shots">,
  metadata: Pick<TaskSessionV1, "task_session_id" | "project_id" | "archived_at">, state: CreationStateV2 | undefined,
  options: {
    root: string;
    store: Pick<CreationSessionStore, "getDocument">;
    projectExists: ((id: string) => Promise<boolean>) | undefined;
    readScreenplay: ReadComparisonScreenplay | undefined;
  }, signal: AbortSignal,
): Promise<Pick<TaskSessionDetailViewV1, "creation_text_comparison" | "creation_shots">> {
  const id = metadata.task_session_id;
  const checkAccess = async () => {
    signal.throwIfAborted();
    const owner = await new FileWorkspaceOwnerStore(options.root).get(id);
    if (owner && (owner.revoked || owner.source_read_revoked || !sameResourceScope(owner.scope, taskOwnershipScope(metadata))) ||
        metadata.project_id && !await options.projectExists?.(metadata.project_id)) {
      throw Error("creation_work_access_denied");
    }
  };
  await checkAccess();
  if (query.creation_shots) {
    if (metadata.archived_at || query.creation_shots.project_id !== (metadata.project_id ?? null)) throw Error("creation_work_access_denied");
    const doc = state?.document;
    return {creation_shots:{
      document_revision:doc?.revision ?? 0,
      items:doc?.work_kind === "video" ? doc.shots.map(({id:shot_id,intent}) => ({shot_id,intent})) : [],
    }};
  }
  const request = query.creation_text_comparison;
  if (!request || state?.document.work_kind !== "video") throw Error("creation_revision_unavailable");
  const {from_revision, to_revision, offset = 0} = request;
  if (Math.max(from_revision, to_revision) > state.document.revision) throw Error("creation_revision_unavailable");
  const read = async (revision: number) => {
    const doc = await options.store.getDocument(id, revision);
    if (doc?.work_kind !== "video" || doc.id !== state.document.id || doc.revision !== revision) throw Error("creation_revision_unavailable");
    return doc;
  };
  const [from, to] = await Promise.all([read(from_revision), read(to_revision)]);
  const compareScript = from.production?.screenplay?.digest !== to.production?.screenplay?.digest;
  const project = async (doc: VideoCreationDocumentV2) => {
    if (!compareScript || !doc.production?.screenplay) return fields(doc);
    if (!options.readScreenplay) throw Error("creation_screenplay_unavailable");
    return fields(doc, await options.readScreenplay(state.session, doc, signal));
  };
  const before = await project(from), after = await project(to);
  const result: Comparison = {...request, changes:[]};
  let changed = 0;
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const left = before.get(key), right = after.get(key);
    if (left?.text === right?.text || changed++ < offset) continue;
    if (result.changes.length === 32) {
      result.next_offset = offset + result.changes.length;
      break;
    }
    const {text: _, ...source} = (right ?? left)!;
    result.changes.push({...source, before:left?.text ?? null, after:right?.text ?? null});
  }
  if (offset && offset >= changed) throw Error("creation_comparison_offset_invalid");
  await checkAccess();
  return {creation_text_comparison:result};
}
