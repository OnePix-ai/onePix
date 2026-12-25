import { expect, it } from "vitest";
import { discoverSkills } from "../src/skills.js";

const globalSkill = { id: "scene_notes.v2", description: "Continuity", priority: "global" } as const;
const override = { ...globalSkill, priority: "project", whenToUse: "连续运镜" } as const;
const signal = new AbortController().signal;

it("resolves project and global skills by identity, preserving exact IDs outside the DSH name grammar", async () => {
  const winners = await discoverSkills([globalSkill, override, { ...globalSkill, id: "scene-notes-v2" }], signal);
  expect(winners).toEqual(new Map([[1, { whenToUse: "连续运镜" }], [2, {}]]));
});

it("honors user defaults and keeps both explicitly selected namesakes", async () => {
  const preferred = { ...globalSkill, priority: "default" } as const;
  expect(await discoverSkills([override, preferred], signal)).toEqual(new Map([[1, {}]]));
  const selected = [globalSkill, override].map(skill => ({ ...skill, priority: "explicit" as const }));
  expect((await discoverSkills(selected, signal)).size).toBe(2);
});

it("isolates concurrent catalogs and aborts without mounting a personal skill directory", async () => {
  const [left, right] = await Promise.all([discoverSkills([globalSkill], signal), discoverSkills([override], signal)]);
  expect(left).toEqual(new Map([[0, {}]]));
  expect(right).toEqual(new Map([[0, { whenToUse: "连续运镜" }]]));
  await expect(discoverSkills([override], AbortSignal.abort(Error("cancelled")))).rejects.toThrow("cancelled");
});
