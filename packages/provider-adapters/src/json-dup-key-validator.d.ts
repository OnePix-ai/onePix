declare module "json-dup-key-validator" {
  export function validate(json: string, allowDuplicatedKeys?: boolean): string | undefined;
}
