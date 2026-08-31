import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";

import { parseAgentRunRequest } from "./contracts.js";

const MAX_AGENT_RUN_ARTIFACT_BYTES = 4 * 1_024 * 1_024;

export interface AgentCliIo {
  readonly readText: (path: string, maxBytes: number) => Promise<string>;
  readonly stderr: (value: string) => void;
  readonly stdout: (value: string) => void;
}

const capabilityCatalog = Object.freeze({
  commands: Object.freeze([
    "browser.close@1.0.0",
    "browser.find@1.0.0",
    "browser.follow@1.0.0",
    "browser.open@1.0.0",
    "browser.read@1.0.0",
    "library.change-request@1.0.0",
    "library.draft-upsert@1.0.0",
    "library.read@1.0.0",
    "pipeline.execute@1.0.0",
    "render-style.create@1.0.0",
    "render-style.list@1.0.0",
    "render-style.remove@1.0.0",
    "render-style.update@1.0.0",
    "web.search@1.0.0",
    "workspace.create-directory@1.0.0",
    "workspace.list@1.0.0",
    "workspace.move@1.0.0",
    "workspace.read-text@1.0.0",
    "workspace.remove@1.0.0",
    "workspace.write-text@1.0.0",
  ]),
  schema_version: 1 as const,
  skills: Object.freeze([
    "action-transfer@1.0.0",
    "audio-transcription@1.0.0",
    "asset-based@1.0.0",
    "batch@1.0.0",
    "browser-research@1.0.0",
    "configuration-management@1.0.0",
    "digital-human@1.0.0",
    "image-to-video@1.0.0",
    "library-management@1.0.0",
    "research-synthesis@1.0.0",
    "screenplay-writing@1.0.0",
    "script-to-video@1.0.0",
    "video-production-planning@1.0.0",
    "web-research@1.0.0",
    "workspace-authoring@1.0.0",
  ]),
});

export async function runAgentCli(
  args: readonly string[],
  io: AgentCliIo,
): Promise<number> {
  if (!validIo(io) || !Array.isArray(args) || args.some((arg) => typeof arg !== "string")) {
    throw new Error("Agent CLI input is invalid");
  }
  if (args.length === 1 && args[0] === "capabilities") {
    io.stdout(`${JSON.stringify(capabilityCatalog)}\n`);
    return 0;
  }
  if (args.length === 2 && args[0] === "validate" && args[1]!.length > 0) {
    try {
      const source = await io.readText(args[1]!, MAX_AGENT_RUN_ARTIFACT_BYTES);
      if (new TextEncoder().encode(source).byteLength > MAX_AGENT_RUN_ARTIFACT_BYTES) {
        throw new Error("Agent run artifact exceeds the CLI byte limit");
      }
      const parsed = parseAgentRunRequest(parseWithoutDuplicateKeys(source, false) as unknown);
      io.stdout(`${JSON.stringify({
        ok: true,
        run_id: parsed.run_id,
        schema_version: 1,
        tasks: parsed.tasks.length,
      })}\n`);
      return 0;
    } catch {
      io.stderr("Agent run artifact is invalid.\n");
      return 1;
    }
  }
  io.stderr("Usage: onepix-agent capabilities | validate <run.json>\n");
  return 2;
}

function validIo(value: unknown): value is AgentCliIo {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    typeof (value as AgentCliIo).readText === "function" &&
    typeof (value as AgentCliIo).stderr === "function" &&
    typeof (value as AgentCliIo).stdout === "function";
}
