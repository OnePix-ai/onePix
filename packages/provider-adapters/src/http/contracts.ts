import type {
  CredentialRequest,
  ProviderExecutionLimits,
  SafeProviderProxy,
  StrictJsonRecord,
} from "@onepix/model-ports";

import type { ProviderOperationSemantics } from "../core/operation.js";

interface ProviderHttpRequestCommon {
  readonly body?: Uint8Array;
  readonly credential?: CredentialRequest;
  readonly headers: Readonly<Record<string, string>>;
  readonly json?: StrictJsonRecord;
  readonly limits: ProviderHttpLimits;
  readonly method: "DELETE" | "GET" | "POST" | "PUT";
  readonly multipart?: ProviderHttpMultipart;
  readonly operation: ProviderOperationSemantics;
  readonly proxy: SafeProviderProxy | null;
  readonly redirectPolicy?: "reject";
}

export interface ProviderHttpRequest extends ProviderHttpRequestCommon {
  readonly origin: string;
  readonly path: string;
  readonly query?: ProviderHttpQuery | undefined;
}

export interface CanonicalProviderHttpRequest extends ProviderHttpRequestCommon {
  readonly target: URL;
}

export type ProviderHttpRequestInput =
  | CanonicalProviderHttpRequest
  | ProviderHttpRequest;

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

export interface ProviderHttpStreamResponse {
  readonly body: AsyncIterable<Uint8Array>;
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
