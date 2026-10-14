const { ipcMain } = require("electron");
const { appendFileSync } = require("node:fs");
const handle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, listener) => handle(channel, async (event, request) => {
  const log = process.env.ONEPIX_LIVE_STAGE_IPC_LOG;
  const tracked = log && (channel.startsWith("task-session:creation-") || ["task-session:send", "task-session:cancel"].includes(channel) || channel.startsWith("provider:") || channel.startsWith("history:") || (channel === "task-session:get" && request?.creation_preview));
  if (tracked) appendFileSync(log, JSON.stringify({ type: "request", channel, request, at: Date.now() }) + "\n");
  const response = await listener(event, request);
  if (tracked) appendFileSync(log, JSON.stringify({ type: "response", channel, operation_id: request.operation_id ?? request.idempotency_key, at: Date.now(), ok: response?.ok, error: response?.error }) + "\n");
  return response;
});
const { utilityProcess } = require("electron");
const fork = utilityProcess.fork.bind(utilityProcess);
utilityProcess.fork = (...args) => {
  const child = fork(...args);
  child.stderr?.on("data", data => process.stderr.write(`[live-stage utility] ${data}`));
  child.stdout?.on("data", data => process.stdout.write(`[live-stage utility] ${data}`));
  return child;
};
require("../../e2e/fixtures/onepix-home-electron-main.cjs");
