# Clean short-drama video styles

The user requested removal of the repeated horizontal rule and built-in portrait/landscape short-drama defaults. They selected white subtitles with a thin dark background for readability.

Remove automatically inserted rules from packaged layouts, curated examples and standalone brand rendering. Preserve explicitly authored custom decorations. Generated media remains immutable.

Add portrait and landscape short-drama presets: full-frame media, no persistent title, centered two-line captions, content-height dark caption panels, and no decorative rule or forced camera/art treatment. The system fallback uses the same layout with proportions that work in both orientations. Explicitly chosen styles and saved resource defaults continue to take precedence.

Use optional layout fields for title visibility and short-edge typography scaling, keeping rendering in the shared deterministic scene compiler. Missing fields retain normal title rendering and existing width-based scaling. Bump the local style compiler policy to invalidate stale prepared previews.

Saved global/project defaults that name a maintained built-in identity are refreshed through the normal owner CAS to that identity's current effective revision. Explicit null suppression, custom defaults, disabled sources and existing task pins are not rewritten. No obsolete V2 source/runtime compatibility layer or second data directory is added; previously pinned incompatible task/custom combinations remain subject to exact-source validation under the unreleased upgrade policy.

The isolated text measurement host validates the same explicit width/short-edge basis as the compiler. Both modes retain a bounded readable minimum; unsupported bases and smaller requested minima are rejected.

Only change style definitions, style contracts/compiler, and their direct tests. Preserve navigation and other interface behavior. Verify relevant unit tests and actual prepared scenes, plus a local visual sample when available; do not run full application or release suites.
