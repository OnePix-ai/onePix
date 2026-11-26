import type { CreationIntentGrantV2 } from "@onepix/agent-contracts";
import type { VideoCreationDocumentV2 } from "@onepix/domain";
import type { DesktopCreationEntry } from "./creation-entry.js";
import { intentDigest } from "./creation-intent.js";

export async function retainedFinalAudioBase(entry: DesktopCreationEntry, grant: CreationIntentGrantV2): Promise<VideoCreationDocumentV2 | undefined> {
  if (grant.document.work_kind !== "video") return undefined;
  const anchor = grant.retained_final_audio_base;
  if (!anchor) return grant.document;
  const { schema_version: _version, created_at: _created, identity_digest, ...input } = grant;
  if (grant.retained_final_composition !== true || anchor.document_revision >= grant.document.revision ||
      intentDigest(input) !== identity_digest) return undefined;
  const state = await entry.sessions.get(grant.task_session_id);
  if (!state || state.session.task_session_id !== grant.task_session_id || state.session.scope !== grant.scope ||
      state.session.project_id !== grant.project_id || state.document.id !== grant.document.id ||
      state.document.revision < grant.document.revision) return undefined;
  const base = await entry.sessions.store.getDocument(grant.task_session_id, anchor.document_revision);
  if (base?.work_kind === "video" && base.id === grant.document.id && base.revision === anchor.document_revision &&
      intentDigest(base) === anchor.document_digest) return base;
  return undefined;
}
