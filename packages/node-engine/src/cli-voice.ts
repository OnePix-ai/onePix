import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { voiceResponseSchema, type VoiceRequest } from "@onepix/contracts/settings";
import { readConversationPreferences } from "./internal/main/conversation-preferences.js";
import { prepareOnePixUserDataLayout } from "./internal/main/onepix-user-data-bootstrap.js";
import { createLocalVoice } from "./local-voice.js";
import type { StandaloneInstallation } from "./standalone-installation.js";

// The packaged Node entry and voice runtime are siblings under Resources.
// Source checkout commands load the development build from apps/desktop/out.
// Never allow a --host file to redirect a dynamic code import.
function nodeRuntimeRoot(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return basename(here) === "agent-cli-runtime"
    ? dirname(here)
    : resolve(here, "../../../apps/desktop/out");
}

export async function cliVoiceInput(
  installation: StandaloneInstallation,
  input: VoiceRequest,
  signal?: AbortSignal,
  desktopBound = false,
) {
  signal?.throwIfAborted();
  const root = dirname(installation.documentRuntimeRoot);
  if (!desktopBound && installation.documentRuntimeRoot !== join(nodeRuntimeRoot(), "document-runtime")) {
    throw Error("voice_runtime_untrusted");
  }
  const layout = await prepareOnePixUserDataLayout(dirname(installation.onePixRoot));
  if (layout.root !== installation.onePixRoot) throw Error("voice_workspace_mismatch");
  if (!(await readConversationPreferences(layout.configRoot)).voiceInput) {
    return { status: "ready" as const, value: { status: "disabled" as const } };
  }
  signal?.throwIfAborted();
  const voice = createLocalVoice(join(root, "voice-runtime"), layout.cacheRoot);
  try {
    // DSH checks cached model files asynchronously on every cold start.
    // Do not send the recording before that check or retry transcription.
    const inspectionDeadline = Date.now() + 60_000;
    let value = await voice.request(input.action === "transcribe" ? { action: "status" } : input);
    while (input.action !== "cancel" && value.status === "preparing") {
      // Preparing the model may download it. Only the cache check is bounded
      // by the short deadline, while either operation may be interrupted.
      if (input.action !== "prepare" && Date.now() >= inspectionDeadline) {
        value = { status: "failed" };
        break;
      }
      await wait(250, undefined, { signal });
      value = await voice.request({ action: "status" });
    }
    signal?.throwIfAborted();
    if (value.status === "ready" && input.action === "transcribe") value = await voice.request(input);
    const status = value.status === "failed" ? "failed" as const
      : value.status === "preparing" ? "pending" as const : "ready" as const;
    return { status, value: voiceResponseSchema.parse(value) };
  } finally {
    try {
      if (signal?.aborted && input.action === "prepare") await voice.request({ action: "cancel" });
    } finally {
      await voice.close();
    }
  }
}
