export declare function resolve(
  specifier: string,
  context: { readonly parentURL?: string },
  nextResolve: (specifier: string, context: unknown) => Promise<unknown>,
): Promise<unknown>;
