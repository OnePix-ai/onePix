import {assertCreationRecordNotRetired} from "./creation-state-retirement.js";
import { readdir, opendir } from "node:fs/promises";
import { agentRecordNamespaceReference, recordFileName, readAgentRecord } from "./agent-record-file.js";
/** Immutable creator evidence cannot become absent authorization after incompatible bytes are quarantined. */
export async function readCreationContextEvidence<T>(root: string, namespace: "creation-quality-reports-v1" | "creation-admissions-v1" | "creation-initializations-v1" | "creation-intents-v1" | "creation-research-v1" | "creation-source-adoptions-v1", id: string, parse: (value: unknown) => T, key: (value: T) => string, signal?:AbortSignal): Promise<T | undefined> {
  const directory = await agentRecordNamespaceReference(root, namespace), name = recordFileName(id);
  const fence = async () => {
    signal?.throwIfAborted();
    await assertCreationRecordNotRetired(root,namespace,id);
    if(signal){
      const entries=await opendir(directory.path);
      for await(const entry of entries){signal.throwIfAborted();if(entry.name.startsWith(`${name}.`)&&entry.name.endsWith(".bad"))throw Error("creation_context_evidence_quarantined");}
      signal.throwIfAborted();return;
    }
    if ((await readdir(directory.path)).some(entry => entry.startsWith(`${name}.`) && entry.endsWith(".bad"))) throw Error("creation_context_evidence_quarantined");
  };
  await fence();
  const value = await readAgentRecord(root, namespace, id, parse, key, directory.identity);
  await fence();
  return value;
}
