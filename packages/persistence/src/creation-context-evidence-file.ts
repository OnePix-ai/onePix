import { readdir, opendir } from "node:fs/promises";
import { agentRecordNamespaceReference, recordFileName, readAgentRecord } from "./agent-record-file.js";
/** Immutable creator evidence cannot become absent authorization after incompatible bytes are quarantined. */
export async function readCreationContextEvidence<T>(root: string, namespace: "series-runs-v1" | "asset-references-v1" | "asset-adoptions-v1" | "asset-publications-v1" | "asset-native-evidence-v1" | "creation-quality-reports-v1" | "creation-quality-reports-v2" | "creation-admissions-v1" | "creation-admissions-v2" | "creation-initializations-v1" | "creation-initializations-v2" | "creation-intents-v1" | "creation-intents-v2" | "creation-research-v1" | "creation-source-adoptions-v1", id: string, parse: (value: unknown) => T, key: (value: T) => string, signal?:AbortSignal): Promise<T | undefined> {
  const directory = await agentRecordNamespaceReference(root, namespace), name = recordFileName(id);
  const fence = async () => {
    signal?.throwIfAborted();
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
