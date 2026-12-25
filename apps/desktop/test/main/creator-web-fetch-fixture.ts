import type { LookupAddress } from "node:dns";
import dns from "node:dns/promises";
import https from "node:https";
import type { ClientRequest, IncomingMessage } from "node:http";
import { PassThrough } from "node:stream";
import { vi } from "vitest";

export function fakeAddresses(records:LookupAddress[]) {
  const resolver:{ lookup(host:string,options:{all:true}):Promise<LookupAddress[]> } = dns;
  return vi.spyOn(resolver, "lookup").mockResolvedValue(records);
}

export function fakePage(statusCode: number, headers: Record<string,string>, bytes: string | Buffer) {
  const resolver = fakeAddresses([{address:"93.184.216.34",family:4}]);
  const reply = Object.assign(new PassThrough(),{statusCode,headers});
  const send = vi.spyOn(https,"get").mockImplementation((...args:unknown[]) => {
    queueMicrotask(() => {
      (args[1] as (message:IncomingMessage)=>void)(reply as unknown as IncomingMessage);
      reply.end(bytes);
    });
    return new PassThrough() as unknown as ClientRequest;
  });
  return {reply,send,resolver};
}
