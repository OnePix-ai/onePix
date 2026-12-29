import type { CreationTurnV2 } from "@onepix/agent-contracts";
import { resourceRefSchema, sha256Schema } from "@onepix/domain";
import { z } from "zod";

type Observations = CreationTurnV2["observations"];
const bytes = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const cursor = z.number().int().safe().nonnegative();
const workspacePage = z.strictObject({
  schema_version: z.literal(1), text: z.string(), offset: cursor, byte_length: cursor, total_bytes: cursor, sha256: sha256Schema,
});
const filePage = z.strictObject({
  schema_version: z.literal(1), reference_id: z.string(), resource: resourceRefSchema,
  content: z.string(), offset: cursor, next_offset: cursor, total_bytes: cursor, complete: z.boolean(),
});

// Labels are relevance hints only. Preserve unknown names, and do not select episode 10 for episode 1.
function episodes(text: string) {
  const tokens = text.matchAll(/第\s*(\d{1,4}|[一二三四五六七八九]?十[一二三四五六七八九]?|[一二三四五六七八九])\s*集|(?:^|[^a-z0-9])(?:episode|ep|e)[ _-]?(\d{1,4})(?!\d)/giu);
  const digits = "零一二三四五六七八九";
  return Array.from(tokens, token => {
    const value = (token[1] ?? token[2])!;
    if (/^\d/u.test(value)) return Number(value);
    const [tens, ones] = value.split("十");
    if (ones === undefined) return digits.indexOf(value);
    return 10 * digits.indexOf(tens || "一") + digits.indexOf(ones || "零");
  });
}

function shotIndex(text: string, id: string) {
  const part = /[a-z0-9_-]/iu;
  for (let at = text.indexOf(id); at >= 0; at = text.indexOf(id, at + id.length)) {
    if (!part.test(text[at-1] ?? "") && !part.test(text[at+id.length] ?? "")) return at;
  }
  return -1;
}

/** Excerpts retain absolute source byte offsets. Never join discontiguous lines as if
 * they were one command result, and never split UTF-8 code points or strip a BOM. */
function excerpts(text: string, offset: number, data: Uint8Array, allowance: number, shots: readonly string[]) {
  const starts = shots.map(id => shotIndex(text,id)).filter(at => at >= 0).slice(0, 4);
  const opening = Math.floor(allowance / (starts.length ? 8 : 2));
  const span = starts.length ? Math.floor((allowance - 2 * opening) / starts.length) : 0;
  const ranges: [number,number][] = [[0, opening], [data.length - opening, data.length]];
  for (const index of starts) {
    const at = bytes.encode(text.slice(0, index)).byteLength;
    const start = Math.max(0, Math.min(data.length - span, at - Math.floor(span / 4)));
    ranges.push([start, start + span]);
  }
  const result = [];
  let end = 0;
  for (const [from,to] of ranges.sort((a,b) => a[0] - b[0])) {
    let first = Math.max(end, from);
    end = Math.max(end, to);
    while (first < end && (data[first]! & 0xc0) === 0x80) first++;
    while (end < data.length && (data[end]! & 0xc0) === 0x80) end--;
    if (first < end) result.push({offset: offset + first, next_offset: offset + end,
      byte_length: end - first, text: decoder.decode(data.subarray(first, end))});
  }
  return result;
}

/** Model projection only. The owner keeps full receipts, selected snapshots and permissions.
 * Budget the working set once across reads, independently of the provider window. */
