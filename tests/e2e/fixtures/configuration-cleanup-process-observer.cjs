const fs = require("node:fs");
const path = require("node:path");
const cp = require("node:child_process");
const { syncBuiltinESMExports } = require("node:module");
const { pathToFileURL } = require("node:url");

let taskSessionResponses;
exports.observeTaskSessionResponses = options => {
  if (taskSessionResponses) throw Error("Response observer already installed");
  taskSessionResponses = require("./task-session-response-observer.cjs").create(options);
  return taskSessionResponses;
};

/** Test-only listeners on the actual returned handles; no stdio reader or production authority. */
exports.install = function install({ journalRoot, role, deadlineMs, utilityProcess }) {
  if (!path.isAbsolute(journalRoot) || path.normalize(journalRoot) !== journalRoot ||
      !/^[a-z][a-z0-9_-]*$/u.test(role) || !Number.isSafeInteger(deadlineMs) || deadlineMs <= 0) {
    throw TypeError("Invalid owned observer fixture");
  }
  fs.mkdirSync(journalRoot, { recursive: true });
  const journal = path.join(journalRoot, `${role}.jsonl`);
  const write = value => fs.appendFileSync(journal, JSON.stringify({ ...value, observed_at: new Date().toISOString() }) + "\n");
  const pending = [];
  const live = new Map();
  let nextChild = 0;
  let nextUtility = 0;
  let cancelled = false;
  const cancel = (id, entry) => {
    if (!live.has(id)) return;
    write({ event: "original_cancel", child_id: id, kind: entry.kind, signal: entry.kind === "spawn" ? "SIGTERM" : "UtilityProcess.kill()" });
    if (entry.kind === "spawn") {
      entry.child.kill("SIGTERM");
      const timer = setTimeout(() => {
        if (live.has(id)) {
          write({ event: "original_cancel", child_id: id, signal: "SIGKILL" });
          entry.child.kill("SIGKILL");
        }
      }, 1000);
      timer.unref();
      entry.done.finally(() => clearTimeout(timer));
    } else {
      // Electron exposes only kill(), not a signal-selecting kill handle. Never guess an OS PID.
      entry.child.kill();
    }
  };
  const track = (kind, child, request) => {
    const id = `${role}_${++nextChild}`;
    let settle;
    const done = new Promise(resolve => { settle = resolve; });
    const entry = { kind, child, done };
    live.set(id, entry);
    pending.push(done);
    write({ event: kind, child_id: id, pid: child.pid ?? null, ...request });
    child.once("error", error => {
      write({ event: "error", child_id: id, message: String(error) });
      if (kind === "spawn" && child.pid === undefined) {
        write({ event: "pre_spawn_failure", child_id: id });
        live.delete(id);
        settle();
      }
    });
    child.once("exit", (code, signal) => {
      write({ event: "exit", child_id: id, code, signal: signal ?? null });
      live.delete(id);
      settle();
    });
    if (cancelled) cancel(id, entry);
    return child;
  };
  const originalSpawn = cp.spawn;
  cp.spawn = function observedSpawn(...originalArgs) {
    const child = Reflect.apply(originalSpawn, this, originalArgs);
    const [command, argvOrOptions, options] = originalArgs;
    return track("spawn", child, {
      command, argv: Array.isArray(argvOrOptions) ? argvOrOptions : [],
      cwd: (Array.isArray(argvOrOptions) ? options : argvOrOptions)?.cwd ?? process.cwd(),
    });
  };
  syncBuiltinESMExports();
  if (utilityProcess) {
    const originalFork = utilityProcess.fork;
    utilityProcess.fork = function observedFork(modulePath, args, options) {
      const childRole = `utility_${++nextUtility}`;
      const wrapper = path.join(journalRoot, `${childRole}.cjs`);
      fs.writeFileSync(wrapper,
        `require(${JSON.stringify(__filename)}).install({journalRoot:${JSON.stringify(journalRoot)},role:${JSON.stringify(childRole)},deadlineMs:${deadlineMs}});\n` +
        `void import(${JSON.stringify(pathToFileURL(modulePath).href)}).catch(error=>{process.stderr.write(String(error)+'\\n');process.exitCode=1;});\n`);
      // Preserve the original four positional arguments, options, stdio and parentPort.
      const child = Reflect.apply(originalFork, this, [wrapper, args, options]);
      track("utility_fork", child, { original_module: modulePath, wrapper, argv: args, serviceName: options?.serviceName, stdio: options?.stdio, child_role: childRole });
      taskSessionResponses?.attach(child, childRole);
      return child;
    };
  }
  const timer = setTimeout(() => {
    cancelled = true;
    write({ event: "owner_deadline", deadline_ms: deadlineMs });
    for (const [id, child] of live) cancel(id, child);
  }, deadlineMs);
  timer.unref();
  process.once("exit", code => write({ event: "process_exit", code, live_child_ids: [...live.keys()] }));
  write({ event: "observer_installed", role, pid: process.pid, deadline_ms: deadlineMs });
  return {
    async waitForChildren() {
      let consumed = 0;
      while (consumed < pending.length) {
        const originalWaits = pending.slice(consumed);
        consumed += originalWaits.length;
        await Promise.all(originalWaits);
      }
      write({ event: "original_waits_consumed", count: consumed });
    },
  };
};
