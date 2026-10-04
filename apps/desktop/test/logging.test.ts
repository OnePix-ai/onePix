import { describe, expect, it } from "vitest";

import { createLogger } from "../src/shared/logging.js";

describe("createLogger", () => {
  it("writes structured JSON with the clock and process context", () => {
    const lines: string[] = [];
    const logger = createLogger((line) => lines.push(line), {
      clock: { now: () => new Date("2026-07-11T12:34:56.000Z") },
      process: "main",
    });

    logger.info("utility.started", { pid: 42 });

    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? "")).toEqual({
      data: { pid: 42 },
      event: "utility.started",
      level: "info",
      process: "main",
      timestamp: "2026-07-11T12:34:56.000Z",
    });
  });

  it("preserves safe Error identity and message details", () => {
    const lines: string[] = [];
    const logger = createLogger((line) => lines.push(line), {
      clock: { now: () => new Date("2026-07-11T12:34:56.000Z") },
      process: "main",
    });

    logger.error(
      "desktop.bootstrap_failed",
      new TypeError("Authorization: Bearer bootstrap-secret is invalid"),
    );

    expect(JSON.parse(lines[0] ?? "").data).toEqual({
      message: "Authorization: Bearer [REDACTED] is invalid",
      name: "TypeError",
    });
    expect(lines[0]).not.toContain("bootstrap-secret");
  });

  it("recursively redacts sensitive fields in objects and arrays", () => {
    const lines: string[] = [];
    const logger = createLogger((line) => lines.push(line), {
      clock: { now: () => new Date("2026-07-11T12:34:56.000Z") },
      process: "utility",
    });

    logger.error("provider.failed", {
      apiKey: "provider-key",
      clips: [
        {
          metadata: { access_token: "access-token", title: "Opening" },
          path: "/media/opening.mov",
        },
      ],
      credentials: { password: "password", username: "editor" },
    });

    expect(JSON.parse(lines[0] ?? "").data).toEqual({
      apiKey: "[REDACTED]",
      clips: [
        {
          metadata: { access_token: "[REDACTED]", title: "Opening" },
          path: "/media/opening.mov",
        },
      ],
      credentials: "[REDACTED]",
    });
  });

  it("redacts common provider credentials at nested object and array depth", () => {
    const lines: string[] = [];
    const logger = createLogger((line) => lines.push(line), {
      clock: { now: () => new Date("2026-07-11T12:34:56.000Z") },
      process: "utility",
    });

    logger.warn("provider.credentials", {
      providers: [
        {
          aws_secret_access_key: "raw-aws-secret",
          private_key: "raw-private-key",
          proxy_password: "raw-proxy-password",
          secret_key: "raw-secret-key",
        },
        {
          headers: {
            authorization: "Bearer raw-authorization-secret",
            bearer: "raw-bearer-secret",
            cookie: "session=raw-cookie-secret",
            "set-cookie": "session=raw-set-cookie-secret",
          },
          legacy: {
            apiKey: "raw-api-key",
            password: "raw-password",
            token: "raw-token",
          },
        },
      ],
    });

    const record = JSON.parse(lines[0] ?? "") as { data: unknown };
    expect(JSON.stringify(record.data)).not.toMatch(
      /raw-aws-secret|raw-private-key|raw-proxy-password|raw-secret-key|raw-authorization-secret|raw-bearer-secret|raw-cookie-secret|raw-set-cookie-secret|raw-api-key|raw-password|raw-token/,
    );
    expect(record.data).toEqual({
      providers: [
        {
          aws_secret_access_key: "[REDACTED]",
          private_key: "[REDACTED]",
          proxy_password: "[REDACTED]",
          secret_key: "[REDACTED]",
        },
        {
          headers: {
            authorization: "[REDACTED]",
            bearer: "[REDACTED]",
            cookie: "[REDACTED]",
            "set-cookie": "[REDACTED]",
          },
          legacy: {
            apiKey: "[REDACTED]",
            password: "[REDACTED]",
            token: "[REDACTED]",
          },
        },
      ],
    });
  });

  it("sanitizes signed URLs, credential queries, and bearer values", () => {
    const lines: string[] = [];
    const logger = createLogger((line) => lines.push(line), {
      clock: { now: () => new Date("2026-07-11T12:34:56.000Z") },
      process: "utility",
    });

    logger.info("provider.urls", {
      callbackQuery: "?signature=generic-signature&token=generic-token&keep=yes",
      cookieMessage: "Cookie: session=raw-cookie-value",
      downloadUrl:
        "https://media.invalid/clip.mov?X-Amz-Signature=aws-signature&X-Amz-Credential=aws-credential&X-Amz-Security-Token=aws-token&part=1",
      message: "Authorization: Bearer bearer-value",
      setCookieMessage: "Set-Cookie: session=raw-set-cookie-value",
    });

    const serialized = lines[0] ?? "";
    expect(serialized).not.toMatch(
      /generic-signature|generic-token|raw-cookie-value|aws-signature|aws-credential|aws-token|bearer-value|raw-set-cookie-value/,
    );
    const record = JSON.parse(serialized) as { data: Record<string, string> };
    expect(record.data.callbackQuery).toContain("signature=[REDACTED]");
    expect(record.data.callbackQuery).toContain("token=[REDACTED]");
    expect(record.data.callbackQuery).toContain("keep=yes");
    expect(record.data.downloadUrl).toContain("X-Amz-Signature=[REDACTED]");
    expect(record.data.downloadUrl).toContain("part=1");
    expect(record.data.message).toBe("Authorization: Bearer [REDACTED]");
    expect(record.data.cookieMessage).toBe("Cookie: [REDACTED]");
    expect(record.data.setCookieMessage).toBe("Set-Cookie: [REDACTED]");
  });

  it("redacts Azure, Google, and URL API credentials at nested depths", () => {
    const lines: string[] = [];
    const logger = createLogger((line) => lines.push(line), {
      clock: { now: () => new Date("2026-07-11T12:34:56.000Z") },
      process: "utility",
    });

    logger.info("provider.signed-urls", {
      providers: [
        {
          azure: {
            url: "https://account.blob.core.windows.net/container/clip.mov?sv=2024-11-04&SIG=azure-secret&sp=r",
          },
        },
        {
          google: [
            "https://storage.googleapis.com/bucket/clip.mov?X-Goog-Algorithm=GOOG4-RSA-SHA256&X-Goog-Credential=google-credential&x-goog-signature=google-signature&X-Goog-Security-Token=google-token",
          ],
        },
        {
          provider: {
            url: "https://provider.invalid/resource?api_key=underscore-secret&API-KEY=hyphen-secret&keep=yes",
          },
        },
      ],
    });

    const serialized = lines[0] ?? "";
    expect(serialized).not.toMatch(
      /azure-secret|google-credential|google-signature|google-token|underscore-secret|hyphen-secret/,
    );
    const record = JSON.parse(serialized) as {
      data: { providers: Array<Record<string, unknown>> };
    };
    expect(record.data.providers).toEqual([
      {
        azure: {
          url: "https://account.blob.core.windows.net/container/clip.mov?sv=2024-11-04&SIG=[REDACTED]&sp=r",
        },
      },
      {
        google: [
          "https://storage.googleapis.com/bucket/clip.mov?X-Goog-Algorithm=GOOG4-RSA-SHA256&X-Goog-Credential=[REDACTED]&x-goog-signature=[REDACTED]&X-Goog-Security-Token=[REDACTED]",
        ],
      },
      {
        provider: {
          url: "https://provider.invalid/resource?api_key=[REDACTED]&API-KEY=[REDACTED]&keep=yes",
        },
      },
    ]);
  });

  it("does not execute accessors or serialization hooks in hostile payloads", () => {
    const lines: string[] = [];
    const logger = createLogger((line) => lines.push(line), {
      clock: { now: () => new Date("2026-07-11T12:34:56.000Z") },
      process: "utility",
    });
    let getterCalls = 0;
    let toJsonCalls = 0;
    const hostile: Record<string, unknown> = {
      apiKey: "closure-secret",
      toJSON: () => {
        toJsonCalls += 1;
        throw new Error("must not run");
      },
    };
    Object.defineProperty(hostile, "computed", {
      enumerable: true,
      get() {
        getterCalls += 1;
        throw new Error("must not run");
      },
    });

    expect(() => logger.error("provider.hostile", hostile)).not.toThrow();

    expect(getterCalls).toBe(0);
    expect(toJsonCalls).toBe(0);
    const record = JSON.parse(lines[0] ?? "") as { data: Record<string, unknown> };
    expect(record.data).toEqual({
      apiKey: "[REDACTED]",
      computed: "[ACCESSOR]",
      toJSON: "[FUNCTION]",
    });
    expect(lines[0]).not.toContain("closure-secret");
  });

  it("uses deterministic safe values for unserializable payload members", () => {
    const lines: string[] = [];
    const logger = createLogger((line) => lines.push(line), {
      clock: { now: () => new Date("2026-07-11T12:34:56.000Z") },
      process: "utility",
    });
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const throwingProxy = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error("descriptor failure with secret detail");
        },
      },
    );

    expect(() =>
      logger.debug("provider.unserializable", {
        bigint: 42n,
        circular,
        functionValue: () => "secret",
        invalidDate: new Date(Number.NaN),
        symbolValue: Symbol("secret"),
        throwingProxy,
        undefinedValue: undefined,
      }),
    ).not.toThrow();

    const record = JSON.parse(lines[0] ?? "") as { data: Record<string, unknown> };
    expect(record.data).toEqual({
      bigint: "[BIGINT]",
      circular: { self: "[CIRCULAR]" },
      functionValue: "[FUNCTION]",
      invalidDate: "[INVALID_DATE]",
      symbolValue: "[SYMBOL]",
      throwingProxy: "[UNSERIALIZABLE]",
      undefinedValue: "[UNDEFINED]",
    });
    expect(lines[0]).not.toContain("descriptor failure");
  });

  it("emits a complete fallback record when the root payload cannot be inspected", () => {
    const lines: string[] = [];
    const logger = createLogger((line) => lines.push(line), {
      clock: { now: () => new Date("2026-07-11T12:34:56.000Z") },
      process: "main",
    });
    const revoked = Proxy.revocable({ secret_key: "secret" }, {});
    revoked.revoke();

    expect(() => logger.error("payload.failed", revoked.proxy)).not.toThrow();
    expect(JSON.parse(lines[0] ?? "")).toEqual({
      data: "[UNSERIALIZABLE]",
      event: "payload.failed",
      level: "error",
      process: "main",
      timestamp: "2026-07-11T12:34:56.000Z",
    });
  });
});
