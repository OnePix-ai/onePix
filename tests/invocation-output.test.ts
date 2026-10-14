import {it,expect} from "vitest";
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {freshOutputRoot} from "./support/invocation-output.js";
it("owns a fresh child and preserves a retained sibling",()=>{const first=freshOutputRoot("invocation-control"),marker=join(first,"retained.txt");writeFileSync(marker,"original");const second=freshOutputRoot("invocation-control");expect(second).not.toBe(first);expect(readFileSync(marker,"utf8")).toBe("original");expect(()=>freshOutputRoot("../outside")).toThrow();});
