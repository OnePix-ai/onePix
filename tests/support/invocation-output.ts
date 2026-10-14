import {mkdirSync,mkdtempSync,lstatSync,realpathSync} from "node:fs";
import {join,resolve} from "node:path";
import {nativeEvidenceRoot} from "./configuration-cleanup-native-evidence.js";
/** New child for this invocation only; retained siblings are never cleanup targets. */
export function freshOutputRoot(label:string):string {
 if(!/^[a-z0-9][a-z0-9-]{0,79}$/u.test(label))throw Error("Invalid invocation output label");
 const base=nativeEvidenceRoot();mkdirSync(base,{recursive:true});
 if(lstatSync(base).isSymbolicLink()||!lstatSync(base).isDirectory()||realpathSync(base)!==resolve(base))throw Error("Invocation output parent must be an actual owned directory");
 return mkdtempSync(join(base,`${label}-`));
}
