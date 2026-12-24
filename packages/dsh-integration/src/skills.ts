import { Context } from "@deepseek-ai/cordis";
import SkillRegistry, { isModelInvocable, type SkillCandidate } from "@deepseek-ai/dsh-skill";

const rank = { explicit: 0, default: 1, project: 2, global: 3 };

export interface SkillDiscoveryEntry {
  readonly id: string;
  readonly description: string;
  readonly priority: keyof typeof rank;
  readonly whenToUse?: string;
}

/**
 * Resolve only the host-authorized metadata on this discovery page. A fresh
 * registry prevents shared caches between tasks. No filesystem provider,
 * body loader, skill command, or execution tool is installed.
 */
export async function discoverSkills(entries: readonly SkillDiscoveryEntry[], signal: AbortSignal) {
  signal.throwIfAborted();
  const aliases = new Map<string, number>();
  const positions = new Map<string, number>();
  const candidates = entries.map((entry, index): SkillCandidate => {
    // onePix IDs may contain dots or underscores. Opaque aliases keep their
    // identities distinct and keep user metadata out of duplicate warnings.
    if (!aliases.has(entry.id)) aliases.set(entry.id, index);
    const name = entry.priority === "explicit" ? `selected-${index}` : `skill-${aliases.get(entry.id)}`;
    const source = `entry-${index}`;
    positions.set(source, index);
    return {
      provider: "onepix", name, source, rank: rank[entry.priority], locator: index,
      invocation: { modelInvocable: true, userInvocable: true },
      description: entry.description,
      ...(entry.whenToUse ? { whenToUse: entry.whenToUse } : {}),
    };
  });

  const host = new Context();
  try {
    await host.plugin(SkillRegistry, {});
    host.skills.registerProvider(() => ({
      name: "onepix",
      list: async () => candidates,
      get: async () => undefined,
    }));
    const snapshot = await host.skills.snapshot({ signal });
    signal.throwIfAborted();
    if (!snapshot.complete) throw Error("skill_discovery_incomplete");
    const winners = new Map<number, { whenToUse?: string }>();
    for (const entry of snapshot.skills) {
      const index = positions.get(entry.source);
      if (index === undefined || entry.provider !== "onepix") throw Error("skill_discovery_source_invalid");
      if (isModelInvocable(entry)) winners.set(index, entry.whenToUse ? { whenToUse: entry.whenToUse } : {});
    }
    return winners;
  } finally {
    await host.fiber.dispose();
  }
}
