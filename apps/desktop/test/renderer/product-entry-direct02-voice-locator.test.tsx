// @vitest-environment happy-dom

import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { safeProviderProfileV4Schema } from "@onepix/model-ports";
import { VoiceSelect } from "../../src/renderer/src/features/providers/VoiceSelect.js";
import { directTtsProtocolBindingForProfile } from "../../../../packages/provider-adapters/src/tts/catalog.js";
import { initialCatalog } from "../../../../packages/provider-adapters/src/tts/voice-catalog.js";

const bytes = readFileSync(resolve("tests/fixtures/product-entry/direct02-chatterbox-profile.json"));
const original = JSON.parse(bytes.toString());
const profile = safeProviderProfileV4Schema.parse(original.profile);
const model = profile.models.find(value => value.model_id === "chatterbox")!;
const binding = directTtsProtocolBindingForProfile(profile);
const catalog = initialCatalog(profile, model, binding);
const require = createRequire(import.meta.url);
const playwrightRequire = createRequire(require.resolve("@playwright/test"));
const bundle = readFileSync(join(dirname(playwrightRequire.resolve("playwright-core")), "lib/coreBundle.js"), "utf8");
const literal = bundle.match(/source4 = ('(?:\\.|[^'\\])*');/);
if (!literal) throw Error("Installed Playwright injected source missing");
const source = new Function(`return ${literal[1]}`)() as string;
const module = { exports: {} as Record<string, any> };
new Function("module", `${source}\nmodule.exports.boundary = {getAriaRole, createRoleEngine};`)(module);
const { getAriaRole, createRoleEngine } = module.exports.boundary;
const setVoiceId = vi.fn();

beforeEach(() => {
  setVoiceId.mockClear();
  expect(createHash("sha256").update(bytes).digest("hex")).toBe("4745a5dae35374406b32979c78196a86d8d5acd21e0e10454669439b84b2bce5");
  expect(profile).toMatchObject({ profile_id: "provider_profile_7d2afd997a2440be8693782489", provider_id: "chatterbox-local", enabled: true });
  expect(binding.voice_catalog).toBe("validated-id");
  expect(catalog).toMatchObject({ custom_voice_id_allowed: true, catalog: { profile_id: profile.profile_id, model_id: model.model_id, voices: [] } });
  // Original providers:voices IPC was not captured. This tests the actual
  // catalogue derived from the persisted original profile, not a claimed RPC.
  if (process.env.ONEPIX_ORIGINAL_PROVENANCE_DIAGNOSTIC === "1") {
    const raw = readFileSync(original.source.path);
    expect(raw.length).toBe(original.source.bytes);
    expect(statSync(original.source.path).mode & 0o777).toBe(original.source.mode);
    expect(createHash("sha256").update(raw).digest("hex")).toBe(original.source.sha256);
    expect(JSON.parse(raw.toString()).profiles.find((value: { provider_id: string }) => value.provider_id === "chatterbox-local")).toEqual(original.profile);
  }
});
afterEach(() => { expect(setVoiceId).not.toHaveBeenCalled(); cleanup(); });

function mount(status: "loading" | "ready" = "ready", disabled = false) {
  const { container } = render(<VoiceSelect label="Voice" disabled={disabled} state={{ blocking: true, status, ...(status === "ready" ? { result: catalog } : {}), setVoiceId }} />);
  const engine = createRoleEngine(true);
  // happy-dom has no browser geometry. Role/name matching is the causal
  // boundary; actual original screenshot separately records field presence.
  return { container, query: (role: string): HTMLInputElement[] => engine.queryAll(container, `${role}[name="Voice"s][include-hidden=true]`) };
}

it("the real validated-ID custom input has Playwright combobox role and remains editable", () => {
  const { query } = mount();
  expect(query("textbox")).toEqual([]);
  const matches = query("combobox");
  expect(matches).toHaveLength(1);
  const input = matches[0]!;
  expect(input.tagName).toBe("INPUT");
  expect(getAriaRole(input)).toBe("combobox");
  expect(input.disabled).toBe(false);
  expect(input.readOnly).toBe(false);
  expect(input.list?.tagName).toBe("DATALIST");
});

it("the current digital-human helper locates that actual editable custom input", () => {
  const { query } = mount();
  const helper = readFileSync(resolve("tests/e2e/fixtures/product-entry-digital-human.ts"), "utf8");
  const role = helper.match(/getByRole\("(textbox|combobox)",\{name:"Voice",exact:true\}\)/)?.[1];
  expect(role).toBeDefined();
  const matches = query(role!);
  expect(matches, "original helper must target the actual custom voice input").toHaveLength(1);
  expect(matches[0]!.tagName).toBe("INPUT");
  expect(matches[0]!.disabled).toBe(false);
  expect(helper).toContain('expect(voice).toHaveJSProperty("tagName","INPUT")');
  expect(helper).toContain('expect(voice).toBeEditable()');
});

it("loading or disabled Voice remains unavailable for filling", () => {
  const loading = mount("loading");
  expect(loading.query("combobox")[0]!.tagName).toBe("SELECT");
  expect(loading.query("combobox")[0]!.disabled).toBe(true);
  cleanup();
  const busy = mount("ready", true);
  expect(busy.query("combobox")[0]!.tagName).toBe("INPUT");
  expect(busy.query("combobox")[0]!.disabled).toBe(true);
});
