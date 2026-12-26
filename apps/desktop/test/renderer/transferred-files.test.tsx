// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { TaskAgentFileReference } from "@onepix/domain";
import type { OnePixApi } from "../../src/preload/api.js";
import { useTransferredFiles } from "../../src/renderer/src/features/tasks/useTransferredFiles.js";

afterEach(cleanup);

const notes = new File(["scene"], "notes.md", { type: "text/markdown" });
const scope = { kind: "global" } as const;
function ref(index: number): TaskAgentFileReference {
  const id = index.toString(16);
  return {
    schema_version: 1, id: "agent_file_" + id.padStart(32, "0"),
    kind: "text", display_name: notes.name, digest: id.padStart(64, "0"), scope,
  };
}

function intake(captureAttachment: OnePixApi["project"]["captureAttachment"], references: TaskAgentFileReference[] = []) {
  const project = {captureAttachment} as OnePixApi["project"];
  const save = vi.fn(async () => true);
  const hook = renderHook((session: string) => useTransferredFiles({
    project, scope, session, locked: false, references, save, images: [], addImages: vi.fn(),
  }), {initialProps: "first"});
  return {...hook, save};
}

it("drops a late result when the user switches conversations in the same project", async () => {
  let resolve!: (value: {status: "ready"; reference: TaskAgentFileReference}) => void;
  const capture = vi.fn(() => new Promise<{status: "ready"; reference: TaskAgentFileReference}>(done => { resolve = done; }));
  const {result, rerender, save} = intake(capture);
  let pending!: Promise<void>;
  act(() => { pending = result.current.onFiles([notes, notes], new Set()); });
  expect(result.current.blocked).toBe(true);
  rerender("other");
  await act(async () => { resolve({status:"ready", reference:ref(1)}); await pending; });
  expect(capture).toHaveBeenCalledOnce();
  expect(save).not.toHaveBeenCalled();
  expect(result.current.blocked).toBe(false);
  expect(result.current.previewFiles.size).toBe(0);
});

it("counts existing references and duplicates before admitting a batch at the limit", async () => {
  const existing = Array.from({length: 15}, (_, i) => ref(i));
  const duplicate = {...ref(96), digest:ref(0).digest};
  const capture = vi.fn().mockResolvedValueOnce({status:"ready", reference:duplicate})
    .mockResolvedValueOnce({status:"ready",reference:ref(15)});
  const {result, save} = intake(capture, existing);
  await act(async () => result.current.onFiles([notes, notes, notes], new Set()));
  expect(capture).toHaveBeenCalledTimes(2);
  expect(save).toHaveBeenCalledExactlyOnceWith([...existing, ref(15)]);
  expect(result.current.blocked).toBe(true);
  expect(result.current.importing).toBe(false);
});
