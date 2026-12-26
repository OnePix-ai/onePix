// onePix uses pipes, never the DSH terminal API. Its sealed hosts do not
// distribute node-pty or the optional Windows/Linux FFI bindings. Report
// absence at the point of use instead of searching ambient node_modules.
export function createLazyRequire(name: string) {
  if (name !== "node-pty" && name !== "koffi") throw Error("unreviewed_native_dependency");
  return (): never => {
    throw Object.assign(Error("Native addon unavailable in this build: " + name), { code: "MODULE_NOT_FOUND" });
  };
}
