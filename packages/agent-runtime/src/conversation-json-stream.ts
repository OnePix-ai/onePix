import {
  agentConversationDecisionSchema,
  type AgentConversationDecisionV1,
} from "@onepix/agent-contracts";

const MAX_RAW_DECISION_BYTES = 1024 * 1024;
const encoder = new TextEncoder();
const firstKeyPattern = /^\s*\{\s*"([^"\\]*)"/u;
const messagePrefixPattern = /^\s*\{\s*"assistant_message"\s*:\s*"/u;
const safeEmissionBoundaryPattern = /[\s,，。！？；、]/u;

export class AgentConversationJsonStreamDecoder {
  #decodedMessage = "";
  #emittedCharacters = 0;
  #finished = false;
  #messageStart: number | undefined;
  #raw = "";

  push(chunk: string): string | undefined {
    if (this.#finished || typeof chunk !== "string" || chunk.length === 0) {
      throw invalidStream();
    }
    this.#raw += chunk;
    if (encoder.encode(this.#raw).byteLength > MAX_RAW_DECISION_BYTES) {
      throw invalidStream();
    }
    const firstKey = firstKeyPattern.exec(this.#raw);
    if (firstKey !== null && firstKey[1] !== "assistant_message") {
      throw invalidStream();
    }
    if (this.#messageStart === undefined) {
      const prefix = messagePrefixPattern.exec(this.#raw);
      if (prefix === null) {
        if (this.#raw.length > 128) throw invalidStream();
        return undefined;
      }
      this.#messageStart = prefix[0].length;
    }

    const decoded = decodeAvailableMessage(this.#raw, this.#messageStart);
    if (!decoded.text.startsWith(this.#decodedMessage)) throw invalidStream();
    this.#decodedMessage = decoded.text;
    assertSafeMessagePrefix(this.#decodedMessage);
    const boundary = decoded.closed
      ? this.#emittedCharacters
      : lastSafeEmissionBoundary(this.#decodedMessage);
    if (boundary <= this.#emittedCharacters) return undefined;
    const delta = this.#decodedMessage.slice(this.#emittedCharacters, boundary);
    this.#emittedCharacters = boundary;
    return delta;
  }

  finish(value: unknown): string | undefined {
    if (this.#finished) throw invalidStream();
    const decision = agentConversationDecisionSchema.safeParse(value);
    if (!decision.success) throw invalidStream();
    let rawDecision: AgentConversationDecisionV1;
    try {
      rawDecision = agentConversationDecisionSchema.parse(JSON.parse(this.#raw) as unknown);
    } catch {
      throw invalidStream();
    }
    if (JSON.stringify(rawDecision) !== JSON.stringify(decision.data)) {
      throw invalidStream();
    }
    if (this.#messageStart === undefined) throw invalidStream();
    const decoded = decodeAvailableMessage(this.#raw, this.#messageStart);
    if (!decoded.closed || decoded.text !== decision.data.assistant_message) {
      throw invalidStream();
    }
    this.#decodedMessage = decoded.text;
    this.#finished = true;
    if (this.#emittedCharacters >= this.#decodedMessage.length) return undefined;
    const delta = this.#decodedMessage.slice(this.#emittedCharacters);
    this.#emittedCharacters = this.#decodedMessage.length;
    return delta;
  }
}

function decodeAvailableMessage(
  raw: string,
  start: number,
): { closed: boolean; text: string } {
  let index = start;
  let completeEnd = start;
  let closed = false;
  while (index < raw.length) {
    const character = raw[index]!;
    if (character === '"') {
      closed = true;
      completeEnd = index;
      break;
    }
    if (character !== "\\") {
      if (character.charCodeAt(0) < 0x20) throw invalidStream();
      index += 1;
      completeEnd = index;
      continue;
    }
    if (index + 1 >= raw.length) break;
    const escape = raw[index + 1]!;
    if (escape === "u") {
      if (index + 6 > raw.length) break;
      if (!/^[0-9a-fA-F]{4}$/u.test(raw.slice(index + 2, index + 6))) {
        throw invalidStream();
      }
      index += 6;
      completeEnd = index;
      continue;
    }
    if (!/["\\/bfnrt]/u.test(escape)) throw invalidStream();
    index += 2;
    completeEnd = index;
  }
  try {
    return {
      closed,
      text: JSON.parse(`"${raw.slice(start, completeEnd)}"`) as string,
    };
  } catch {
    throw invalidStream();
  }
}

function assertSafeMessagePrefix(value: string): void {
  if (value.length === 0) return;
  const parsed = agentConversationDecisionSchema.safeParse({
    assistant_message: value,
    decision: "continue",
    rolling_summary: "safe",
    schema_version: 1,
  });
  if (!parsed.success) throw invalidStream();
}

function lastSafeEmissionBoundary(value: string): number {
  let boundary = 0;
  for (let index = 0; index < value.length; index += 1) {
    if (safeEmissionBoundaryPattern.test(value[index]!)) boundary = index + 1;
  }
  return boundary;
}

function invalidStream(): TypeError {
  return new TypeError("Agent conversation stream is invalid");
}
