import { isAbsolute } from "node:path";

export const PROVIDER_CORE_CHILD_DENIAL_MESSAGE = "PROVIDER_CORE child process denied";

export function isPROVIDER_COREElectronInspectionPhase(phase) {
  return phase === "renderer-layout" || phase === "e2e";
}

function denyChild() {
  throw new TypeError(PROVIDER_CORE_CHILD_DENIAL_MESSAGE);
}

function snapshotStringArray(source) {
  if (!Array.isArray(source)) denyChild();
  const snapshot = Array.from(source);
  if (snapshot.some((value) => typeof value !== "string")) denyChild();
  return Object.freeze(snapshot);
}

const childOptionKeys = Object.freeze([
  "argv0",
  "cwd",
  "detached",
  "encoding",
  "env",
  "execArgv",
  "execPath",
  "gid",
  "killSignal",
  "maxBuffer",
  "serialization",
  "shell",
  "signal",
  "silent",
  "stdio",
  "timeout",
  "uid",
  "windowsHide",
  "windowsVerbatimArguments",
]);

function snapshotEnvironment(source) {
  if (source === null || typeof source !== "object") denyChild();
  const snapshot = {};
  for (const key of Reflect.ownKeys(source)) {
    if (typeof key !== "string") denyChild();
    const descriptor = Object.getOwnPropertyDescriptor(source, key);
    if (descriptor === undefined || !("value" in descriptor)) denyChild();
    if (descriptor.enumerable) snapshot[key] = descriptor.value;
  }
  return Object.freeze(snapshot);
}

function snapshotChildOptions(source) {
  if (source === undefined || source === null) return Object.freeze({});
  if (typeof source !== "object") denyChild();
  const snapshot = {};
  for (const key of childOptionKeys) {
    const descriptor = Object.getOwnPropertyDescriptor(source, key);
    if (descriptor === undefined) continue;
    let value;
    if ("value" in descriptor) {
      value = descriptor.value;
    } else if (key === "execPath" || key === "execArgv") {
      value = source[key];
    } else {
      denyChild();
    }
    if (value === undefined) continue;
    if (key === "env") {
      snapshot.env = snapshotEnvironment(value);
    } else if (key === "execArgv") {
      snapshot.execArgv = snapshotStringArray(value);
    } else if (key === "stdio" && Array.isArray(value)) {
      snapshot.stdio = snapshotStringArray(value);
    } else {
      snapshot[key] = value;
    }
  }
  return Object.freeze(snapshot);
}

function allowed(values, value) {
  return Array.isArray(values) && values.includes(value);
}

function authorizeNodeEntrypoint(context, modulePath) {
  if (
    typeof modulePath !== "string" ||
    !isAbsolute(modulePath) ||
    !allowed(context.allowedNodeEntrypoints, modulePath)
  ) {
    denyChild();
  }
}

function authorizeExecutable(context, executable, options) {
  if (options.shell !== undefined && options.shell !== false) denyChild();
  if (typeof executable !== "string" || !allowed(context.allowedExecutables, executable)) {
    denyChild();
  }
}

function authorizeElectron(context, args, options) {
  if (
    !isPROVIDER_COREElectronInspectionPhase(context.phase) ||
    args.length !== 7 ||
    args[0] !== "--inspect=0" ||
    args[1] !== "--remote-debugging-port=0" ||
    args[2] !== context.electronFixtureLauncher ||
    !allowed(context.allowedNodeEntrypoints, args[2]) ||
    options.cwd !== context.electronFixtureWorkingDirectory ||
    !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/u.test(args[3]) ||
    typeof args[4] !== "string" ||
    !isAbsolute(args[4]) ||
    !/^[1-9][0-9]{1,4}$/u.test(args[5]) ||
    !/^[1-9][0-9]{1,4}$/u.test(args[6])
  ) {
    denyChild();
  }
}

export function prepareForkDispatch(context, modulePath, args = [], options) {
  const moduleSnapshot = typeof modulePath === "string" ? modulePath : denyChild();
  const argsSnapshot = snapshotStringArray(args);
  const optionsSnapshot = snapshotChildOptions(options);
  const execArgv = optionsSnapshot.execArgv ?? Object.freeze([]);
  const dispatch = Object.freeze({
    args: argsSnapshot,
    modulePath: moduleSnapshot,
    options: Object.freeze({
      ...optionsSnapshot,
      execArgv,
      execPath: context.nodeExecutable,
    }),
  });
  authorizeNodeEntrypoint(context, dispatch.modulePath);
  authorizeExecutable(context, dispatch.options.execPath, dispatch.options);
  return dispatch;
}

function prepareProcessDispatch(context, command, args = [], options) {
  const commandSnapshot = typeof command === "string" ? command : denyChild();
  const argsSnapshot = snapshotStringArray(args);
  const optionsSnapshot = snapshotChildOptions(options);
  authorizeExecutable(context, commandSnapshot, optionsSnapshot);
  if (commandSnapshot === context.nodeExecutable) {
    authorizeNodeEntrypoint(context, argsSnapshot[0]);
  } else if (commandSnapshot === context.electronExecutable) {
    authorizeElectron(context, argsSnapshot, optionsSnapshot);
  } else {
    denyChild();
  }
  return Object.freeze({ args: argsSnapshot, command: commandSnapshot, options: optionsSnapshot });
}

export function createPROVIDER_COREGuardedChildProcessApi(context, nativeApi) {
  const api = {};
  if (typeof nativeApi.fork === "function") {
    api.fork = (modulePath, args = [], options) => {
      const dispatch = prepareForkDispatch(context, modulePath, args, options);
      return nativeApi.fork(dispatch.modulePath, dispatch.args, dispatch.options);
    };
  }
  for (const method of ["spawn", "spawnSync", "execFile", "execFileSync"]) {
    if (typeof nativeApi[method] !== "function") continue;
    api[method] = (command, args = [], options) => {
      const dispatch = prepareProcessDispatch(context, command, args, options);
      return nativeApi[method](dispatch.command, dispatch.args, dispatch.options);
    };
  }
  return Object.freeze(api);
}
