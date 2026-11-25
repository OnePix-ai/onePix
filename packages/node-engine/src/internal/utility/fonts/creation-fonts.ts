import { createHash } from "node:crypto";
import { z } from "zod";
import type { AgentCommandDefinition, AgentCommandExecutionContext } from "@onepix/agent-execution";
import { taskFontPinSchema, type PackagedStyleFontId, type StyleSelection, type TaskFontPin } from "@onepix/domain";
import type { TaskResourceStore } from "@onepix/persistence";
import { getPackagedStyleFont, type StyleFontLoader } from "@onepix/resources/node";
import type { CreationResourceExecutionBinding } from "../task-session/creation-runner-factory.js";
import { SystemFontCatalog } from "./system-font-catalog.js";

const packaged = [
  { id: "noto-sans-sc", name: "Noto Sans SC", aliases: ["onePix Sans SC", "Noto Sans CJK SC", "思源黑体", "黑体", "无衬线", "sans-serif", "clean readable modern subtitle"] },
  { id: "zhuque-fangsong", name: "朱雀仿宋", aliases: ["Zhuque Fangsong", "仿宋", "宋体", "衬线", "古典", "书卷", "serif classic literary"] },
  { id: "ma-shan-zheng", name: "马善政毛笔楷体", aliases: ["Ma Shan Zheng", "楷书", "楷体", "毛笔", "书法", "古风", "brush calligraphy"] },
  { id: "smiley-sans", name: "得意黑", aliases: ["Smiley Sans", "现代", "醒目", "modern display"] },
  { id: "lxgw-marker-gothic", name: "霞鹜漫黑", aliases: ["LXGW Marker Gothic", "手写", "漫画", "handwritten marker"] },
  { id: "zcool-kuaile", name: "站酷快乐体", aliases: ["ZCOOL KuaiLe", "活泼", "圆润", "rounded playful"] },
  { id: "noto-sans", name: "Noto Sans", aliases: ["onePix Sans", "sans-serif", "clean readable modern Latin subtitle"] },
] as const satisfies readonly { id: PackagedStyleFontId; name: string; aliases: readonly string[] }[];

const normalize = (value: string) => value.normalize("NFKC").trim().toLowerCase().replace(/[\s_-]+/gu, " ");
const regionalHanFamily = (value: string) => value.replace(/(?<=\p{Script=Han}) [简簡繁]$/u, "");
const searchInput = z.object({ schema_version: z.literal(1), query: z.string().trim().max(128).default(""), limit: z.number().int().min(1).max(16).default(8) }).strict();
const matchSchema = z.object({
  id: z.string().max(80), name: z.string().min(1).max(256), source: z.enum(["packaged", "system"]),
  match: z.enum(["exact", "related"]), style: z.string().max(128).optional(),
}).strict();
const searchOutput = z.object({ schema_version: z.literal(1), query: z.string().max(128), matches: z.array(matchSchema).max(16) }).strict();
const pinInput = z.object({ schema_version: z.literal(1), id: z.string().regex(/^(?:[a-z0-9-]{1,32}|system-font-[a-f0-9]{64})$/u) }).strict();
const pinOutput = z.union([
  z.object({ schema_version: z.literal(1), pin: taskFontPinSchema }).strict(),
  z.object({ schema_version: z.literal(1), error: z.literal("font_unavailable") }).strict(),
]);
type FontMatch = z.infer<typeof matchSchema>;
type FontResources = Pick<TaskResourceStore, "putDerivedFont" | "lookupDerivedFont" | "resolve">;

function taskFontOwner(sessionId: string) {
  return `task_${createHash("sha256").update(`creation-fonts:${sessionId}`).digest("hex").slice(0, 26)}`;
}

function packagedFontPin(id: string): Extract<TaskFontPin, { kind: "packaged" }> | undefined {
  const item = packaged.find(font => font.id === id);
  return item && { ...getPackagedStyleFont(item.id), name: item.name };
}

