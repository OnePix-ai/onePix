const { ipcMain } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

// Test-only observation of the original handler promises, installed before Main registers them.
// No response, channel, authority or production request deadline is changed.
const journalRoot = process.env.ONEPIX_CLEANUP_EVIDENCE_ROOT;
if (!journalRoot || !path.isAbsolute(journalRoot)) throw Error("Owned request journal required");
fs.mkdirSync(journalRoot, { recursive: true });
const journal = path.join(journalRoot, "requests.jsonl");
const write = value => fs.appendFileSync(journal, JSON.stringify({ ...value, observed_at: new Date().toISOString() }) + "\n");
const responses = require("./configuration-cleanup-process-observer.cjs").observeTaskSessionResponses({ write, deadlineMs: 150_000 });
const pending = [];
const originalHandle = ipcMain.handle;
ipcMain.handle = function observedHandle(channel, handler) {
  return Reflect.apply(originalHandle, this, [channel, function observedRequest(...args) {
    const index = pending.length;
    write({ event: "request_started", index, channel });
    const result = Promise.resolve().then(() => Reflect.apply(handler, this, args));
    pending.push(result.then(
      () => write({ event: "request_settled", index, channel, outcome: "fulfilled" }),
      () => write({ event: "request_settled", index, channel, outcome: "rejected" }),
    ));
    return result;
  }]);
};
Object.defineProperty(globalThis, "__onepixAssetRequestObserver", { value: Object.freeze({
  async drain() {
    let consumed = 0;
    do {
      await new Promise(resolve => setImmediate(resolve));
      const originalWaits = pending.slice(consumed);
      consumed += originalWaits.length;
      await Promise.all(originalWaits);
    } while (consumed < pending.length);
    write({ event: "original_requests_consumed", count: consumed });
    await responses.drain();
  },
}) });
require("./onepix-home-electron-main.cjs");
