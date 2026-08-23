import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import WebSocket from "ws";

const HOST = "token-plan.cn-beijing.maas.aliyuncs.com";
const MODEL = "qwen-audio-3.0-realtime-plus";
const TARGET = `wss://${HOST}/api-ws/v1/realtime?model=${encodeURIComponent(MODEL)}`;
const TIMEOUT_MS = 15_000;
const repositoryRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const evidencePath = resolve(
  repositoryRoot,
  "docs/quality/aliyun-token-plan-realtime-protocol.json",
);

async function verify() {
  const apiKey = process.env.ALIYUN_TOKEN_PLAN_API_KEY;
  if (
    typeof apiKey !== "string" ||
    apiKey.length === 0 ||
    apiKey.length > 8_192 ||
    !/^[\x21-\x7e]+$/u.test(apiKey)
  ) throw new Error("ALIYUN_TOKEN_PLAN_API_KEY_MISSING_OR_INVALID");

  const socket = new WebSocket(TARGET, {
    followRedirects: false,
    handshakeTimeout: TIMEOUT_MS,
    headers: { Authorization: `Bearer ${apiKey}` },
    maxPayload: 1024 * 1024,
    perMessageDeflate: false,
  });
  const frames = createFrameQueue(socket);
  try {
    await frames.opened;
    await expectServerEvent(await frames.next(), "session.created");
    socket.send(JSON.stringify({
      session: {
        input_audio_format: "pcm",
        modalities: ["text", "audio"],
        output_audio_format: "pcm",
        turn_detection: null,
        voice: "longanqian",
      },
      type: "session.update",
    }));
    await expectServerEvent(await frames.next(), "session.updated");
  } finally {
    frames.dispose();
    if (socket.readyState === WebSocket.OPEN) socket.close(1000, "verified");
    else if (socket.readyState !== WebSocket.CLOSED) socket.terminate();
  }

  await writeEvidenceAtomic({
    schema_version: 1,
    host: HOST,
    model: MODEL,
    client_events: ["session.update"],
    server_events: ["session.created", "session.updated"],
    verified_at: new Date().toISOString(),
    result: "verified",
    sanitized_transcript_sha256: null,
  });
  process.stdout.write("Token Plan realtime authenticated handshake verified; sanitized evidence updated.\n");
}

function createFrameQueue(socket) {
  const queued = [];
  const waiters = [];
  let terminalError;
  const opened = new Promise((resolveOpened, rejectOpened) => {
    const timer = setTimeout(
      () => rejectOpened(new Error("TOKEN_PLAN_REALTIME_HANDSHAKE_TIMEOUT")),
      TIMEOUT_MS,
    );
    timer.unref?.();
    socket.once("open", () => {
      clearTimeout(timer);
      resolveOpened();
    });
    socket.once("error", () => {
      clearTimeout(timer);
      rejectOpened(new Error("TOKEN_PLAN_REALTIME_HANDSHAKE_FAILED"));
    });
  });
  const onMessage = (data, isBinary) => {
    if (isBinary || data.byteLength > 1024 * 1024) {
      fail(new Error("TOKEN_PLAN_REALTIME_PROTOCOL_INVALID"));
      return;
    }
    const frame = data.toString("utf8");
    const waiter = waiters.shift();
    if (waiter === undefined) queued.push(frame);
    else waiter.resolve(frame);
  };
  const onError = () => fail(new Error("TOKEN_PLAN_REALTIME_HANDSHAKE_FAILED"));
  const onClose = () => fail(new Error("TOKEN_PLAN_REALTIME_CONNECTION_CLOSED"));
  socket.on("message", onMessage);
  socket.on("error", onError);
  socket.on("close", onClose);

  function fail(error) {
    terminalError ??= error;
    while (waiters.length > 0) waiters.shift().reject(terminalError);
  }
  return {
    opened,
    dispose() {
      socket.off("message", onMessage);
      socket.off("error", onError);
      socket.off("close", onClose);
      fail(new Error("TOKEN_PLAN_REALTIME_CONNECTION_CLOSED"));
    },
    next() {
      if (queued.length > 0) return Promise.resolve(queued.shift());
      if (terminalError !== undefined) return Promise.reject(terminalError);
      return new Promise((resolveNext, rejectNext) => {
        const timer = setTimeout(() => {
          const index = waiters.findIndex(({ resolve }) => resolve === resolveNext);
          if (index >= 0) waiters.splice(index, 1);
          rejectNext(new Error("TOKEN_PLAN_REALTIME_EVENT_TIMEOUT"));
        }, TIMEOUT_MS);
        timer.unref?.();
        waiters.push({
          reject(error) {
            clearTimeout(timer);
            rejectNext(error);
          },
          resolve(value) {
            clearTimeout(timer);
            resolveNext(value);
          },
        });
      });
    },
  };
}

async function expectServerEvent(frame, expectedType) {
  let value;
  try {
    value = JSON.parse(frame);
  } catch {
    throw new Error("TOKEN_PLAN_REALTIME_PROTOCOL_INVALID");
  }
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    value.type !== expectedType ||
    value.session?.model !== MODEL
  ) throw new Error("TOKEN_PLAN_REALTIME_PROTOCOL_INVALID");
}

async function writeEvidenceAtomic(evidence) {
  await mkdir(dirname(evidencePath), { recursive: true });
  const temporaryPath = `${evidencePath}.${process.pid}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(evidence, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await rename(temporaryPath, evidencePath);
}

try {
  await verify();
} catch (error) {
  console.error(error instanceof Error ? error.message : "TOKEN_PLAN_REALTIME_VERIFICATION_FAILED");
  process.exitCode = 1;
}
