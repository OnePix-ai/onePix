import { expect, it } from "vitest";
import { creationResearchActionSchema, type CreationResearchAuthorizationV1 } from "@onepix/domain";
import { ipcChannels, ipcContract } from "../src/ipc.js";
import { freezeResearchAuthorization, researchPreferences } from "../src/settings.js";

const unlimited = { max_operations: null, max_network_requests: null, max_time_ms: null, max_bytes: null };

it("allows anonymous fetch only at public browsing scope and never widens an old grant", () => {
  const fresh = freezeResearchAuthorization({research:{scope:"browser"}}, ["exa","tavily"])!;
  expect(fresh.allowed_actions).toContain("web.fetch");
  const original = {...fresh, allowed_actions:fresh.allowed_actions.filter(item => item !== "web.fetch")};
  expect(freezeResearchAuthorization({}, ["exa","tavily"], original)).toEqual(original);
  const fetchOnly: CreationResearchAuthorizationV1 = {...fresh, allowed_actions:["web.fetch"], connectors:[]};
  expect(freezeResearchAuthorization({}, [], fetchOnly)).toEqual(fetchOnly);
  expect(freezeResearchAuthorization({research:{scope:"search"}}, ["exa"], fetchOnly)).toBeUndefined();
});

it("retains public browsing on existing installations without inventing a search connector", () => {
  expect(researchPreferences({})).toEqual({ scope: "browser", budget: unlimited });
  expect(freezeResearchAuthorization({}, [])).toEqual({
    schema_version: 1, connectors: [], network_policy: "public_only", budget: unlimited,
    allowed_actions: creationResearchActionSchema.options.filter(id => id !== "web.search"),
  });
});

it("fails closed when disabled, invalid or restricted to search without a configured service", () => {
  for (const research of [null, {}, { scope: "off" }, { scope: "unknown" }, { scope: "browser", budget: { ...unlimited, max_bytes: 0 } }]) {
    expect(freezeResearchAuthorization({ research }, ["exa"])).toBeUndefined();
  }
  expect(freezeResearchAuthorization({ research: { scope: "search" } }, [])).toBeUndefined();
  expect(freezeResearchAuthorization({ research: { scope: "search" } }, ["tavily"])).toEqual({
    schema_version: 1, connectors: ["tavily"], network_policy: "public_only", budget: unlimited,
    allowed_actions: ["web.search"],
  });
});

it("intersects requested actions and connectors, copies the grant, and takes the tighter limit per dimension", () => {
  const requested: CreationResearchAuthorizationV1 = {
    schema_version: 1, network_policy: "public_only", connectors: ["exa"], allowed_actions: ["browser.read","web.search"],
    budget: { max_operations: 4, max_network_requests: 50, max_time_ms: null, max_bytes: 1000,
      cost_policy: { kind: "bounded", max_cost_microunits: 91 } },
  };
  const settings = { research: { scope: "search", budget: { max_operations: 10, max_network_requests: 32, max_time_ms: 500, max_bytes: null } } };
  const grant = freezeResearchAuthorization(settings, ["tavily","exa"], requested);
  expect(freezeResearchAuthorization(settings, ["tavily"], requested)).toBeUndefined();
  expect(freezeResearchAuthorization({}, ["tavily"], requested)?.allowed_actions).toEqual(["browser.read"]);
  settings.research.budget.max_time_ms = 800;
  requested.connectors.push("tavily");
  expect(grant).toEqual({
    schema_version: 1, network_policy: "public_only", connectors: ["exa"], allowed_actions: ["web.search"],
    budget: { max_operations: 4, max_network_requests: 32, max_time_ms: 500, max_bytes: 1000,
      cost_policy: { kind: "bounded", max_cost_microunits: 91 } },
  });
});

it("enforces domain ceilings and rejects custom connector, cost or policy fields in ordinary settings", () => {
  const valid = (research: unknown) => ipcContract[ipcChannels.settingsUpdate].request.safeParse({ settings: {research} }).success;
  const limits = { max_operations: 1000, max_network_requests: 10_000, max_time_ms: 3_600_000, max_bytes: 1_073_741_824 };
  expect(valid({ scope:"browser", budget: limits })).toBe(true);
  for (const [key, max] of Object.entries(limits)) {
    expect(valid({scope:"search", budget:{ ...limits, [key]: max + 1 }})).toBe(false);
  }
  expect(valid({scope:"search", budget:{ ...limits, cost_policy:{kind:"unknown_allowed"} }})).toBe(false);
  expect(valid({scope:"browser", connectors:["exa"]})).toBe(false);
});
