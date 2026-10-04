import { z } from "zod";

import { canonicalResearchUrlSchema, researchDigestSchema } from "./web-search.js";

const encoder = new TextEncoder();
const maximumSnapshotBytes = 256 * 1_024;

const boundedUtf8 = (maximumBytes: number) => z.string().refine(
  (value) => encoder.encode(value).byteLength <= maximumBytes,
  { message: `Text exceeds ${maximumBytes} UTF-8 bytes` },
);

export const browserPageIdSchema = z.string().regex(/^page_[a-f0-9]{32}$/u);
export const browserLinkIdSchema = z.string().regex(/^link_[1-9][0-9]{0,2}$/u);

export const browserOpenRequestSchema = z.object({
  schema_version: z.literal(1),
  url: canonicalResearchUrlSchema,
}).strict();

export const browserReadRequestSchema = z.object({
  page_id: browserPageIdSchema,
  schema_version: z.literal(1),
}).strict();

export const browserFindRequestSchema = z.object({
  page_id: browserPageIdSchema,
  query: boundedUtf8(256).min(1),
  schema_version: z.literal(1),
}).strict();

export const browserFollowRequestSchema = z.object({
  link_id: browserLinkIdSchema,
  page_id: browserPageIdSchema,
  schema_version: z.literal(1),
}).strict();

export const browserCloseRequestSchema = z.object({
  page_id: browserPageIdSchema,
  schema_version: z.literal(1),
}).strict();

export const browserLinkSchema = z.object({
  href: canonicalResearchUrlSchema,
  link_id: browserLinkIdSchema,
  text: boundedUtf8(512),
}).strict();

export const browserPageSnapshotSchema = z.object({
  canonical_url: canonicalResearchUrlSchema,
  content_digest: researchDigestSchema,
  links: z.array(browserLinkSchema).max(256),
  page_id: browserPageIdSchema,
  retrieved_at: z.iso.datetime({ offset: true }),
  schema_version: z.literal(1),
  text: boundedUtf8(maximumSnapshotBytes),
  title: boundedUtf8(512),
}).strict().superRefine((value, context) => {
  if (encoder.encode(JSON.stringify(value)).byteLength > maximumSnapshotBytes) {
    context.addIssue({ code: "custom", message: "Browser snapshot exceeds byte limit" });
  }
});

export const browserFindMatchSchema = z.object({
  excerpt: boundedUtf8(1_024),
  match_id: z.string().regex(/^match_[1-9][0-9]{0,2}$/u),
}).strict();

export const browserFindResultSchema = z.object({
  matches: z.array(browserFindMatchSchema).max(64),
  page_id: browserPageIdSchema,
  query: boundedUtf8(256).min(1),
  schema_version: z.literal(1),
}).strict();

export const browserCloseResultSchema = z.object({
  closed: z.literal(true),
}).strict();

export type BrowserOpenRequestV1 = z.infer<typeof browserOpenRequestSchema>;
export type BrowserReadRequestV1 = z.infer<typeof browserReadRequestSchema>;
export type BrowserFindRequestV1 = z.infer<typeof browserFindRequestSchema>;
export type BrowserFollowRequestV1 = z.infer<typeof browserFollowRequestSchema>;
export type BrowserCloseRequestV1 = z.infer<typeof browserCloseRequestSchema>;
export type BrowserPageSnapshotV1 = z.infer<typeof browserPageSnapshotSchema>;
export type BrowserFindResultV1 = z.infer<typeof browserFindResultSchema>;

export interface BrowserResearchPort {
  close(request: BrowserCloseRequestV1, signal: AbortSignal): Promise<{ readonly closed: true }>;
  find(request: BrowserFindRequestV1, signal: AbortSignal): Promise<BrowserFindResultV1>;
  follow(request: BrowserFollowRequestV1, signal: AbortSignal): Promise<BrowserPageSnapshotV1>;
  open(request: BrowserOpenRequestV1, signal: AbortSignal): Promise<BrowserPageSnapshotV1>;
  read(request: BrowserReadRequestV1, signal: AbortSignal): Promise<BrowserPageSnapshotV1>;
}

/** Creator observations are separate from the planner's read-only page capability. */
const epoch=z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
export const browserObservedPageSchema=z.object({page_id:browserPageIdSchema,snapshot_epoch:epoch,viewport_epoch:epoch}).strict();
export const browserElementSchema=z.object({element_id:z.string().regex(/^element_[1-9][0-9]{0,2}$/u),role:z.enum(["link","button","search","select","canvas","other"]),name:boundedUtf8(512),research_action:z.enum(["navigate","expand","search","filter","inspect_local","human_only"]),href:canonicalResearchUrlSchema.optional()}).strict();
export const browserObservationSchema=z.object({schema_version:z.literal(1),page:browserPageSnapshotSchema,observed:browserObservedPageSchema,viewport:z.object({width:z.number().int().min(1).max(16384),height:z.number().int().min(1).max(16384),device_scale_factor:z.number().positive().max(8)}).strict(),elements:z.array(browserElementSchema).max(256)}).strict().refine(value=>value.page.page_id===value.observed.page_id,"browser_page_identity_mismatch");
const observed={schema_version:z.literal(1),observed:browserObservedPageSchema};
const target=z.discriminatedUnion("kind",[
 z.object({kind:z.literal("element"),element_id:z.string().regex(/^element_[1-9][0-9]{0,2}$/u)}).strict(),
 z.object({kind:z.literal("point"),x:z.number().nonnegative().max(16384),y:z.number().nonnegative().max(16384)}).strict(),
]);
export const creatorBrowserInputs={
 "browser.open":browserOpenRequestSchema,
 "browser.read":z.object(observed).strict(),
 "browser.find":z.object({...observed,query:boundedUtf8(256).min(1)}).strict(),
 "browser.follow":z.object({...observed,element_id:z.string().regex(/^element_[1-9][0-9]{0,2}$/u)}).strict(),
 "browser.click":z.object({...observed,target}).strict(),
 "browser.fill":z.object({...observed,element_id:z.string().regex(/^element_[1-9][0-9]{0,2}$/u),value:boundedUtf8(4096)}).strict(),
 "browser.select":z.object({...observed,element_id:z.string().regex(/^element_[1-9][0-9]{0,2}$/u),value:boundedUtf8(1024)}).strict(),
 "browser.scroll":z.object({...observed,delta_y:z.number().int().min(-10000).max(10000)}).strict(),
 "browser.back":z.object(observed).strict(),
 "browser.screenshot":z.object(observed).strict(),
 "browser.wait":z.object({...observed,milliseconds:z.number().int().min(1).max(10000)}).strict(),
 "browser.download":z.object({...observed,element_id:z.string().regex(/^element_[1-9][0-9]{0,2}$/u),expected_sha256:researchDigestSchema.optional()}).strict(),
 "browser.close":z.object(observed).strict(),
} as const;
export type BrowserObservationV1=z.infer<typeof browserObservationSchema>;
export type BrowserObservedPageV1=z.infer<typeof browserObservedPageSchema>;
export type CreatorBrowserTool=keyof typeof creatorBrowserInputs;
export type CreatorBrowserInput<K extends CreatorBrowserTool>=z.infer<(typeof creatorBrowserInputs)[K]>;
