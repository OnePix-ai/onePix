import type { TemplateParameterSchema } from "../template-bundle/parameters.js";

const PRESET_NAMES = new Set(["image", "index", "text", "title"]);
const PARAMETER_TYPES = new Set(["bool", "color", "number", "text"]);

export type LegacyParameterType = "bool" | "color" | "number" | "text";

export interface LegacyTemplateDiagnostic {
  readonly code: "invalid-parameter-directive" | "unknown-parameter-type";
  readonly column: number;
  readonly directive: string;
  readonly line: number;
  readonly message: string;
}

export interface LegacyParameterDeclaration {
  readonly default: boolean | number | string;
  readonly name: string;
  readonly type: LegacyParameterType;
}

export interface LegacyCommentDslResult {
  readonly declarations: readonly LegacyParameterDeclaration[];
  readonly diagnostics: readonly LegacyTemplateDiagnostic[];
}

function isIdentifierStart(character: string): boolean {
  return (
    (character >= "A" && character <= "Z") ||
    (character >= "a" && character <= "z") ||
    character === "_"
  );
}

function isIdentifierPart(character: string): boolean {
  return isIdentifierStart(character) || (character >= "0" && character <= "9");
}

function isIdentifier(value: string): boolean {
  if (value.length === 0 || !isIdentifierStart(value[0]!)) {
    return false;
  }
  for (let index = 1; index < value.length; index += 1) {
    if (!isIdentifierPart(value[index]!)) {
      return false;
    }
  }
  return true;
}

function defaultValue(type: LegacyParameterType, value: string | undefined): boolean | number | string {
  if (value === undefined) {
    switch (type) {
      case "bool":
        return false;
      case "color":
        return "#000000";
      case "number":
        return 0;
      case "text":
        return "";
    }
  }

  switch (type) {
    case "bool":
      return new Set(["1", "on", "true", "yes"]).has(value.toLowerCase());
    case "color":
      return value.startsWith("#") ? value : `#${value}`;
    case "number": {
      const parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : 0;
    }
    case "text":
      return value;
  }
}

function diagnostic(
  code: LegacyTemplateDiagnostic["code"],
  directive: string,
  line: number,
  column: number,
  message: string,
): LegacyTemplateDiagnostic {
  return Object.freeze({ code, column, directive, line, message });
}

export function parseLegacyCommentDsl(source: string): LegacyCommentDslResult {
  const declarations: LegacyParameterDeclaration[] = [];
  const diagnostics: LegacyTemplateDiagnostic[] = [];
  const seen = new Set<string>();
  const lines = source.split(/\r?\n/u);

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex]!;
    let cursor = 0;
    while (cursor < line.length) {
      const start = line.indexOf("{{", cursor);
      if (start < 0) {
        break;
      }
      const end = line.indexOf("}}", start + 2);
      if (end < 0) {
        const directive = line.slice(start + 2);
        diagnostics.push(
          diagnostic(
            "invalid-parameter-directive",
            directive,
            lineIndex + 1,
            start + 1,
            "Legacy parameter directive is not closed",
          ),
        );
        break;
      }

      const directive = line.slice(start + 2, end);
      const equalsIndex = directive.indexOf("=");
      const declaration = equalsIndex < 0 ? directive : directive.slice(0, equalsIndex);
      const value = equalsIndex < 0 ? undefined : directive.slice(equalsIndex + 1);
      const colonIndex = declaration.indexOf(":");
      const name = colonIndex < 0 ? declaration : declaration.slice(0, colonIndex);
      const typeName = colonIndex < 0 ? "text" : declaration.slice(colonIndex + 1);

      if (
        !isIdentifier(name) ||
        declaration.indexOf(":", colonIndex + 1) >= 0 ||
        (equalsIndex >= 0 && value === "")
      ) {
        diagnostics.push(
          diagnostic(
            "invalid-parameter-directive",
            directive,
            lineIndex + 1,
            start + 1,
            "Legacy parameter directive has invalid syntax",
          ),
        );
      } else {
        const knownType = PARAMETER_TYPES.has(typeName);
        if (!knownType) {
          diagnostics.push(
            diagnostic(
              "unknown-parameter-type",
              directive,
              lineIndex + 1,
              start + 1,
              `Unknown legacy parameter type: ${typeName}`,
            ),
          );
        }
        if (!PRESET_NAMES.has(name) && !seen.has(name)) {
          const type: LegacyParameterType = knownType ? (typeName as LegacyParameterType) : "text";
          seen.add(name);
          declarations.push(Object.freeze({ default: defaultValue(type, value), name, type }));
        }
      }
      cursor = end + 2;
    }
  }

  return Object.freeze({
    declarations: Object.freeze(declarations),
    diagnostics: Object.freeze(diagnostics),
  });
}

export function projectLegacyParameters(
  declarations: readonly LegacyParameterDeclaration[],
): Readonly<Record<string, TemplateParameterSchema>> {
  const projected: Record<string, TemplateParameterSchema> = Object.create(null) as Record<
    string,
    TemplateParameterSchema
  >;
  for (const declaration of declarations) {
    const type = declaration.type === "bool" ? "boolean" : declaration.type === "number" ? "number" : "string";
    projected[declaration.name] = Object.freeze({ default: declaration.default, type });
  }
  return Object.freeze(projected);
}
