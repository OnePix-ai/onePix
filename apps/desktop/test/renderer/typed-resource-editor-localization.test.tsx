// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { ResourceScope } from "@onepix/domain";
import type { SettingsResourceAction } from "@onepix/contracts";
import type { OnePixApi } from "../../src/preload/api.js";
import { TypedResourceEditor } from "../../src/renderer/src/features/libraries/TypedResourceEditor.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";

afterEach(cleanup);

it.each([
  { locale: "en-US", example: "Example ID", criterion: "Criterion ID", name: "Name", save: "Save" },
  { locale: "zh-CN", example: "示例标识", criterion: "条件标识", name: "名称", save: "保存" },
] as const)("edits and saves Skill identifiers through localized labels in $locale", async ({ locale, example, criterion, name, save }) => {
  const unexpected = vi.fn(async () => { throw Error("Unexpected taskResources call"); });
  const api: OnePixApi["taskResources"] = {
    settings: unexpected, list: unexpected, resolve: unexpected, read: unexpected, importKnowledge: unexpected,
    importSkill: unexpected, exportSkill: unexpected,
  };
  const scope: ResourceScope = { kind: "global" };
  const mutate = vi.fn(async (_scope: ResourceScope, _action: SettingsResourceAction) => true);
  const onSaved = vi.fn();
  render(<LocaleProvider settings={{ get: async () => ({ ui_language: locale }), update: async value => value }} systemLanguages={[locale]}>
    <TypedResourceEditor api={api} projects={[]} kind="skill" scope={scope} busy={false} mutate={mutate} onSaved={onSaved} />
  </LocaleProvider>);
  await waitFor(() => expect(document.documentElement.lang).toBe(locale));
  const exampleInput = screen.getByRole("textbox", { name: example });
  const criterionInput = screen.getByRole("textbox", { name: criterion });
  expect(screen.getAllByRole("textbox", { name: example })).toHaveLength(1);
  expect(screen.getAllByRole("textbox", { name: criterion })).toHaveLength(1);
  expect((exampleInput as HTMLInputElement).disabled).toBe(false);
  expect((criterionInput as HTMLInputElement).disabled).toBe(false);
  const user = userEvent.setup();
  await user.type(screen.getByRole("textbox", { name }), "Localized identifier method");
  await user.clear(exampleInput);
  await user.type(exampleInput, "case.changed");
  await user.clear(criterionInput);
  await user.type(criterionInput, "criterion.changed");
  await user.click(screen.getByRole("button", { name: save }));
  await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
  const [actualScope, action] = mutate.mock.calls[0]!;
  expect(actualScope).toEqual(scope);
  expect(action).toMatchObject({ kind: "save_skill", expected_revision: null, fields: { name: "Localized identifier method" } });
  if (action.kind !== "save_skill") throw Error("Expected actual save_skill action");
  expect(action.body.manifest.id).toBe(action.id);
  expect(action.body.examples).toHaveLength(1);
  expect(action.body.examples[0]?.id).toBe("case.changed");
  expect(action.body.examples[0]?.criteria).toHaveLength(1);
  expect(action.body.examples[0]?.criteria[0]?.id).toBe("criterion.changed");
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  expect(unexpected).not.toHaveBeenCalled();
  expect(screen.queryByRole("alert")).toBeNull();
});
