import {describe,expect,it} from "vitest";
import {inspectMediaBytePreservation} from "../support/media-byte-preservation.js";
import {canonicalCreationValue} from "@onepix/application";

describe("native fixture media byte preservation",()=>{
 it("keeps identical payloads equal across Buffer wrappers and different receipt metadata",()=>{
  const original=Object.assign(new Uint8Array([1,2,3]),{receipt:"original"});
  const retained=Object.assign(Buffer.from([1,2,3]),{receipt:"retained"});
  expect(canonicalCreationValue(original)).not.toBe(canonicalCreationValue(retained));
  expect(inspectMediaBytePreservation(original,retained)).toEqual({preserved:true,original:{size_bytes:3,sha256:"039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81",constructor:"Uint8Array"},current:{size_bytes:3,sha256:"039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81",constructor:"Buffer"}});
 });
 it("rejects one changed payload byte even when lengths and metadata match",()=>{
  const original=Object.assign(new Uint8Array([1,2,3]),{receipt:"same"}),retained=Object.assign(new Uint8Array([1,2,4]),{receipt:"same"});
  expect(inspectMediaBytePreservation(original,retained).preserved).toBe(false);
 });
 it("compares only the selected view and rejects a truncated payload",()=>{
  const storage=new Uint8Array([9,1,2,3,8]),view=storage.subarray(1,4);
  expect(inspectMediaBytePreservation(view,Buffer.from([1,2,3])).preserved).toBe(true);
  expect(inspectMediaBytePreservation(view,Buffer.from([1,2])).preserved).toBe(false);
 });
});
