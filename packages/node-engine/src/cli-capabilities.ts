import { createHash } from "node:crypto";
import { creationCliSchemas, type CreationCliRequest } from "@onepix/agent-execution";

export function cliCapabilities(
  input: Extract<CreationCliRequest, { command: "capabilities" }>["input"],
  ports: { render: boolean; credentials: boolean },
) {
  const describe = (id: string, available: boolean) => ({
    id, version: "1.0.0", availability: available ? "ready" : "unavailable",
  });
  const catalog = [
    ...Object.keys(creationCliSchemas).map(name => describe(name, true)),
    describe("host.render", ports.render),
    describe("host.credentials", ports.credentials),
    describe("host.browser-research", false),
    describe("host.external-search", false),
  ];
  const digest = createHash("sha256").update(JSON.stringify(catalog)).digest("hex");
  let offset = 0;
  if (input.cursor) {
    const match = new RegExp(`^${digest}:([0-9]+)$`).exec(input.cursor);
    if (!match) throw Object.assign(Error("catalog_changed"), { code: "REVISION_CONFLICT" });
    offset = Number(match[1]);
    if (!Number.isSafeInteger(offset) || offset > catalog.length) throw Error("catalog_cursor_invalid");
  }
  const next = offset + input.limit;
  return {
    status: "ready" as const,
    value: {
      items: catalog.slice(offset, next), catalog_digest: digest,
      ...(next < catalog.length ? { next_cursor: `${digest}:${next}` } : {}),
    },
  };
}
