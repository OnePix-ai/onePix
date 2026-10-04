export interface SkillMarkdownV1 {
  readonly body: string;
  readonly description: string;
  readonly name: string;
}

function invalidFrontmatter(): never {
  throw new Error("Invalid SKILL.md frontmatter");
}

function parseDoubleQuotedScalar(source: string): string {
  try {
    const value: unknown = JSON.parse(source);
    return typeof value === "string" ? value : invalidFrontmatter();
  } catch {
    return invalidFrontmatter();
  }
}

function parseSingleQuotedScalar(source: string): string {
  if (!source.endsWith("'")) return invalidFrontmatter();
  const inner = source.slice(1, -1);
  if (/(^|[^'])'(?!')/u.test(inner)) return invalidFrontmatter();
  return inner.replaceAll("''", "'");
}

function parseScalar(source: string): string {
  if (source.length === 0 || source !== source.trim() || /[\0-\x1f\x7f-\x9f]/u.test(source)) {
    return invalidFrontmatter();
  }
  const value = source.startsWith("\"")
    ? parseDoubleQuotedScalar(source)
    : source.startsWith("'")
      ? parseSingleQuotedScalar(source)
      : /^[!&*{}[\],#|>@`]/u.test(source) || /\s+#/u.test(source)
        ? invalidFrontmatter()
        : source;
  if (value.length === 0 || value.length > 4_096) return invalidFrontmatter();
  return value;
}

export function parseSkillMarkdownV1(markdown: string): SkillMarkdownV1 {
  if (!markdown.startsWith("---\n") && !markdown.startsWith("---\r\n")) return invalidFrontmatter();
  const openingLength = markdown.startsWith("---\r\n") ? 5 : 4;
  const closing = /^---\r?\n/mu.exec(markdown.slice(openingLength));
  if (closing === null || closing.index === undefined) return invalidFrontmatter();
  const frontmatterEnd = openingLength + closing.index;
  const bodyStart = openingLength + closing.index + closing[0].length;
  const source = markdown.slice(openingLength, frontmatterEnd);
  const values: Record<string, string> = Object.create(null) as Record<string, string>;
  const lines = source.split(/\r?\n/u);
  if (lines.at(-1) === "") lines.pop();
  for (const line of lines) {
    const separator = line.indexOf(":");
    if (separator <= 0) return invalidFrontmatter();
    const key = line.slice(0, separator);
    if ((key !== "name" && key !== "description") || Object.hasOwn(values, key)) return invalidFrontmatter();
    if (line[separator + 1] !== " ") return invalidFrontmatter();
    values[key] = parseScalar(line.slice(separator + 2));
  }
  if (values.name === undefined || values.description === undefined) return invalidFrontmatter();
  return Object.freeze({ body: markdown.slice(bodyStart), description: values.description, name: values.name });
}
