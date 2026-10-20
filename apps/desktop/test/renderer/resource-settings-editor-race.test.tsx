// @vitest-environment happy-dom
import { act, cleanup, createEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { knowledgeResourceBodySchema, memoryResourceBodySchema } from "@onepix/library-management";
import { useLayoutEffect, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";

import type { ResourceSettingsProps, SettingsRecord } from "../../src/renderer/src/features/libraries/ResourceSettingsData.js";
import { ResourceSettingsEditor } from "../../src/renderer/src/features/libraries/ResourceSettingsEditor.js";
import { renderSettings, settingsFixture } from "./settings-resource-fixture.js";

afterEach(cleanup);

it.each(["knowledge", "memory"] as const)("preserves an early cleared %s draft before mount hydration finishes", async kind => {
  const fixture = settingsFixture(kind);
  const record: SettingsRecord = {
    descriptor: fixture.descriptor,
    body: kind === "knowledge"
      ? knowledgeResourceBodySchema.parse(fixture.body)
      : memoryResourceBodySchema.parse(fixture.body),
  };
  const mutate = vi.fn(async () => false);
  function EarlyEditor({ api, projects }: ResourceSettingsProps) {
    useLayoutEffect(() => {
      // An edit may arrive after the form commits and before passive hydration.
      const input = document.querySelector("textarea")!;
      input.dispatchEvent(createEvent.change(input, { target: { value: "" } }));
    }, []);
    return <ResourceSettingsEditor api={api} projects={projects}
      kind={kind === "knowledge" ? "collection" : "memory"} record={record}
      scope={{ kind: "global" }} collections={[]} busy={false}
      mutate={mutate} onSaved={() => undefined} />;
  }
  await act(async () => { renderSettings(EarlyEditor, fixture.api); });
  await waitFor(() => expect(screen.getByRole("button", { name: "校验" }).hasAttribute("disabled")).toBe(true));
  const field = screen.getByRole("textbox", { name: kind === "knowledge" ? "说明" : "内容" }) as HTMLTextAreaElement;
  expect(field.value).toBe("");
  const user = userEvent.setup();
  await user.type(field, "新的内容");
  await user.click(screen.getByRole("button", { name: kind === "knowledge" ? "保存" : "保存记忆" }));
  expect(mutate).toHaveBeenCalledExactlyOnceWith({ kind: "global" }, expect.objectContaining({
    kind: kind === "knowledge" ? "save_collection" : "save_memory",
    expected_revision: 0,
    ...(kind === "knowledge" ? { description: "新的内容" } : { content: "新的内容" }),
  }));
});

it.each(["saved", "discarded"] as const)("accepts later resource refreshes after a %s draft", async outcome => {
  const fixture = settingsFixture("knowledge");
  const original: SettingsRecord = { descriptor: fixture.descriptor, body: knowledgeResourceBodySchema.parse(fixture.body) };
  const fresh = (revision: number, description: string): SettingsRecord => ({
    descriptor: { ...fixture.descriptor, ref: { ...fixture.descriptor.ref, revision, digest: String(revision).repeat(64) } },
    body: knowledgeResourceBodySchema.parse({ schema_version: 1, subtype: "collection", description }),
  });
  const current = fresh(1, "当前资料说明"), next = fresh(2, "下一版资料说明");
  const mutate = vi.fn(async () => true);
  function RefreshableEditor({ api, projects }: ResourceSettingsProps) {
    const [record, setRecord] = useState(original);
    return <>
      <button type="button" onClick={() => setRecord(current)}>载入当前资料</button>
      <button type="button" onClick={() => setRecord(next)}>载入下一版资料</button>
      <ResourceSettingsEditor api={api} projects={projects} kind="collection" record={record}
        scope={{ kind: "global" }} collections={[]} busy={false}
        mutate={mutate} onSaved={() => undefined} />
    </>;
  }
  await act(async () => { renderSettings(RefreshableEditor, fixture.api); });
  const user = userEvent.setup(), field = screen.getByRole("textbox", { name: "说明" }) as HTMLTextAreaElement;
  await user.clear(field);
  await user.type(field, "保留草稿");
  if (outcome === "saved") {
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(mutate).toHaveBeenCalledExactlyOnceWith({ kind: "global" }, expect.objectContaining({ description: "保留草稿", expected_revision: 0 }));
  }
  await user.click(screen.getByRole("button", { name: "载入当前资料" }));
  if (outcome === "discarded") {
    expect(field.value).toBe("保留草稿");
    await user.click(screen.getByRole("button", { name: "使用当前值" }));
    expect(mutate).not.toHaveBeenCalled();
  }
  await waitFor(() => expect(field.value).toBe("当前资料说明"));
  await user.click(screen.getByRole("button", { name: "载入下一版资料" }));
  await waitFor(() => expect(field.value).toBe("下一版资料说明"));
});
