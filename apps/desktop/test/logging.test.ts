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
});
