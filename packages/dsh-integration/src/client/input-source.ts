import type { InputTriggerControllerDeps, InputTriggerSource } from "@deepseek-ai/dsh-client-ui-input-trigger/client";
import { getClient, getThemeContext } from "./modules.js";

// Only the upstream lexer and menu state live here. Actual choices go through
// the host's scoped services, including for drafts with no session id yet.
const sources: InputTriggerSource[] = (["@", "/"] as const).map(trigger => ({
  trigger, name: trigger === "@" ? "references" : "skills",
  async candidates() { return (trigger === "@" ? ["history","material","shot"] : ["skill"]).map(name => ({name})); },
  onPick: () => "handled",
}));
export function matchInputSource(text: string, caret = text.length) {
  if (!text.includes("@") && !text.includes("/")) return null;
  const { InputTriggerController } = getClient().triggers;
  const controller = new InputTriggerController({
    actx: getThemeContext(),
    sessionId: "composer" as InputTriggerControllerDeps["sessionId"],
    roster: {sources: trigger => sources.filter(item => item.trigger === trigger), all: () => sources},
  });
  try {
    controller.track(text,caret,{tier:"plain"},0);
    const hit = controller.menu.getSnapshot().hit;
    return hit && { trigger: hit.trigger, query: hit.query, start: hit.span.start, end: hit.span.end };
  } finally {
    controller.dispose();
  }
}
