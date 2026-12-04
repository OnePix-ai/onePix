export type SupplyChainComponentKind =
  | "ffmpeg-runtime"
  | "ffmpeg-source"
  | "font"
  | "npm"
  | "npm-vendored"
  | "template"
  | "workspace";

export interface NormalizedSupplyChainHash {
  readonly algorithm: "SHA-256" | "SHA-512";
  readonly value: string;
}

export interface NormalizedSupplyChainComponent {
  readonly bom_ref: string;
  readonly bundled_in?: string;
  readonly hashes: readonly NormalizedSupplyChainHash[];
  readonly integrity: string | null;
  readonly kind: SupplyChainComponentKind;
  readonly license: string;
  readonly name: string;
  readonly metadata_origin?: "reviewed-source-manifest";
  readonly reviewed: boolean;
  readonly source: string | null;
  readonly version: string;
}

export function assertSpdxExpression(expression: string): string;
export function assertImmutableSource(source: string | null): string | null;
export function assertSupplyChainComponents(
  components: readonly NormalizedSupplyChainComponent[],
): readonly NormalizedSupplyChainComponent[];