function relatedScore(query: string, values: readonly string[]) {
  return query ? values.reduce((score, raw) => {
    const value = normalize(raw);
    return Math.max(score, value === query ? 3 : value.includes(query) || query.includes(value) ? 2 : 0);
  }, 0) : 0;
}

const styleFamilies: readonly [RegExp, string][] = [
  [/黑体|无衬线|清晰|易读|简洁|现代|sans|legibl|modern|clean/iu, "sans"],
  [/仿宋|宋体|衬线|古典|书卷|serif|literary|classic/iu, "song"],
  [/书法|楷|水墨|毛笔|古风|brush|calligraph/iu, "kai"],
  [/手写|漫画|handwrit|marker/iu, "hand"],
];

function fontDisplayName(family: string) {
  return family.replace(/[\/\\\x00-\x1f\x7f]/gu, " ").trim();
}

export class CreationFonts {
  constructor(private readonly resources: FontResources, private readonly fonts: Pick<StyleFontLoader, "load">, private readonly system: Pick<SystemFontCatalog, "list" | "load"> = new SystemFontCatalog()) {}

  async search(input: z.infer<typeof searchInput>, signal: AbortSignal): Promise<FontMatch[]> {
    const query = normalize(input.query);
    const style = styleFamilies.find(([pattern]) => pattern.test(input.query))?.[1];
    const direct = await this.system.list({ query: input.query, limit: input.limit }, signal);
    const related = style && style !== query && !direct.length ? await this.system.list({ query: style, limit: input.limit }, signal) : [];
    const installed: { value: FontMatch; score: number }[] = [...direct, ...related].flatMap(face => {
      const name = fontDisplayName(face.family);
      if (!name || Buffer.byteLength(name, "utf8") > 255) return [];
      const aliases = [face.family, ...face.aliases].map(normalize);
      const exact = !!query && aliases.some(alias => alias === query || regionalHanFamily(alias) === query);
      return [{ score: exact ? 5 : 3, value: { id: face.id, name, source: "system", match: exact ? "exact" : "related", style: face.style.slice(0, 128) } }];
    });
    const builtIn: typeof installed = packaged.map(font => {
      const exact = !!query && [font.name, font.id, font.aliases[0]].some(alias => normalize(alias) === query);
      return {
        score: exact ? 6 : relatedScore(query, [font.name, ...font.aliases]),
        value: { id: font.id, name: font.name, source: "packaged", match: exact ? "exact" : "related", style: font.aliases.at(-1)! },
      };
    });
    const ranking = [...builtIn, ...installed].sort((left, right) => right.score - left.score);
    const best = ranking.slice(0, input.limit);
    if (input.limit > 1 && best.every(item => item.value.source === "system")) best[best.length - 1] = builtIn.sort((left, right) => right.score - left.score)[0]!;
    return best.map(item => item.value);
  }

  async pin(sessionId: string, id: string, access: Parameters<StyleFontLoader["load"]>[0], revalidate: () => Promise<void>, signal: AbortSignal): Promise<TaskFontPin> {
    await revalidate();
    const retained = await this.lookup(sessionId, id, access, signal);
    if (retained) {
      await revalidate();
      return retained;
    }
    const { face, bytes, digest } = await this.system.load(id, signal);
    const name = fontDisplayName(face.style.toLowerCase() === "regular" ? face.family : `${face.family} ${face.style}`);
    const resource = await this.resources.putDerivedFont(taskFontOwner(sessionId), { bytes, displayName: name, sourceKey: id }, revalidate, signal);
    if (resource.digest !== digest) throw Error("creation_font_digest_mismatch");
    return taskFontPinSchema.parse({ kind: "system", name, resource });
  }

