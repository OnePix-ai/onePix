import type {
  CredentialRequest,
  ProviderExecutionLimits,
  SafeProviderProxy,
  StrictJsonRecord,
} from "@onepix/model-ports";

import type { ProviderOperationSemantics } from "../core/operation.js";

export interface ProviderHttpRequest {
  readonly body?: Uint8Array;
  readonly credential?: CredentialRequest;
  readonly headers: Readonly<Record<string, string>>;
  readonly json?: StrictJsonRecord;
  readonly limits: ProviderHttpLimits;
  readonly method: "DELETE" | "GET" | "POST";
  readonly multipart?: ProviderHttpMultipart;
  readonly operation: ProviderOperationSemantics;
  readonly origin: string;
  readonly path: string;
  readonly proxy: SafeProviderProxy | null;
  readonly query?: ProviderHttpQuery | undefined;
  readonly redirectPolicy?: "reject";
}

export type ProviderHttpQuery = Readonly<Record<string, string>>;

export interface ProviderHttpMultipart {
  readonly fields: Readonly<Record<string, string>>;
  readonly file: {
    readonly body: Uint8Array;
    readonly content_type: string;
    readonly field: string;
    readonly filename: string;
  };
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
