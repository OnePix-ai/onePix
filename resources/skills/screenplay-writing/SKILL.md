---
name: screenplay-writing
description: Turn an approved creative brief into a timed, attributable video screenplay.
---
# Screenplay writing

Enter with the creative brief authorized by the selected execution_policy and, for factual work, a research dossier.

- Establish audience, format, target duration, point of view, tone, and the single audience takeaway before drafting scenes.
- Build a clear hook, development, proof, transition, and ending. Estimate narration at 180–240 Chinese characters or 130–160 English words per minute for planning only; final dialogue durations must use measured canonical audio.
- Cite source IDs for factual narration. Creative dialogue, visual metaphor, and staging may be uncited but must not be presented as fact.
- Keep scene objectives, narration/dialogue, on-screen text, visual intent, audio intent, duration, and source IDs explicit.
- Write `scripts/screenplay.md` using [screenplay.md](templates/screenplay.md). Exit only when total scene duration matches the target and all factual claims are attributable.

For short-drama, preserve exact source spans and stable role, utterance and shot IDs in ScreenplayV1. Read and adopt a sealed screenplay instead of rewriting it. Record scene objectives, visible instances, speaking role, actual words and scene layout; avoid multiple speaking mouths in one shot for the first recipe.

When the native workspace catalog provides stat and import, a saved canonical screenplay JSON can be imported under its original digest and then adopted through the returned owned resource. Preserve the original file and locked lines. Reading a text or document excerpt alone does not create a sealed canonical resource or verified source mapping.

For selected multi-episode work, use the reviewed series-production method. Keep per-episode state and bounded source consumption, prepare exact shared asset versions once, adopt fresh child references and preserve the original cumulative allowance. A completed file is separate from genuine human product acceptance.

For original TXT, Markdown or SRT, use native workspace.stat and workspace.import to retain exact UTF-8 bytes. Author a separate source-map JSON using UTF-16 offsets and original line/paragraph boundaries, save and capture it through the same workspace owner, then reference it from the canonical screenplay JSON. The native screenplay owner verifies every locked span before media dispatch; a model-authored map alone is not trusted.

For PDF or DOCX, first use creation.asset.analyze in document mode. Use the returned original extraction_ref together with the imported original document resource. Map only the independently retained extracted text and original page/paragraph locations. Native adoption verifies the original completed analysis, exact source digest and scope, and retains the original document and extraction without a second extraction or model call.
