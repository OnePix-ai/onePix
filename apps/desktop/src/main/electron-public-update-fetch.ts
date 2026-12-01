import { Readable } from "node:stream";
import { net } from "electron";

/** Use the system proxy while letting the updater validate each download hop. */
export const electronPublicUpdateFetch: typeof fetch = async (input, options) => {
  if (typeof input !== "string") throw new TypeError("Public updates require a URL string");
  const signal = options?.signal;
  signal?.throwIfAborted();

  return new Promise<Response>((resolve, reject) => {
    const redirect = options?.redirect === "manual" ? "manual" : "error";
    const request = net.request({
      url: input,
      headers: Object.fromEntries(new Headers(options?.headers)),
      partition: "onepix-public-updates",
      bypassCustomProtocolHandlers: true,
      cache: "no-store",
      credentials: "omit",
      redirect,
    });
    let body: Readable | undefined;
    const onAbort = () => {
      body?.destroy(signal?.reason);
      request.abort();
      reject(signal?.reason);
    };
    const removeAbortListener = () => signal?.removeEventListener("abort", onAbort);
    request.once("close", removeAbortListener);
    request.on("error", reject);
    if (redirect === "manual") {
      request.once("redirect", (status, _method, location) => {
        resolve(new Response(null, { status, headers: { location } }));
        request.abort();
      });
    }
    request.once("response", incoming => {
      const status = incoming.statusCode;
      try {
        const headers = new Headers();
        for (const [name, values] of Object.entries(incoming.headers)) {
          for (const value of Array.isArray(values) ? values : [values]) headers.append(name, value);
        }
        if (status !== 200) {
          resolve(new Response(null, { status, headers }));
          request.abort();
          return;
        }

        // Electron's IncomingMessage implements Readable, but its types omit that base class.
        const stream = incoming as typeof incoming & Readable;
        body = stream;
        stream.once("close", () => {
          removeAbortListener();
          if (!stream.readableEnded && !signal?.aborted) request.abort();
        });
        const bytes = Readable.toWeb(stream, {
          strategy: { highWaterMark: stream.readableHighWaterMark, size: (chunk: Uint8Array) => chunk.byteLength },
        }) as ReadableStream<Uint8Array>;
        resolve(new Response(bytes, { status, headers }));
      } catch (error) {
        reject(error);
        request.abort();
      }
    });
    signal?.addEventListener("abort", onAbort, { once: true });
    request.end();
  });
};
