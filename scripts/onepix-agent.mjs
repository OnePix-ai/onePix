import { open } from "node:fs/promises";

import { runAgentCli } from "@onepix/agent-execution";

process.exitCode = await runAgentCli(process.argv.slice(2), {
  async readText(path, maxBytes) {
    const handle = await open(path, "r");
    try {
      const metadata = await handle.stat();
      if (!metadata.isFile() || metadata.size > maxBytes) {
        throw new Error("Agent run request exceeds the CLI byte limit");
      }
      const bytes = await handle.readFile();
      if (bytes.byteLength > maxBytes) {
        throw new Error("Agent run request exceeds the CLI byte limit");
      }
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } finally {
      await handle.close();
    }
  },
  stderr: (value) => process.stderr.write(value),
  stdout: (value) => process.stdout.write(value),
});
