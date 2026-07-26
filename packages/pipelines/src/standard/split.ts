export function splitFixedText(
  text: string,
  mode: "line" | "paragraph" | "sentence",
): string[] {
  if (mode === "paragraph") {
    return text.split(/\n\s*\n/u).filter((value) => value.trim().length > 0);
  }
  if (mode === "line") {
    return text.split("\n").map((value) => value.trim()).filter(Boolean);
  }
  const collapsed = text.trim().replace(/\s+/gu, " ");
  return collapsed
    .split(/(?<=[。.!?！？])\s*/u)
    .map((value) => value.trim())
    .filter(Boolean);
}
