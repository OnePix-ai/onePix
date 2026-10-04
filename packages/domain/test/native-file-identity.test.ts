import {expect,test} from "vitest";
import * as domain from "@onepix/domain";

test("native identity preserves the full Windows volume and original 128-bit file bytes",()=>{
 const schema=(domain as Record<string,unknown>).nativeFileIdentitySchema as {parse(v:unknown):string}|undefined;
 expect(schema,"a native identity contract must exist without Node inode conversion").toBeDefined();
 if(!schema)return;
 const value="nfi1:windows:fedcba9876543210:80ff0102030405060708090a0b0c0dfe";
 expect(schema.parse(value)).toBe(value);
 expect(schema.parse("nfi1:darwin:0000000000000001:0000000000000002:00000000000000000000000000000003")).toBe("nfi1:darwin:0000000000000001:0000000000000002:00000000000000000000000000000003");
});

test("native identity rejects alternate encodings and obsolete dev/inode authority",()=>{
 const schema=(domain as Record<string,unknown>).nativeFileIdentitySchema as {safeParse(v:unknown):{success:boolean}}|undefined;
 expect(schema).toBeDefined();if(!schema)return;
 for(const value of ["1:2","1-1-00000000000000000000000000000002","nfi1:windows:1:80ff0102030405060708090a0b0c0dfe","nfi1:windows:fedcba9876543210:80FF0102030405060708090a0b0c0dfe","nfi1:windows:fedcba9876543210:80ff010203040506","nfi2:windows:fedcba9876543210:80ff0102030405060708090a0b0c0dfe",{},1,null])expect(schema.safeParse(value).success).toBe(false);
});
