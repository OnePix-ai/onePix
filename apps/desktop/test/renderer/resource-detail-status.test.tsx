// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ResourceDescriptor } from "@onepix/domain";
import { knowledgeResourceBodySchema, memoryResourceBodySchema, skillResourceBodySchema } from "@onepix/library-management";
import { resourceDescriptor, taskResourceApi } from "../task-resource-fixtures.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";
import { ResourceSettingsEditor } from "../../src/renderer/src/features/libraries/ResourceSettingsEditor.js";
import { TypedResourceEditor } from "../../src/renderer/src/features/libraries/TypedResourceEditor.js";
import type { SettingsRecord } from "../../src/renderer/src/features/libraries/ResourceSettingsData.js";
import { LibraryWorkbench } from "../../src/renderer/src/features/libraries/LibraryWorkbench.js";
import { ResourceDiagnostics } from "../../src/renderer/src/features/libraries/ResourceDetailStatus.js";
import type { OnePixApi } from "../../src/preload/api.js";
import { source } from "../../../../packages/resources/test/style-profile-fixture.js";

afterEach(cleanup);

const skill = skillResourceBodySchema.parse({ schema_version: 1, manifest: { schema_version: 2, id: "skill.test", version: "1.0.0", description: "Test", capabilities: ["text"], dependencies: { commands: [], skills: [] }, permissions: { browser: false, scripts: false, credential_slots: [], network_hosts: [], workspace_prefixes: [] }, execution: { worker_role: "editor", max_turns: 1, max_retries: 0, completion_artifact_kinds: ["text"] } }, markdown: "---\nname: skill.test\ndescription: Test\n---\nInstructions", files: [], resource_dependencies: [], examples: [{ id: "one", input: "Input", execution: { kind: "text" }, criteria: [{ id: "result", instruction: "Result" }] }] });
const storageIssue = "Template bundle storage verification failed";

function show(locale: "zh-CN" | "en-US", kind: ResourceDescriptor["ref"]["kind"], descriptor: ResourceDescriptor, body?: SettingsRecord["body"], extras?: Pick<SettingsRecord, "skill_trials">, api: OnePixApi["taskResources"] = taskResourceApi()) {
  const record: SettingsRecord = { descriptor, body: body ?? (kind === "skill" ? skill : kind === "style" ? { schema_version: 2, style_type: "art", description: storageIssue, spec: { schema_version: 1, medium: "watercolor", palette: "", texture: "", lighting: "", details: "", reference_images: [], native_preset: null, policy: { importance: "preferred", mechanisms: ["prompt-guidance"] } } } : kind === "memory" ? memoryResourceBodySchema.parse({ schema_version: 1, preference_key: "language", content: storageIssue, basis: "inferred", evidence: [{ kind: "inference", rationale: "Observed" }], merged_sources: [] }) : knowledgeResourceBodySchema.parse({ schema_version: 1, subtype: "collection", description: storageIssue })), ...extras };
  const common = { api, projects: [], record, scope: descriptor.ref.scope, busy: false, mutate: vi.fn(async () => true), onSaved: vi.fn() };
  return render(<LocaleProvider systemLanguages={[locale]} settings={{ get: async () => ({ ui_language: locale }), update: async value => value }}>
    {kind === "style" || kind === "skill" ? <TypedResourceEditor {...common} kind={kind} onUseStyle={vi.fn()} /> : <ResourceSettingsEditor {...common} kind={kind === "memory" ? "memory" : body && "subtype" in body && body.subtype === "document" ? "document" : "collection"} collections={[]} />}
  </LocaleProvider>);
}

it.each([
  ["unverified", "not_required", "待校验", "无需索引", "Not verified", "Not required"],
  ["pending", "pending", "进行中", "准备中", "In progress", "Preparing"],
  ["passed", "ready", "已通过", "已就绪", "Passed", "Ready"],
  ["failed", "failed", "未通过", "未就绪", "Failed", "Failed"],
] as const)("translates %s validation and %s projection in every resource detail", async (validation, projection, zhValidation, zhProjection, enValidation, enProjection) => {
  for (const locale of ["zh-CN", "en-US"] as const) for (const kind of ["memory", "knowledge", "skill", "style"] as const) {
    const base = resourceDescriptor(`${kind}.test`, kind);
    const descriptor = { ...base, origin: "system" as const, system_protected: true, status: { ...base.status, effective_ref: validation === "passed" ? base.ref : null, validation: { ...base.status.validation, state: validation }, projection: { ...base.status.projection, state: projection } } };
    show(locale, kind, descriptor);
    const status = locale === "zh-CN" ? `已保存版本 2 · 校验 ${zhValidation} · 索引 ${zhProjection}` : `Saved revision 2 · validation ${enValidation} · index ${enProjection}`;
    expect(await screen.findByText(status)).toBeDefined();
    expect(screen.getByText(locale === "zh-CN" ? /^来源：内置/ : /^Origin: Built in/)).toBeDefined();
    if (validation !== "passed") expect(screen.queryByRole("button", { name: locale === "zh-CN" ? "用于任务" : "Use in task" })).toBeNull();
    cleanup();
  }
});

