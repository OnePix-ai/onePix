import type { ContractVersion } from "@onepix/domain";

import type { SkillManifestV1 } from "./manifest.js";
import { SkillRegistry, type ResolvedSkillV2 } from "./registry.js";

export interface SkillCatalogPort {
  list(): readonly { readonly id: string; readonly version: ContractVersion }[];
  resolve(reference: {
    readonly id: string;
    readonly version: ContractVersion;
  }): SkillManifestV1 | undefined;
  resolveRuntime?(reference: {
    readonly id: string;
    readonly version: ContractVersion;
  }): ResolvedSkillV2 | undefined;
}

export class DynamicSkillCatalog implements SkillCatalogPort {
  #current: SkillRegistry;

  constructor(initial: SkillRegistry) {
    if (!(initial instanceof SkillRegistry)) {
      throw new Error("Invalid initial Skill registry");
    }
    this.#current = initial;
    Object.freeze(this);
  }

  list(): readonly { readonly id: string; readonly version: ContractVersion }[] {
    return this.#current.list();
  }

  replace(next: SkillRegistry): void {
    if (!(next instanceof SkillRegistry)) {
      throw new Error("Invalid Skill registry replacement");
    }
    this.#current = next;
  }

  resolve(reference: {
    readonly id: string;
    readonly version: ContractVersion;
  }): SkillManifestV1 | undefined {
    return this.#current.resolve(reference);
  }

  resolveRuntime(reference: {
    readonly id: string;
    readonly version: ContractVersion;
  }): ResolvedSkillV2 | undefined {
    return this.#current.resolveRuntime(reference);
  }
}
