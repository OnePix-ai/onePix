import { runNodeCreationCli } from "@onepix/node-engine/cli";

const controller = new AbortController();
const interrupt = () => controller.abort(Error("observation_interrupted"));
process.once("SIGINT", interrupt);
process.once("SIGTERM", interrupt);

try {
  const { output, exitCode } = await runNodeCreationCli(process.argv.slice(2), controller.signal);
  process.stdout.write(output);
  process.exitCode = exitCode;
} finally {
  process.removeListener("SIGINT", interrupt);
  process.removeListener("SIGTERM", interrupt);
}
