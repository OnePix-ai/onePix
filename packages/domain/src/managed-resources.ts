import { z } from "zod";
import { assetVersionRefSchema } from "./asset-version.js";
import { resourceRevisionRefSchema } from "./resources.js";

/** Presentation/reference union only. Media remains outside the typed resource owners. */
export const managedReferenceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("resource"), ref: resourceRevisionRefSchema }).strict(),
  z.object({ kind: z.literal("asset"), ref: assetVersionRefSchema }).strict(),
]);
export type ManagedReference = z.infer<typeof managedReferenceSchema>;
