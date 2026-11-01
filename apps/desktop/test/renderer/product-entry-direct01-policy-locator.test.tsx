import {openCreationDetails} from "../creation-detail-fixtures.js";
import {LocaleProvider} from "../../src/renderer/src/localization/LocaleProvider.js";
// @vitest-environment happy-dom

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TaskSessionDetailViewV1 } from "@onepix/contracts";
import type { TaskSessionApi } from "../../src/preload/task-session-api.js";
import { CreationWork } from "../../src/renderer/src/features/tasks/CreationWork.js";

const bytes = readFileSync(resolve("tests/fixtures/product-entry/direct01-completed-policy-detail.json"));
const original = JSON.parse(bytes.toString());
const detail = original.response.response.value as TaskSessionDetailViewV1;
const require = createRequire(import.meta.url);
const playwrightRequire = createRequire(require.resolve("@playwright/test"));
// Execute the installed Playwright label/CSS engines, not Testing Library's
// distinct label-text algorithm. This does not start a browser or product host.
const bundle = readFileSync(join(dirname(playwrightRequire.resolve("playwright-core")), "lib/coreBundle.js"), "utf8");
const injectedLiteral = bundle.match(/source4 = ('(?:\\.|[^'\\])*');/);
if (!injectedLiteral) throw Error("Installed Playwright injected source missing");
const injectedSource = new Function(`return ${injectedLiteral[1]}`)() as string;
const injectedModule = { exports: {} as Record<string, any> };
new Function("module", `${injectedSource}\nmodule.exports.boundary = {InjectedScript, SelectorEvaluatorImpl, getElementLabels, parseCSS, customCSSNames};`)(injectedModule);
const { InjectedScript, SelectorEvaluatorImpl, getElementLabels, parseCSS, customCSSNames } = injectedModule.exports.boundary;
const policySelector = 'select:has(option[value="direct"]):has(option[value="plan_review"]):has(option[value="interactive"])';
const effects = vi.fn();

beforeEach(() => {
  effects.mockClear();
  expect(createHash("sha256").update(bytes).digest("hex")).toBe("693db08809b22cba808908fb255e7be9ea9e9a5aeaa7123ffc5c376334a900f2");
  expect(original.response).toMatchObject({ id: 45, channel: "task-session:get", at: 1791360401335 });
  expect(detail.creation).toMatchObject({ current_mode: "direct", current_stage: "final", document_revision: 3 });
  expect(detail.runs).toHaveLength(1);
  expect(detail.runs[0]).toMatchObject({ selected: true, status: "completed", artifact_available: true });
  if (process.env.ONEPIX_ORIGINAL_PROVENANCE_DIAGNOSTIC === "1") {
    const { readJsonl } = require(resolve("tests/e2e/fixtures/product-entry-jsonl.cjs")) as { readJsonl(path: string): string };
    const raw = Buffer.from(readJsonl(original.source.path));
    expect(raw.length).toBe(original.source.logical_bytes);
    expect(createHash("sha256").update(raw).digest("hex")).toBe(original.source.logical_sha256);
    expect(raw.toString().trim().split("\n").map(line => JSON.parse(line)).find(row => row.event === "response" && row.id === 45)).toEqual(original.response);
  }
});
afterEach(() => { expect(effects).not.toHaveBeenCalled(); cleanup(); });

function mount(busy = false) {
  const api = new Proxy({}, { get: () => effects }) as TaskSessionApi;
  // Adapt only the captured document discriminator; provenance bytes and their hash stay untouched.
  const { container } = render(<ChineseWork api={api} detail={{...detail,creation_document:{...detail.creation_document!,work_kind:"video"} as NonNullable<TaskSessionDetailViewV1["creation_document"]>}} busy={busy} apply={effects} onFeedback={effects} />);
  openCreationDetails();
  const work = document.querySelector<HTMLElement>("dialog .creation-work")!;
  expect(work).not.toBeNull();
  const evaluator = new SelectorEvaluatorImpl();
  const labels = InjectedScript.prototype._createInternalLabelEngine.call({ _evaluator: evaluator });
  const css = (scope: Element, selector: string): HTMLSelectElement[] => evaluator.query({ scope, pierceShadow: true }, parseCSS(selector, customCSSNames).selector);
  return { container, work, labels, css };
}

it("the actual completed control is present/enabled but Playwright's exact nested-label match rejects it", () => {
  const { work, labels, css } = mount();
  const [policy] = css(work, policySelector);
  expect(css(work, policySelector)).toHaveLength(1);
  expect(policy!.disabled).toBe(false);
  expect(policy!.value).toBe("direct");
  expect([...policy!.options].map(option => [option.value, option.textContent])).toEqual([["direct", "一键完成"], ["plan_review", "计划批准后执行"], ["interactive", "逐阶段审阅"]]);
  expect(getElementLabels(new Map(), policy)[0].normalized).toBe("推进方式一键完成计划批准后执行逐阶段审阅");
  expect(labels.queryAll(work, '"推进方式"s')).toEqual([]);
  expect(labels.queryAll(work, '"推进方式"i')).toEqual([policy]);
});

it("the current original spec uniquely locates the same policy control within Current Work", () => {
  const { container, work, labels, css } = mount();
  const decoy = document.createElement("select");
  for (const value of ["direct", "plan_review", "interactive"]) { const option = document.createElement("option"); option.value = value; decoy.append(option); }
  container.append(decoy);
  const source = readFileSync(resolve("tests/e2e/product-entry-quick.electron.spec.ts"), "utf8");
  const statement = source.match(/await (?:page\.getByLabel\("推进方式",\{exact:true\}\)|work\.locator\('[^']+'\))\.selectOption\("interactive"\);/)?.[0];
  expect(statement).toBeDefined();
  const matches = statement!.includes("getByLabel") ? labels.queryAll(document, '"推进方式"s') : css(work, statement!.match(/work\.locator\('([^']+)'\)/)![1]!);
  expect(matches, "actual original policy locator must resolve exactly one enabled Current Work control").toHaveLength(1);
  expect(matches[0]).toBe(work.querySelector("select"));
  expect(matches[0].disabled).toBe(false);
  expect(matches).not.toContain(decoy);
});

it("the same scoped locator preserves the actual busy control's disabled state", () => {
  const { work, css } = mount(true);
  const matches = css(work, policySelector);
  expect(matches).toHaveLength(1);
  expect(matches[0]!.disabled).toBe(true);
});

function ChineseWork(props:Parameters<typeof CreationWork>[0]){return <LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async next=>next}} systemLanguages={["zh-CN"]}><CreationWork {...props}/></LocaleProvider>;}