  async lookup(sessionId: string, id: string, access: Parameters<StyleFontLoader["load"]>[0], signal: AbortSignal): Promise<TaskFontPin | undefined> {
    const builtin = packagedFontPin(id);
    if (builtin) {
      await this.fonts.load(access, { kind: "style", id: "onepix-neutral", scope: { kind: "global" } }, getPackagedStyleFont(builtin.id), signal);
      return builtin;
    }
    if (!id.startsWith("system-font-")) return undefined;
    const stored = await this.resources.lookupDerivedFont(taskFontOwner(sessionId), id, signal);
    return stored && taskFontPinSchema.parse({ kind: "system", name: stored.displayName, resource: stored.reference });
  }

  async verify(sessionId: string, pin: TaskFontPin, signal: AbortSignal) {
    if (pin.kind === "packaged") {
      const expected = packagedFontPin(pin.id);
      if (pin.digest !== expected?.digest || pin.name !== expected.name) throw Error("creation_font_not_pinned");
      return;
    }
    if (pin.resource.task_id !== taskFontOwner(sessionId)) throw Error("creation_font_not_pinned");
    const font = await this.resources.resolve(pin.resource, signal);
    if (font.mediaType !== "font/woff" || font.displayName !== pin.name) throw Error("creation_font_not_pinned");
  }

  async verifyChanged(sessionId: string, before: StyleSelection | undefined, after: StyleSelection | undefined, signal: AbortSignal) {
    const previous = [before?.title_font_pin, before?.subtitle_font_pin].filter(Boolean).map(pin => JSON.stringify(pin));
    for (const pin of [after?.title_font_pin, after?.subtitle_font_pin]) {
      if (pin && !previous.includes(JSON.stringify(pin))) await this.verify(sessionId, pin, signal);
    }
  }
}

export function createCreationFontCommands(fonts: CreationFonts, binding: CreationResourceExecutionBinding): readonly AgentCommandDefinition<unknown, unknown>[] {
  const pin = async (raw: unknown, context: AgentCommandExecutionContext, phase: "execute" | "reconcile") => {
    const input = pinInput.parse(raw);
    const owner = await binding.resolve(context, phase);
    try {
      return pinOutput.parse({ schema_version: 1, pin: await fonts.pin(owner.task_session_id, input.id, owner.access, owner.revalidate, context.signal) });
    } catch {
      context.signal.throwIfAborted();
      await owner.revalidate();
      return pinOutput.parse({ schema_version: 1, error: "font_unavailable" });
    }
  };
  return [{
    id: "creation.fonts.search", version: "1.0.0", sideEffect: "local-read", approval: "never", idempotency: "safe",
    description: "Find exact family names and related style alternatives among bundled and installed fonts. Returns bounded metadata only, without paths. Search each requested role independently.",
    inputSchema: searchInput, outputSchema: searchOutput,
    async execute(raw, context) {
      const input = searchInput.parse(raw);
      const owner = await binding.resolve(context, "execute");
      await owner.revalidate();
      const matches = await fonts.search(input, context.signal);
      await owner.revalidate();
      return { schema_version: 1, query: input.query, matches };
    },
  }, {
    id: "creation.fonts.pin", version: "1.0.0", sideEffect: "local-write", approval: "conditional", idempotency: "keyed",
    description: "Retain the exact available face selected for this creation, so preview, resuming and export reuse it. Input is a font ID from search. The returned pin may be used in title_font_pin or subtitle_font_pin.",
    inputSchema: pinInput, outputSchema: pinOutput,
    outcomeStatus: raw => "pin" in pinOutput.parse(raw) ? "succeeded" : "failed",
    execute: (raw, context) => pin(raw, context, "execute"),
    async lookup(raw, context) {
      const input = pinInput.parse(raw), owner = await binding.resolve(context, "lookup");
      const retained = await fonts.lookup(owner.task_session_id, input.id, owner.access, context.signal);
      await owner.revalidate();
      return retained && { status: "succeeded", output: { schema_version: 1, pin: retained } };
    },
    async reconcile(raw, context) {
      const output = await pin(raw, context, "reconcile");
      return { status: "pin" in output ? "succeeded" : "failed", output };
    },
  }];
}
