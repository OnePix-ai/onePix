// @vitest-environment happy-dom

import type { ModelTextSettings } from "@onepix/model-ports";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ModelCapabilityFields } from "../../src/renderer/src/features/settings/ModelCapabilityFields.js";

afterEach(cleanup);

it("keeps automatic adaptation distinct from an explicit provider default", async () => {
  const saved = vi.fn();
  function Editor() {
    const [value, setValue] = useState<ModelTextSettings>({ model_id: "planning-model", reasoning_capability: null });
    return <ModelCapabilityFields value={value} disabled={false} onChange={patch => {
      setValue({ ...value, ...patch });
      saved(patch);
    }} />;
  }

  render(<Editor />);
  const control = screen.getByLabelText("Thinking interface");
  expect(screen.getByRole("option", { name: "Automatic adaptation" })).toHaveProperty("selected", true);
  await userEvent.selectOptions(control, "reasoning-effort");
  expect(screen.getByLabelText("JSON and thinking")).toBeDefined();

  await userEvent.selectOptions(control, "provider-default");
  expect(saved).toHaveBeenLastCalledWith({ reasoning_capability: { schema_version: 1, dialect: "provider-default" } });
  expect(screen.queryByLabelText("JSON and thinking")).toBeNull();

  await userEvent.selectOptions(control, screen.getByRole("option", { name: "Automatic adaptation" }));
  expect(saved).toHaveBeenLastCalledWith({ reasoning_capability: null });
});