export function creationReadingContext(turn: CreationTurnV2, observations: Observations) {
  const tools = new Set(turn.tools.map(entry => entry.tool.id));
  const requested = new Set(episodes(turn.current_user_request?.text ?? ""));
  const affinity = (label: string) => {
    const ids = episodes(label);
    return !requested.size || !ids.length ? 0 : ids.some(id => requested.has(id)) ? 1 : -1;
  };
  const shots = turn.feedback_focus?.shot_ids ??
    (turn.production_continuation?.next ? [turn.production_continuation.next.shot_id] : []);
  const latest = observations.findLast(row => row.status === "succeeded");
  const currentSequence = turn.current_user_request?.sequence ?? 0;
  const pages = observations.flatMap(row => {
    if (row.status !== "succeeded" || row.tool.id !== "workspace.read" || !row.source_event) return [];
    const location = row.source_event.workspace_read;
    if (!(location && tools.has("workspace.read")) && !tools.has("creation.history.read")) return [];
    const parsed = workspacePage.safeParse(row.output);
    if (!parsed.success) return [];
    const {text,offset,byte_length,total_bytes,...identity} = parsed.data;
    const data = bytes.encode(text);
    // EOF may be the first evidence of a newer digest, including an empty
    // file. It supersedes the old version without extending the visible prefix.
    if (data.length !== byte_length || offset + byte_length > total_bytes ||
        (byte_length === 0 && offset !== total_bytes)) return [];
    const relevance = affinity(location?.path ?? "");
    const previous = (row.source_event.action_sequence ?? row.source_event.sequence) < currentSequence;
    const priority = row === latest && !previous ? 3 : relevance || (previous ? -1 : 0);
    return [{row, priority, text, data, meta: {...identity, offset, byte_length, total_bytes}}];
  });
  // The latest requested page stays usable in full up to 8 KiB. Script work
  // also needs surrounding narrative. Finishing uses a narrower reference window.
  let remaining = ({brief:16, research:24, script:24, storyboard:16, assets:12, rough_cut:8, final:8})[turn.current_stage] * 1024;
  const projected = new Map<string, Observations[number]>();
  for (const {row,priority,text,data,meta} of pages.slice().reverse().sort((a,b) => b.priority-a.priority)) {
    const limit = priority < 0 ? 0 : remaining;
    if (data.length <= limit) {
      remaining -= data.length;
      continue;
    }
    const selected = limit >= 1024 ? excerpts(text, meta.offset, data, limit, shots) : [];
    remaining -= selected.reduce((sum, part) => sum+part.byte_length, 0);
    projected.set(row.operation_id, {...row,output:{...meta,text_omitted:true,excerpts:selected}});
  }

  // Only advertise visible pages from this request under an available workspace
  // tool. The host's action locator is authoritative, never a path inside the file.
  const files = new Map<string, typeof pages>();
  if (turn.current_user_request && tools.has("workspace.read")) {
    for (const page of pages) {
      const source = page.row.source_event;
      if (!source?.workspace_read || (source.action_sequence ?? -1) <= currentSequence) continue;
      const key = JSON.stringify([source.workspace_read.root_id, source.workspace_read.path]);
      const group = files.get(key), last = group?.at(-1)?.meta;
      files.delete(key);
      if (group && last?.sha256 === page.meta.sha256 && last.total_bytes === page.meta.total_bytes) {
        group.push(page);
        files.set(key, group);
      } else files.set(key, [page]);
    }
  }
  const workspace_pages = [...files.values()].flatMap(group => {
    const visible = group.filter(page => !projected.has(page.row.operation_id));
    const latest = visible.at(-1);
    if (!latest) return [];
    let next_offset = 0;
    for (const {meta} of visible.sort((a,b) => a.meta.offset - b.meta.offset)) {
      if (meta.offset > next_offset) break;
      next_offset = Math.max(next_offset, meta.offset + meta.byte_length);
    }
    const { sha256, offset, byte_length, total_bytes } = latest.meta;
    const progress = { operation_id:latest.row.operation_id, ...latest.row.source_event!.workspace_read!,
      sha256, offset, byte_length, total_bytes, next_offset, complete:next_offset === total_bytes };
    return bytes.encode(JSON.stringify(progress)).length <= 510 ? [progress] : [];
  }).slice(-4);

  // Only defer a selected snapshot if the active tool can recover that same
  // identity. Unrecognized output and the just-requested page remain verbatim.
  const reads = observations.flatMap(row => {
    if (row.status !== "succeeded" || row.tool.id !== "creation.files.read") return [];
    const parsed = filePage.safeParse(row.output);
    if (!parsed.success) return [];
    const {content,...page} = parsed.data;
    const file = turn.file_references?.find(file => file.reference.id === page.reference_id && file.text &&
      page.resource.task_id === file.resource.task_id && page.resource.id === file.resource.id &&
      page.resource.digest === file.resource.digest && page.total_bytes === file.byte_count);
    if (!file || page.next_offset !== page.offset + bytes.encode(content).byteLength ||
      page.next_offset > page.total_bytes || page.complete !== (page.next_offset === page.total_bytes)) return [];
    if (row !== latest && tools.has("creation.files.read") && affinity(file.reference.display_name) < 0) {
      projected.set(row.operation_id,{...row,output:{...page,text_omitted:true}});
      return [];
    }
    return [{operation_id:row.operation_id, file, offset:page.offset, content}];
  });
  const file_references = turn.file_references?.map(file => {
    if (!file.text || !file.text.content_bytes) return file;
    const read = reads.findLast(page => page.file === file && page.offset === 0 && page.content === file.text!.content);
    if (read) return {...file, text:{content_operation_id:read.operation_id, content_bytes:file.text.content_bytes,
      total_bytes:file.byte_count, truncated:file.text.truncated}};
    if (tools.has("creation.files.read") && affinity(file.reference.display_name) < 0) {
      return {...file, text:{content:"",content_bytes:0,total_bytes:file.byte_count,truncated:true}};
    }
    return file;
  });
  const partial = projected.size > 0 || file_references?.some((file,index) => file !== turn.file_references?.[index]);
  return {observations:observations.map(row => projected.get(row.operation_id) ?? row), file_references, partial, workspace_pages};
}
