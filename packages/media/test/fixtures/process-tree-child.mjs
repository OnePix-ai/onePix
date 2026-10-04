import { spawn } from "node:child_process";
import { appendFile, writeFile } from "node:fs/promises";

const [mode, ...values] = process.argv.slice(2);

switch (mode) {
  case "inspect": {
    process.stdout.write(JSON.stringify({
      argv: values,
      cwd: process.cwd(),
      env: process.env,
    }));
    break;
  }
  case "stdin": {
    const chunks = [];
    for await (const chunk of process.stdin) {
      chunks.push(Buffer.from(chunk));
    }
    const bytes = Buffer.concat(chunks);
    process.stdout.write(JSON.stringify({
      base64: bytes.toString("base64"),
      byteLength: bytes.byteLength,
    }));
    break;
  }
  case "fail": {
    process.stdout.write(values[0] ?? "");
    process.stderr.write(values[1] ?? "");
    process.exitCode = Number(values[2] ?? 1);
    break;
  }
  case "spam": {
    const byteCount = Number(values[0] ?? 0);
    process.stdout.write(`${"o".repeat(byteCount)}stdout-tail`);
    process.stderr.write(`${"e".repeat(byteCount)}stderr-tail`);
    process.exitCode = Number(values[1] ?? 0);
    break;
  }
  case "multiline-boundary": {
    const privateText =
      `private-start-${"u".repeat(2_000)}\nPRIVATE-SUFFIX-SECRET`;
    process.stderr.write(`${privateText}${"safe-line\n".repeat(26_115)}`);
    process.exitCode = 8;
    break;
  }
  case "credential-boundary": {
    const credential =
      values[0] === "signed"
        ? `https://storage.invalid/file?X-Amz-Signature=${"SignedBoundarySecret".repeat(120)}&safe=1`
        : `Authorization: Bearer ${"CredentialBoundarySecret".repeat(120)}`;
    process.stderr.write(`${credential}\n${"safe-line\n".repeat(26_115)}`);
    process.exitCode = 8;
    break;
  }
  case "hang": {
    await writeCandidate(values[0]);
    setInterval(() => {
      process.stdout.write(values[1] ?? "waiting\n");
      process.stderr.write(values[2] ?? "still waiting\n");
    }, 10);
    break;
  }
  case "graceful": {
    const marker = values[0];
    const candidate = values[1];
    const launches = values[2];
    process.on("SIGTERM", () => {
      void (async () => {
        if (marker !== undefined) {
          await writeFile(marker, "terminated", "utf8");
        }
        process.exit(0);
      })();
    });
    await writeCandidate(candidate);
    if (launches !== undefined) {
      await appendFile(launches, "1\n", "utf8");
    }
    setInterval(() => {}, 1_000);
    break;
  }
  case "tree": {
    const pidFile = values[0];
    const candidate = values[1];
    await writeCandidate(candidate);
    process.on("SIGTERM", () => {});
    const descendant = spawn(
      process.execPath,
      [
        "-e",
        "process.on('SIGTERM',()=>{});process.send?.('ready');setInterval(()=>{},1000)",
      ],
      {
        detached: false,
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      },
    );
    await waitForDescendantReady(descendant);
    if (pidFile !== undefined) {
      await writeFile(pidFile, "", "utf8");
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
      await writeFile(pidFile, String(descendant.pid), "utf8");
    }
    setInterval(() => {}, 1_000);
    break;
  }
  default:
    throw new Error(`Unknown fixture mode: ${String(mode)}`);
}

async function writeCandidate(path) {
  if (path !== undefined) {
    await writeFile(path, "candidate", "utf8");
  }
}

function waitForDescendantReady(descendant) {
  return new Promise((resolveReady, rejectReady) => {
    const finish = (error) => {
      clearTimeout(timer);
      descendant.removeListener("error", onError);
      descendant.removeListener("exit", onExit);
      descendant.removeListener("message", onMessage);
      if (error === undefined) {
        resolveReady();
      } else {
        rejectReady(error);
      }
    };
    const onError = (error) => {
      finish(error);
    };
    const onExit = () => {
      finish(new Error("Descendant exited before readiness"));
    };
    const onMessage = (message) => {
      if (message === "ready") {
        finish();
      }
    };
    const timer = setTimeout(() => {
      finish(new Error("Descendant readiness timed out"));
    }, 2_000);
    descendant.once("error", onError);
    descendant.once("exit", onExit);
    descendant.on("message", onMessage);
  });
}
