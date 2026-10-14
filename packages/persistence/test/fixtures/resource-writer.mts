import { readFile } from "node:fs/promises";
import { z } from "zod";
import { FileResourceOwnerRepository } from "../../src/resource-owner-store.js";
import { FileResourceCommitStore } from "../../src/resource-commit-store.js";

const [mode, root, inputPath] = process.argv.slice(2);
if (!mode || !root || !inputPath) process.exit(2);
const input = JSON.parse(await readFile(inputPath, "utf8"));
if (mode === "owner") {
  const repository = new FileResourceOwnerRepository({ root, kind: "memory", body: z.object({ text: z.string().min(1) }).strict(), isSystemId: () => false, hooks: {
    afterBody: async () => {
      await new Promise<void>((resolve) => {
        process.once("message", () => resolve());
        process.send?.("ready");
      });
    },
  } });
  const result = await repository.commit(input.context, input.command);
  process.send?.({ result });
  process.disconnect?.();
} else if (mode === "afterLink" || mode === "afterLinkBeforeSync") {
  await new FileResourceCommitStore(root).append(input, { [mode]: async () => {
    process.send?.("linked");
    await new Promise<void>(() => undefined);
  } });
  process.exit(3);
} else process.exit(2);
