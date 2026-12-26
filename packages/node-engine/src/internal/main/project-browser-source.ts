import { extname } from "node:path";
import { MAX_HTML_PREVIEW_BYTES } from "@onepix/contracts";
import { isReadMethod, prepareByteRange, protocolResponse } from "./protocols/render-protocol.js";

export interface ProjectBrowserSource {
  readonly entry: string;
  /** The host checks the isolated origin before routing a request here. */
  read(request: Request): Promise<Response>;
}

interface BrowserFile {
  readonly size: number;
  read(position: number, length: number, final: boolean): Promise<Uint8Array<ArrayBuffer>>;
  close(): Promise<void>;
}

type OpenBrowserFile = (path: string, maximum: number, signal: AbortSignal) => Promise<BrowserFile>;

const mediaTypes = new Map([
  [".html", "text/html"], [".htm", "text/html"], [".css", "text/css"],
  [".js", "text/javascript"], [".mjs", "text/javascript"], [".json", "application/json"],
  [".wasm", "application/wasm"], [".webmanifest", "application/manifest+json"],
  [".txt", "text/plain; charset=utf-8"], [".md", "text/plain; charset=utf-8"],
  [".markdown", "text/plain; charset=utf-8"], [".vtt", "text/vtt"], [".srt", "text/plain; charset=utf-8"],
  [".woff", "font/woff"], [".woff2", "font/woff2"], [".ttf", "font/ttf"], [".otf", "font/otf"],
  [".png", "image/png"], [".apng", "image/apng"], [".jpg", "image/jpeg"], [".jpeg", "image/jpeg"],
  [".gif", "image/gif"], [".webp", "image/webp"], [".avif", "image/avif"], [".bmp", "image/bmp"],
  [".svg", "image/svg+xml"], [".ico", "image/x-icon"],
  [".wav", "audio/wav"], [".mp3", "audio/mpeg"], [".m4a", "audio/mp4"], [".aac", "audio/aac"],
  [".ogg", "audio/ogg"], [".opus", "audio/ogg"], [".flac", "audio/flac"], [".weba", "audio/webm"],
  [".mp4", "video/mp4"], [".m4v", "video/mp4"], [".mov", "video/quicktime"],
  [".webm", "video/webm"], [".ogv", "video/ogg"],
]);

// Each open file holds a native verifier. A page with many thumbnails should
// queue behind the active readers, never exhaust the file panel's resources.
const ACTIVE_READERS = 6;
const MAX_PENDING = 512;
const CHUNK = 256 * 1024;
const MAX_FILE_BYTES = 1024 ** 3;

export function createProjectBrowserSource(entry: string, open: OpenBrowserFile): ProjectBrowserSource {
  let available = ACTIVE_READERS;
  const pending = new Set<() => void>();
  async function acquire(signal: AbortSignal): Promise<boolean> {
    if (signal.aborted || pending.size >= MAX_PENDING) return false;
    if (available > 0) {
      available--;
      return true;
    }
    return new Promise(resolve => {
      function resume() {
        signal.removeEventListener("abort", cancel);
        resolve(true);
      }
      function cancel() {
        pending.delete(resume);
        resolve(false);
      }
      pending.add(resume);
      signal.addEventListener("abort", cancel, { once: true });
    });
  }

  function release() {
    const next = pending.values().next().value;
    if (next) {
      pending.delete(next);
      next();
    } else available++;
  }

  async function read(request: Request): Promise<Response> {
    if (!isReadMethod(request)) return protocolResponse(405);
    if (!await acquire(request.signal)) return protocolResponse(404);
    let file: BrowserFile | undefined;
    let streaming = false;
    const close = async () => {
      try { await file?.close(); }
      catch { /* The native reader may already be closed during host teardown. */ }
      finally { release(); }
    };
    try {
      request.signal.throwIfAborted();
      // Reject encoded separators before decoding
      // so the request has exactly the same path components as the URL.
      const path = new URL(request.url).pathname;
      if (!path.startsWith("/") || /%2f|%5c/iu.test(path)) return protocolResponse(404);
      const relativePath = decodeURIComponent(path.slice(1));
      const type = mediaTypes.get(extname(relativePath).toLowerCase());
      if (!type) return protocolResponse(404);
      file = await open(relativePath, type === "text/html" ? MAX_HTML_PREVIEW_BYTES : MAX_FILE_BYTES, request.signal);
      request.signal.throwIfAborted();
      const { range, headers, includeBody, status } = prepareByteRange(file.size, type, request, true);
      headers.set("X-Content-Type-Options", "nosniff");
      headers.set("Cross-Origin-Resource-Policy", "same-origin");
      if (!includeBody || !range) return new Response(null, { headers, status });
      const length = range.end - range.start + 1;
      if (length <= CHUNK) {
        const body = await file.read(range.start, length, true);
        return new Response(body, { headers, status });
      }
      const body = streamFile(file, range.start, range.end, request.signal, close);
      const response = new Response(body, { headers, status });
      streaming = true;
      return response;
    } catch {
      return protocolResponse(404);
    } finally {
      if (!streaming) await close();
    }
  }
  return Object.freeze({ entry, read });
}

function streamFile(file: BrowserFile, start: number, end: number, signal: AbortSignal, close: () => Promise<void>) {
  let offset = start;
  let closing: Promise<void> | undefined;
  let control: ReadableStreamDefaultController<Uint8Array>;
  const idle = setTimeout(abort, 60_000).unref();
  function finish() {
    clearTimeout(idle);
    signal.removeEventListener("abort", abort);
    return closing ??= close();
  }
  function abort() {
    control.error(new Error("Browser resource unavailable"));
    void finish();
  }
  return new ReadableStream<Uint8Array>({
    start(controller) {
      control = controller;
      signal.addEventListener("abort", abort, { once: true });
    },
    async pull(controller) {
      try {
        const length = Math.min(CHUNK, end + 1 - offset);
        const final = offset + length > end;
        const chunk = await file.read(offset, length, final);
        if (closing) return;
        controller.enqueue(chunk);
        offset += length;
        idle.refresh();
        if (final) {
          controller.close();
          await finish();
        }
      } catch { abort(); }
    },
    cancel: finish,
  });
}
