import {
  isAlias,
  isMap,
  isScalar,
  parseDocument,
  type Node,
} from "yaml";

export interface SkillMarkdownV1 {
  readonly body: string;
  readonly description: string;
  readonly name: string;
}

function invalidFrontmatter(): never {
  throw new Error("Invalid SKILL.md frontmatter");
}

function assertPlainString(node: Node | null | undefined): string {
  if (isAlias(node) || !isScalar(node) || typeof node.value !== "string" || node.tag !== undefined || "anchor" in node) {
    return invalidFrontmatter();
  }
  return node.value;
}

export function parseSkillMarkdownV1(markdown: string): SkillMarkdownV1 {
  if (!markdown.startsWith("---\n") && !markdown.startsWith("---\r\n")) return invalidFrontmatter();
  const openingLength = markdown.startsWith("---\r\n") ? 5 : 4;
  const closing = /^---\r?\n/mu.exec(markdown.slice(openingLength));
  if (closing === null || closing.index === undefined) return invalidFrontmatter();
  const frontmatterEnd = openingLength + closing.index;
  const bodyStart = openingLength + closing.index + closing[0].length;
  const source = markdown.slice(openingLength, frontmatterEnd);
  const document = parseDocument(source, { maxAliasCount: 0, uniqueKeys: true } as never);
  if (document.errors.length > 0 || document.warnings.length > 0 || document.directives.yaml.explicit || !isMap(document.contents)) {
    return invalidFrontmatter();
  }
  const values: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const pair of document.contents.items) {
    const key = assertPlainString(pair.key);
    if ((key !== "name" && key !== "description") || Object.hasOwn(values, key)) return invalidFrontmatter();
    values[key] = assertPlainString(pair.value);
  }
  if (values.name === undefined || values.description === undefined) return invalidFrontmatter();
  return Object.freeze({ body: markdown.slice(bodyStart), description: values.description, name: values.name });
}
