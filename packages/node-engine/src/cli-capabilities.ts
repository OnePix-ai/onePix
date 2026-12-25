import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { creationCliSchemas, type CreationCliRequest } from "@onepix/agent-execution";

// Source checkouts do not claim the provenance of a packaged build.
declare const __ONEPIX_CLI_BUILD_INFO__: {build_commit:string|null;build_time:string};
const buildInfo=typeof __ONEPIX_CLI_BUILD_INFO__==="object" ? __ONEPIX_CLI_BUILD_INFO__ : {build_commit:null,build_time:null};
declare const __ONEPIX_CLI_BUILD_VERSION__: string;
const buildVersion: string = typeof __ONEPIX_CLI_BUILD_VERSION__ === "string"
  ? __ONEPIX_CLI_BUILD_VERSION__
  : JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")).version;

export function cliCapabilities(
  input: Extract<CreationCliRequest, { command: "capabilities" }>["input"],
  ports: { render: boolean; credentials: boolean; search?: boolean; fetch?: boolean },
) {
  const describe = (id: string, available: boolean) => ({
    id, version: "1.0.0", availability: available ? "ready" : "unavailable",
  });
  const catalog = [
    ...Object.keys(creationCliSchemas).map(name => describe(name, true)),
    describe("host.render", ports.render),
    describe("host.credentials", ports.credentials),
    describe("host.browser-research", false),
    describe("host.external-search", ports.search === true),
    describe("host.web-fetch", ports.fetch === true),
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

// Describe the port that was actually opened, never a provider secret or a user path.
export function describeCliHost(mode: "packaged" | "development", desktop: boolean,
  source: "descriptor" | "desktop" | "unavailable") {
  return {
    runtime: desktop ? "desktop" : "node", execution_mode: mode,
    build_version: buildVersion, ...buildInfo, cli_protocol:1, engine_protocol:1, configuration_source: "onepix_settings",
    credential_source: source, credentials_available: source !== "unavailable",
    ...(source === "unavailable" ? {hint: "Run preflight through the installed desktop CLI Skill with the default data root."} : {}),
  };
}
