import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FfmpegRuntimeError } from "@onepix/media/node";
import { expect, it, vi } from "vitest";
import { runNodeCreationCli } from "../src/cli.js";

const { createHost } = vi.hoisted(() => ({ createHost: vi.fn() }));
vi.mock("../src/standalone.js", () => ({
  parseStandaloneInstallation: JSON.parse,
  createStandaloneCreationHost: createHost,
  readCredentialDescriptor: vi.fn(),
}));

it("reports a redacted FFmpeg bootstrap failure through the preflight result", async () => {
  const directory = await mkdtemp(join(tmpdir(), "onepix-cli-bootstrap-"));
  const privateDiagnostic = "/private/path/to/ffmpeg";
  const installation = join(directory, "host.json"), request = join(directory, "request.json");
  try {
    await Promise.all([writeFile(installation, "{}"), writeFile(request, JSON.stringify({
      task_id: `task_${"3".repeat(26)}`,
      input: { schema_version: 1, pipeline_id: "standard", pipeline_version: "1.0.0", input: {} },
      workspace: { display_title: "Test task", output_policy: "global" },
    }))]);
    createHost.mockRejectedValueOnce(new FfmpegRuntimeError("FFMPEG_RUNTIME_FILE_INVALID", privateDiagnostic));
    const response = await runNodeCreationCli(["--host", installation, "preflight", request], new AbortController().signal);
    expect(createHost).toHaveBeenCalledOnce();
    expect(response.exitCode).toBe(5);
    expect(JSON.parse(response.output)).toMatchObject({ status: "failed", command: "preflight", value: {
      ready: false, pipeline_id: "standard", pipeline_version: "1.0.0",
      issues: [{ code: "FFMPEG_UNAVAILABLE", path: ["host", "ffmpeg"] }],
    } });
    expect(response.output).not.toContain(privateDiagnostic);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