it.each(["zh-CN", "en-US"] as const)("explains a bundle verification failure while preserving exact diagnostics and authored content in %s", async locale => {
  const base = resourceDescriptor("style.failed", "style");
  const diagnostic = `BundleStorageError: ${storageIssue}`;
  show(locale, "style", { ...base, origin: "system", system_protected: true, status: { ...base.status, effective_ref: null, validation: { ...base.status.validation, state: "failed", issues: [diagnostic, `Provider says: ${storageIssue}`] } } });
  expect(await screen.findByText(locale === "zh-CN" ? "无法校验此资源所需的文件。请刷新资源；若仍失败，请更新或重新安装 onePix 后重试。" : "Required resource files could not be verified. Refresh resources; if the problem persists, update or reinstall onePix and try again.")).toBeDefined();
  const raw = screen.getByText(diagnostic);
  const details = raw.closest("details");
  expect(details).not.toBeNull();
  expect(details?.open).toBe(false);
  fireEvent.click(details!.querySelector("summary")!);
  expect(details?.open).toBe(true);
  expect(raw.textContent).toBe(diagnostic);
  expect(screen.getByText(`Provider says: ${storageIssue}`).closest("details")).toBeNull();
  expect((screen.getByRole("textbox", { name: locale === "zh-CN" ? "描述" : "Description" }) as HTMLTextAreaElement).value).toBe(storageIssue);
});

it.each([
  ["user", "人工添加", "Human added"], ["agent", "Agent 添加", "Agent added"],
] as const)("translates the %s origin and memory evidence", async (origin, zh, en) => {
  for (const locale of ["zh-CN", "en-US"] as const) {
    show(locale, "memory", { ...resourceDescriptor("memory.test", "memory"), origin });
    expect(await screen.findByText(locale === "zh-CN" ? `来源：${zh} · 推断偏好 · 推断依据` : `Origin: ${en} · Inferred preference · Inference`)).toBeDefined();
    cleanup();
  }
});

it.each(["zh-CN", "en-US"] as const)("translates Skill trial states and action results in %s", async locale => {
  const descriptor = resourceDescriptor("skill.test", "skill");
  show(locale, "skill", descriptor, skill, { skill_trials: [{ schema_version: 1, trial_id: `trial_${"a".repeat(32)}`, candidate_ref: { ...descriptor.ref, kind: "skill" }, state: "awaiting_evidence", issues: [], evidence: [{ action_event_id: "original_action", command: "web.search", status: "succeeded" }] }] });
  expect(await screen.findByText(locale === "zh-CN" ? "试验 等待证据" : "Trial Awaiting evidence")).toBeDefined();
  expect(screen.getByText(locale === "zh-CN" ? /web.search · 已完成/ : /web.search · Succeeded/)).toBeDefined();
});

it("keeps unknown diagnostics literal even when they name object properties", () => {
  render(<ResourceDiagnostics issues={["constructor", "__proto__", "toString"]} />);
  expect(screen.getByText("constructor").closest("details")).toBeNull();
  expect(screen.getByText("__proto__").closest("details")).toBeNull();
  expect(screen.getByText("toString").closest("details")).toBeNull();
});

it.each(["zh-CN", "en-US"] as const)("explains resource command failures on the existing workbench in %s", async locale => {
  render(<LocaleProvider systemLanguages={[locale]} settings={{ get: async () => ({ ui_language: locale }), update: async value => value }}>
    <LibraryWorkbench heading="Resources" actions={null} detail={null} filters={null} list={null} loading={false} search="" onSearchChange={() => {}} error="Error: revision_conflict" />
  </LocaleProvider>);
  expect(await screen.findByText(locale === "zh-CN" ? "资源已有更新版本，请比较后再保存保留的草稿。" : "A newer resource revision is available. Compare it before saving the retained draft.")).toBeDefined();
  expect(screen.getByRole("alert").querySelector("details")?.textContent).toContain("Error: revision_conflict");
});

it("announces actionable preview diagnostics while keeping the verified style usable", async () => {
  const descriptor = { ...resourceDescriptor("style.preview", "style"), origin: "system" as const, system_protected: true };
  const api = taskResourceApi();
  api.settings = async ({ action }) => {
    if (action.kind !== "style_preview_media") throw Error(`Unexpected ${action.kind}`);
    return { kind: "settings", value: { kind: "style_preview_unavailable", state: "missing", issues: [storageIssue] } };
  };
  show("zh-CN", "style", descriptor, source().body, undefined, api);
  const message = await screen.findByText(/^无法校验此资源所需的文件/u);
  const status = message.closest('[role="status"]');
  expect(status).not.toBeNull();
  expect(status?.textContent).not.toContain("当前版本不可用");
  expect(screen.getByText("已启用 · 可用")).toBeDefined();
  expect((screen.getByRole("button", { name: "用于任务" }) as HTMLButtonElement).disabled).toBe(false);
});
