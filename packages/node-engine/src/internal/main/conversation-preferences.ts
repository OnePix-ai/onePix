import { conversationPreferences, conversationPreferencesSchema, type ConversationPreferences, researchPreferences, type ResearchPreferences } from "@onepix/contracts/settings";
import { createAtomicFileAdapter } from "./atomic-file-adapter.js";

async function readSettings(configRoot:string): Promise<Record<string,unknown>> {
  const bytes = await createAtomicFileAdapter(configRoot,"settings.json").readAtomic();
  if (!bytes) return {};
  const settings: unknown = JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw Error("settings_invalid");
  return settings as Record<string,unknown>;
}

/** A corrupt or unavailable settings file disables dispatch without blocking local work or receipt lookup. */
export async function readResearchSettings(configRoot:string): Promise<{research:ResearchPreferences}> {
  try { return {research: researchPreferences(await readSettings(configRoot))}; }
  catch { return {research: researchPreferences({research:{scope:"off"}})}; }
}

/** Authorization-sensitive consumers must not silently reset invalid preferences to enabled. */
export async function readConversationPreferences(configRoot: string): Promise<ConversationPreferences> {
  const raw = (await readSettings(configRoot)).conversation;
  if (raw !== undefined && !conversationPreferencesSchema.safeParse(raw).success) throw Error("conversation_settings_invalid");
  return conversationPreferences({conversation:raw});
}
