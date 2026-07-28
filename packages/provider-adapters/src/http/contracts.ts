import type {
  CredentialPurpose,
  CredentialRef,
  ProviderExecutionLimits,
  SafeProviderProxy,
} from "@onepix/model-ports";

import type { ProviderOperationSemantics } from "../core/operation.js";

export interface ProviderHttpRequest {
  readonly authorization?: {
    readonly credential_ref: CredentialRef;
    readonly purpose: CredentialPurpose;
    readonly scheme: "bearer";
  };
  readonly body?: Uint8Array;
  readonly headers: Readonly<Record<string, string>>;
  readonly limits: ProviderHttpLimits;
  readonly method: "GET" | "POST";
  readonly operation: ProviderOperationSemantics;
  readonly origin: string;
  readonly path: string;
  readonly proxy: SafeProviderProxy | null;
}

export type ProviderHttpLimits = Pick<
  ProviderExecutionLimits,
  | "connect_timeout_ms"
  | "first_byte_timeout_ms"
  | "idle_timeout_ms"
  | "total_timeout_ms"
>;

export interface ProviderHttpResponse {
  readonly body: Uint8Array;
  readonly headers: Readonly<Record<string, string>>;
  readonly status: number;
}

export interface AuthorizedOrigin {
  readonly addresses: readonly {
    readonly address: string;
    readonly family: 4 | 6;
  }[];
  readonly origin: string;
}
