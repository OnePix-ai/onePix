import { requireVideoCreationDocument } from "@onepix/domain";
import {copyHistoricalProfile} from "../support/historical-profile.js";
import { createHash } from "node:crypto";
import { readFile, writeFile, appendFile, readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { _electron, expect, test, type Locator } from "@playwright/test";
import { onePixElectronArgs } from "../e2e/support/onepix-electron-launch.js";
import { listenCreationModelFixture } from "./fixtures/live-stage-model-server.js";

const root = resolve(".");
const sessionId = "task_session_b11864cb983e5e9107fe0b206b";
const taskId = "task_2c55ccc4fedec036e61cbb9371";
const continuationId = "continue_033b152e9cd07f5150788a4459b90afba9fae9be";
const videoDigest = "c13676f98e5bde13252216857a34558b965a7cfb99aaafe8e8bfeb18dfa28359";
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

test("recovers the original saved review decision and plays and exports its existing immutable video", async ({}, info) => {
  // Three original IPC mutations each admit 300s, followed by recovery and export checks.
  test.setTimeout(1800000);
  test.skip(process.env.ONEPIX_ORIGINAL_PROVENANCE_DIAGNOSTIC!=="1","Explicit historical-profile diagnostic");
  const source = process.env.ONEPIX_LIVE_STAGE_REUSE;
  if (!source) throw Error("The preserved App11 profile is required");
  const reused=await copyHistoricalProfile(source!,info.outputPath("replayed-work"));
  const profile = join(reused, "app-profile");
  const data = join(profile, "home/.onepix/data");
  const immutableVideoPath = join(data, "tasks", taskId, "media/art_47433850551473b66d703450b9.mp4");
  const immutableVideoBefore = sha(await readFile(immutableVideoPath));
  const original = await readFile(join(reused, "output/approved.mp4"));
  const beforeExecutions = await Promise.all((await readdir(join(data, "agent/composition-executions-v1"))).filter(name => name.endsWith(".json")).map(async name => ({ name, digest: sha(await readFile(join(data, "agent/composition-executions-v1", name))) })));
  const model = await listenCreationModelFixture();
  const app = await _electron.launch({
    args: onePixElectronArgs(profile, ["--force-color-profile=srgb", "--lang=en-US"]).map(arg => arg.endsWith("onepix-home-electron-main.cjs") ? join(root, "tests/visual/fixtures/live-stage-electron-main.cjs") : arg),
    chromiumSandbox: true,
    cwd: root,
    executablePath: createRequire(import.meta.url)("electron") as string,
    env: { ...process.env, ONEPIX_E2E_TEST_MODE: "1", ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES: "1", ONEPIX_LIVE_STAGE_IPC_LOG: info.outputPath("creation-ipc.jsonl") },
    timeout: 30000,
  });
  try {
    app.process().stderr?.on("data", data => { void appendFile(info.outputPath("app-stderr.log"), data); });
    const page = await app.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    await expect.poll(() => page.evaluate(async () => { try { await window.onePix.health.get(); return true; } catch { return false; } }), { timeout: 30000 }).toBe(true);
    await page.getByText("approved", { exact: true }).first().click();
    await expect(page.locator(".creation-work")).toBeVisible({ timeout: 30000 });
    const clickMutation = async (button: Locator, channel: string) => {
      const logPath = info.outputPath("creation-ipc.jsonl");
      const previous = (await readFile(logPath, "utf8").catch(() => "")).length;
      await button.click();
      let terminal: { ok?: boolean; error?: unknown } | undefined;
      await expect.poll(async () => {
        const rows = (await readFile(logPath, "utf8")).slice(previous).trim().split("\n")
          .filter(Boolean).map(line => JSON.parse(line));
        const request = rows.find(row => row.type === "request" && row.channel === channel);
        terminal = request && rows.find(row => row.type === "response" && row.channel === channel && row.at >= request.at);
        return terminal !== undefined;
      }, { timeout: 300000, intervals: [100, 500, 1000] }).toBe(true);
      expect(terminal).toMatchObject({ ok: true });
    };
    const detail = await page.evaluate(task_session_id => window.onePix.taskSession.get({ schema_version: 1, task_session_id }), sessionId);
    await writeFile(info.outputPath("entry-detail.json"), JSON.stringify(detail, null, 2));
    if (process.env.ONEPIX_LIVE_STAGE_RECORD_SMOKE === "1") {
      expect(detail.creation?.phase).toBe("completed");
      const history = await page.evaluate(id => window.onePix.history.get(id), taskId);
      expect(history.final_media?.digest).toBe(videoDigest);
      expect(immutableVideoBefore).toBe(videoDigest);
      expect(sha(await readFile(immutableVideoPath))).toBe(immutableVideoBefore);
      expect(model.calls).toHaveLength(0);
      for (const before of beforeExecutions) expect(sha(await readFile(join(data, "agent/composition-executions-v1", before.name)))).toBe(before.digest);
      await writeFile(info.outputPath("record-entry-smoke.json"), JSON.stringify({ immutableVideoBefore, immutableVideoAfter: sha(await readFile(immutableVideoPath)), detail, history, modelCalls: model.calls, executionRecordsUnchanged: beforeExecutions }, null, 2));
      return;
    }
    if (process.env.ONEPIX_LIVE_STAGE_CONFIRM_RECOVERY === "1") {
      expect(detail.creation?.phase).toBe("completed");
      const request = {
        expected_revision: 62,
        operation_id: "task_session_operation_c59b2393e3404f93a874923459",
        schema_version: 1 as const,
        task_session_id: sessionId,
        document_revision: 17,
        review_id: "187480dc-d7ce-44ef-8008-6ec4d0e41664",
        stage: "final" as const,
      };
      const response = await page.evaluate(request => window.onePix.taskSession.creationConfirmReview(request), request);
      expect(response.creation?.phase).toBe("completed");
      expect(model.calls).toHaveLength(0);
      for (const before of beforeExecutions) expect(sha(await readFile(join(data, "agent/composition-executions-v1", before.name)))).toBe(before.digest);
      await writeFile(info.outputPath("confirm-recovery.json"), JSON.stringify({ request, response, modelCalls: model.calls, executionRecordsUnchanged: beforeExecutions }, null, 2));
      return;
    }
    if (process.env.ONEPIX_LIVE_STAGE_DIAGNOSE_HISTORY === "1") {
      const history = await page.evaluate(async id => {
        try { return { ok: true, detail: await window.onePix.history.get(id) }; }
        catch (error) { return { ok: false, error: { message: String(error), code: (error as { code?: string }).code } }; }
      }, taskId);
      await writeFile(info.outputPath("history-detail.json"), JSON.stringify(history, null, 2));
      await writeFile(info.outputPath("run-panel.json"), JSON.stringify(await page.locator(".task-run-panel").evaluate(element => ({ text: element.textContent, selection: element.querySelector("select")?.value, video: element.querySelector("video")?.currentSrc })), null, 2));
      expect(model.calls).toHaveLength(0);
      return;
    }
    expect(detail.creation_document!.revision).toBe(17);
    expect(requireVideoCreationDocument(detail.creation_document!).shots.map(shot => shot.id)).toEqual(["video", "source", "graphic"]);
    const index = detail.creation_document!.artifacts.findIndex(artifact => artifact.kind !== "text" && artifact.content.task_id === taskId && artifact.content.digest === videoDigest);
    expect(index).toBeGreaterThanOrEqual(0);
    if (!await page.locator(".creation-work").evaluate(element => (element as HTMLDetailsElement).open)) await page.locator(".creation-work > summary").click();
    const artifact = page.locator(".creation-work > details").nth(index);
    await artifact.locator(":scope > summary").click();
    await artifact.locator(".creation-preview-disclosure > summary").click();
    const video = artifact.locator("video");
    await expect(video).toBeVisible({ timeout: 60000 });
    await expect.poll(() => video.evaluate(element => (element as HTMLVideoElement).readyState), { timeout: 30000 }).toBeGreaterThanOrEqual(2);
    await video.evaluate(async element => { const video = element as HTMLVideoElement; video.currentTime = 0; await video.play(); });
    await expect.poll(() => video.evaluate(element => (element as HTMLVideoElement).currentTime), { timeout: 10000 }).toBeGreaterThan(0.5);
    const playback = await video.evaluate(element => { const media = element as HTMLVideoElement; return { currentTime: media.currentTime, duration: media.duration, readyState: media.readyState, error: media.error ? { code: media.error.code, message: media.error.message } : null, previewSrc: media.currentSrc }; });
    expect(playback.error).toBeNull();
    expect(playback.previewSrc).toContain(videoDigest);
    await writeFile(info.outputPath("playback.json"), JSON.stringify(playback, null, 2));
    await page.screenshot({ path: info.outputPath("playing.png"), fullPage: true });
    await video.evaluate(element => (element as HTMLVideoElement).pause());
    const saved = info.outputPath("user-saved.mp4");
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, saved);
    await clickMutation(page.getByRole("button", { name: "保存最终视频", exact: true }), "history:save-video");
    await expect.poll(async () => { try { return sha(await readFile(saved)); } catch { return "missing"; } }, { timeout: 60000 }).toBe(videoDigest);
    expect(sha(original)).not.toBe(videoDigest);
    expect(await readFile(join(reused, "output/approved.mp4"))).toEqual(original);
    const archivePath = info.outputPath("user-export.zip");
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, archivePath);
    await clickMutation(page.getByRole("button", { name: "导出归档", exact: true }), "history:export-task");
    await expect.poll(async () => {
      try {
        const bytes = await readFile(archivePath);
        const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
        if (end < 0) return "incomplete";
        let offset = bytes.readUInt32LE(end + 16);
        for (let index = 0; index < bytes.readUInt16LE(end + 10); index += 1) {
          const nameLength = bytes.readUInt16LE(offset + 28);
          const name = bytes.subarray(offset + 46, offset + 46 + nameLength).toString();
          if (name === "final.mp4") {
            expect(bytes.readUInt16LE(offset + 10)).toBe(0);
            const local = bytes.readUInt32LE(offset + 42);
            const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
            return sha(bytes.subarray(start, start + bytes.readUInt32LE(offset + 20)));
          }
          offset += 46 + nameLength + bytes.readUInt16LE(offset + 30) + bytes.readUInt16LE(offset + 32);
        }
        return "missing-final";
      } catch { return "missing"; }
    }, { timeout: 60000 }).toBe(videoDigest);
    // Retry the original immutable send, whose saved submit_review action has not
    // yielded. No new instruction, grant, model decision, or composition is issued.
    const recovered = await page.evaluate(() => window.onePix.taskSession.send({
      expected_revision: 6,
      idempotency_key: "task_session_operation_cbaf7eeded2b458c894d790594",
      message: "按本轮字幕和镜头顺序修改合成新预览，保留原素材与音轨",
      schema_version: 1,
      task_session_id: "task_session_b11864cb983e5e9107fe0b206b",
    }));
    await writeFile(info.outputPath("original-send-recovery.json"), JSON.stringify(recovered, null, 2));
    // The output may be read before the saved submit_review action has yielded.
    await expect.poll(async () => {
      const records = await Promise.all((await readdir(join(data, "agent/creation-journals-v1"))).filter(name => name.endsWith(".json")).map(async name => JSON.parse(await readFile(join(data, "agent/creation-journals-v1", name), "utf8")).record));
      return records.some(record => record.task_session_id === sessionId && record.payload?.continuation_id === continuationId && record.payload.type === "continuation.yield" && record.payload.reason === "awaiting_review");
    }, { timeout: 120000, intervals: [1000, 2000] }).toBe(true);
    const confirm = page.getByRole("button", { name: /^(Confirm this version and continue|确认此版本并继续)$/u, exact: true });
    await expect(confirm).toBeEnabled({ timeout: 15000 });
    const reviewed = await page.evaluate(task_session_id => window.onePix.taskSession.get({ schema_version: 1, task_session_id }), sessionId);
    expect(reviewed.creation!.pending_review!.document_revision).toBe(17);
    expect(model.calls).toHaveLength(0);
    await clickMutation(confirm, "task-session:creation-confirm-review");
    await expect.poll(async () => (await page.evaluate(task_session_id => window.onePix.taskSession.get({ schema_version: 1, task_session_id }), sessionId)).creation?.phase, { timeout: 30000 }).toBe("completed");
    for (const before of beforeExecutions) expect(sha(await readFile(join(data, "agent/composition-executions-v1", before.name)))).toBe(before.digest);
    await writeFile(info.outputPath("acceptance.json"), JSON.stringify({ taskId, sessionId, continuationId, videoDigest, saved, archivePath, originalDigest: sha(original), modelCalls: model.calls, playback, executionRecordsUnchanged: beforeExecutions }, null, 2));
  } finally {
    await writeFile(info.outputPath("model-calls.json"), JSON.stringify(model.calls, null, 2));
    await app.close();
    await model.close();
  }
});
