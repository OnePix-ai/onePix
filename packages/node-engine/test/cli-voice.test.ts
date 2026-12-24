import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { VoiceRequest, VoiceResponse } from "@onepix/contracts/settings";
import { runNodeCreationCli } from "../src/cli.js";
import { prepareOnePixUserDataLayout } from "../src/internal/main/onepix-user-data-bootstrap.js";
import { createLocalVoice } from "../src/local-voice.js";

vi.mock("../src/local-voice.js", () => ({ createLocalVoice: vi.fn() }));
vi.mock("../src/standalone.js", () => { throw Error("dictation_must_not_import_video_engine"); });

const request = vi.fn<(input: VoiceRequest) => Promise<VoiceResponse>>();
const close = vi.fn<() => Promise<void>>();
let directory: string;
let layout: Awaited<ReturnType<typeof prepareOnePixUserDataLayout>>;
let hostPath: string;
beforeEach(async () => {
  vi.resetAllMocks();
  close.mockResolvedValue(undefined);
  vi.mocked(createLocalVoice).mockReturnValue({ request, close });
  directory = await mkdtemp(join(tmpdir(), "onepix-voice-cli-"));
  layout = await prepareOnePixUserDataLayout(directory);
  hostPath = join(directory, "installation.json");
  await writeFile(hostPath, JSON.stringify({
    schema_version: 1, onePixRoot: layout.root, executionMode: "packaged",
    repositoryRoot: directory, resourcesRoot: directory, nativeFsGuardResourcesRoot: directory,
    documentRuntimeRoot: join(directory, "untrusted", "document-runtime"),
  }));
});
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

async function invoke(input: unknown, signal = new AbortController().signal, trusted = true) {
  const path = join(directory, "request.json");
  await writeFile(path, JSON.stringify(input));
  return runNodeCreationCli(["--host", hostPath, "voice-input", path], signal, trusted ? {
    bindInstallation: installation => ({
      ...installation, documentRuntimeRoot: join(directory, "app", "document-runtime"),
    }),
  } : {});
}

it("uses the installed voice runtime and the desktop cache without accepting paths from input", async () => {
  request.mockResolvedValueOnce({ status: "ready" }).mockResolvedValueOnce({ status: "ready", text: "木木，我看看" });
  const input = { action: "transcribe", audio: Buffer.alloc(48).toString("base64") };
  const { exitCode, output } = await invoke(input);
  expect(exitCode).toBe(0);
  expect(JSON.parse(output)).toEqual({
    schema_version: 1, command: "voice-input", status: "ready", value: { status: "ready", text: "木木，我看看" },
  });
  expect(createLocalVoice).toHaveBeenCalledWith(join(directory, "app", "voice-runtime"), layout.cacheRoot);
  expect(request).toHaveBeenCalledWith(input);
  expect(close).toHaveBeenCalledOnce();
  expect((await invoke({ ...input, runtimeRoot: directory })).exitCode).toBe(2);
  expect((await invoke({ action: "transcribe", audio: "bad" })).exitCode).toBe(2);
  expect((await invoke({ action: "status" }, undefined, false)).exitCode).not.toBe(0);
  expect(createLocalVoice).toHaveBeenCalledOnce();
});

it("waits for cold inspection before sending a full 60-second WAV to the model once", async () => {
  request.mockResolvedValueOnce({ status: "preparing" })
    .mockResolvedValueOnce({ status: "ready" })
    .mockResolvedValueOnce({ status: "ready", text: "冷启动" });
  const audio = Buffer.alloc(1_920_044).toString("base64");
  const result = await invoke({ action: "transcribe", audio });
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.output).value).toEqual({ status: "ready", text: "冷启动" });
  expect(request.mock.calls.map(([input]) => input.action)).toEqual(["status", "status", "transcribe"]);
  const last = request.mock.lastCall?.[0];
  expect(last?.action === "transcribe" && last.audio === audio).toBe(true);
  expect(close).toHaveBeenCalledOnce();
});

it.each(["status", "transcribe"] as const)("waits for cold inspection before %s reports an empty cache", async action => {
  request.mockResolvedValueOnce({ status: "preparing" }).mockResolvedValueOnce({ status: "unprepared" });
  const result = await invoke(action === "status" ? { action } : { action, audio: Buffer.alloc(48).toString("base64") });
  expect(JSON.parse(result.output).value).toEqual({ status: "unprepared" });
  expect(request.mock.calls.map(([input]) => input.action)).toEqual(["status", "status"]);
  expect(close).toHaveBeenCalledOnce();
});

it("does not strand transcription or send a recording if cache inspection stalls", async () => {
  const clock = vi.spyOn(Date, "now");
  request.mockImplementationOnce(async () => {
    clock.mockReturnValue(Date.now() + 60_001);
    return { status: "preparing" };
  });
  try {
    const result = await invoke({ action: "transcribe", audio: Buffer.alloc(48).toString("base64") });
    expect(JSON.parse(result.output).value).toEqual({ status: "failed" });
    expect(result.exitCode).toBe(5);
    expect(request.mock.calls.map(([input]) => input.action)).toEqual(["status"]);
    expect(close).toHaveBeenCalledOnce();
  } finally {
    clock.mockRestore();
  }
});

it("dispatches the same cancellation action as the desktop", async () => {
  request.mockResolvedValueOnce({ status: "unprepared" });
  expect(JSON.parse((await invoke({ action: "cancel" })).output).value).toEqual({ status: "unprepared" });
  expect(request).toHaveBeenCalledWith({ action: "cancel" });
  expect(close).toHaveBeenCalledOnce();
});

it("respects disabled or invalid settings without opening local dictation", async () => {
  const settings = join(layout.configRoot, "settings.json");
  await writeFile(settings, JSON.stringify({ conversation: { voiceInput: false } }));
  expect(JSON.parse((await invoke({ action: "prepare" })).output).value).toEqual({ status: "disabled" });
  await writeFile(settings, JSON.stringify({ conversation: { voiceInput: "invalid" } }));
  expect((await invoke({ action: "prepare" })).exitCode).not.toBe(0);
  expect(createLocalVoice).not.toHaveBeenCalled();
});

it.each(["ready", "failed"] as const)("keeps prepare alive until the model is %s", async status => {
  request.mockResolvedValueOnce({ status: "preparing" }).mockResolvedValueOnce({ status });
  const result = await invoke({ action: "prepare" });
  expect(result.exitCode).toBe(status === "ready" ? 0 : 5);
  expect(JSON.parse(result.output).value).toEqual({ status });
  expect(request.mock.calls.map(([input]) => input.action)).toEqual(["prepare", "status"]);
  expect(close).toHaveBeenCalledOnce();
});

it("cancels interrupted preparation and closes the local worker", async () => {
  const controller = new AbortController();
  request.mockImplementationOnce(async () => {
    controller.abort();
    return { status: "preparing" };
  }).mockResolvedValue({ status: "unprepared" });
  expect((await invoke({ action: "prepare" }, controller.signal)).exitCode).not.toBe(0);
  expect(request).toHaveBeenLastCalledWith({ action: "cancel" });
  expect(close).toHaveBeenCalledOnce();
});

it("never leaks a local exception or request payload when transcription fails", async () => {
  const audio = Buffer.alloc(48).toString("base64");
  request.mockRejectedValue(new Error("private diagnostic " + audio));
  const result = await invoke({ action: "transcribe", audio });
  expect(result.exitCode).not.toBe(0);
  expect(result.output).not.toContain(audio);
  expect(result.output).not.toContain("private diagnostic");
  expect(close).toHaveBeenCalledOnce();
});
