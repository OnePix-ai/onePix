import type { ProviderMediaHttpRequest } from "../node/media-http-transport.js";

const policyUploads = new WeakSet<ProviderMediaHttpRequest>();
const add = WeakSet.prototype.add;
const remove = WeakSet.prototype.delete;

/** The validated regional OSS policy authorizes one multipart request. */
export function authorizeHappyWanPolicyUpload(request: ProviderMediaHttpRequest): void {
  Reflect.apply(add, policyUploads, [request]);
}

export function consumeHappyWanPolicyUpload(request: ProviderMediaHttpRequest): boolean {
  return Reflect.apply(remove, policyUploads, [request]);
}
