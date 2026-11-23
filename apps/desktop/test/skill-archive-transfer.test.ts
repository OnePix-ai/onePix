import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TaskResourceInput, TaskResourceResult } from "@onepix/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SkillArchiveTransfer } from "../src/main/skill-archive-transfer.js";
import { resourceDescriptor } from "./task-resource-fixtures.js";

const workspace = { kind: "workspace" } as const;
const projectId = `project_${"a".repeat(26)}`;
const ref = { id: "portable-skill", kind: "skill", scope: { kind: "project", project_id: projectId }, revision: 2, digest: "b".repeat(64) } as const;
const bytes = Buffer.from("UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==", "base64");
const roots: string[] = [];

async function folder() {
  const path = await mkdtemp(join(tmpdir(), "onepix-skill-transfer-"));
  roots.push(path);
  return path;
}

afterEach(async () => Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))));

function harness() {
  const selectImport = vi.fn<() => Promise<string | undefined>>();
  const selectExport = vi.fn<(name: string) => Promise<string | undefined>>();
  const invoke = vi.fn<(input: TaskResourceInput, signal: AbortSignal) => Promise<TaskResourceResult>>();
  return { selectImport, selectExport, invoke, transfer: new SkillArchiveTransfer({ selectImport, selectExport, invoke }) };
}

describe("native Agent Skills archive transfer", () => {
  it("returns cancellation without sending data to the utility", async () => {
    const { selectImport, invoke, transfer } = harness();
    selectImport.mockResolvedValue(undefined);
    await expect(transfer.import({ target: workspace }, new AbortController().signal)).resolves.toEqual({ kind: "cancelled" });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("sends selected .skill bytes without the local path and preserves a name conflict", async () => {
    const { selectImport, invoke, transfer } = harness();
    const source = join(await folder(), "selected.skill");
    await writeFile(source, bytes);
    selectImport.mockResolvedValue(source);
    invoke.mockResolvedValue({ kind: "error", code: "name_conflict" });
    const signal = new AbortController().signal;
    await expect(transfer.import({ target: workspace }, signal)).resolves.toEqual({ kind: "error", code: "name_conflict" });
    expect(invoke).toHaveBeenCalledExactlyOnceWith({ kind: "import_skill", target: workspace, base64: bytes.toString("base64") }, signal);
  });

  it("rejects a linked file and an archive over the input bound before invoking the utility", async () => {
    const { selectImport, invoke, transfer } = harness();
    const root = await folder();
    const oversized = join(root, "large.zip");
    const linked = join(root, "linked.zip");
    await writeFile(oversized, Buffer.alloc(6 * 1024 * 1024 + 1));
    await symlink(oversized, linked);
    selectImport.mockResolvedValueOnce(linked).mockResolvedValueOnce(oversized);
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(transfer.import({ target: workspace }, new AbortController().signal)).resolves.toMatchObject({ kind: "error" });
    }
    expect(invoke).not.toHaveBeenCalled();
  });

  it("returns only the imported skill descriptor from the selected workspace", async () => {
    const { selectImport, invoke, transfer } = harness();
    const source = join(await folder(), "selected.zip");
    await writeFile(source, bytes);
    selectImport.mockResolvedValue(source);
    const descriptor = resourceDescriptor("portable-skill");
    invoke.mockResolvedValue({ kind: "import_skill", descriptor });
    const signal = new AbortController().signal;
    await expect(transfer.import({ target: workspace }, signal)).resolves.toEqual({ kind: "import", descriptor });
    await expect(transfer.import({ target: { ...workspace, project_id: projectId } }, signal)).resolves.toEqual({ kind: "error", code: "unavailable" });
  });

  it("exports from the exact version's scope and atomically saves at the selected destination", async () => {
    const { selectExport, invoke, transfer } = harness();
    const destination = join(await folder(), "saved.zip");
    await writeFile(destination, "old archive");
    invoke.mockResolvedValue({ kind: "export_skill", name: "portable-skill", base64: bytes.toString("base64") });
    selectExport.mockResolvedValue(destination);
    const signal = new AbortController().signal;
    await expect(transfer.export({ ref }, signal)).resolves.toEqual({ kind: "export" });
    expect(invoke).toHaveBeenCalledExactlyOnceWith({ kind: "export_skill", target: { kind: "workspace", project_id: projectId }, ref }, signal);
    expect(selectExport).toHaveBeenCalledWith("portable-skill.zip");
    expect(await readFile(destination)).toEqual(bytes);
  });

  it("rejects an invalid export name before opening the save dialog", async () => {
    const { selectExport, invoke, transfer } = harness();
    invoke.mockResolvedValue({ kind: "export_skill", name: "../breakout", base64: bytes.toString("base64") });
    await expect(transfer.export({ ref }, new AbortController().signal)).resolves.toEqual({ kind: "error", code: "unavailable" });
    expect(selectExport).not.toHaveBeenCalled();
  });
});
