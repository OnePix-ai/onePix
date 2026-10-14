// Immutable bundled resource source, retained for exact historical pins.
// This is source data, not a second renderer or a selectable current default.
export const packagedStyleHistory: readonly unknown[] = [
{
  "metadata": {
    "name": "中性文字样式",
    "summary": "清晰文字与安全区域；画面、镜头和运动按当前创作决定",
    "applicability": {
      "stages": [],
      "tags": [],
      "languages": [],
      "condition": ""
    },
    "schema_version": 1,
    "ref": {
      "id": "onepix-neutral",
      "kind": "style",
      "scope": {
        "kind": "global"
      },
      "revision": 0,
      "digest": "6bdd69461d3db64545fb2780f5941846b5c89320b19019d6621f73638cbfe0db"
    },
    "origin": "system",
    "dependencies": [],
    "created_at": "2026-09-08T00:00:00Z",
    "updated_at": "2026-09-08T00:00:00Z"
  },
  "body": {
    "schema_version": 1,
    "description": "Neutral semantic text profile. Preserve the authored media, shot duration and motion; arrange readable titles and captions within safe areas.",
    "guidance": {
      "intent": {
        "content_focus": "balanced",
        "moods": [],
        "use_cases": []
      },
      "reference_images": [],
      "motion": {
        "amount": "unspecified",
        "transition": "unspecified",
        "rationale": "Use each shot's authored motion without imposing a template strategy"
      }
    },
    "rules": {
      "colors": {
        "accent": "#FF5A36",
        "ink": "#171717",
        "muted": "#6B6B6B",
        "surface": "#FFFFFF"
      },
      "composition": {
        "density": "balanced",
        "text_align": "left"
      },
      "media": {
        "corner_radius_px": 0,
        "fit": "cover",
        "position": "center"
      },
      "typography": {
        "body_line_height": 1.5,
        "body_size_px": 48,
        "letter_spacing_em": 0,
        "title_line_height": 1.1,
        "title_size_px": 72,
        "title_weight": 700
      },
      "fonts": [
        {
          "kind": "packaged",
          "id": "noto-sans",
          "digest": "086bfcad0e112af1c9ac0cdea1744dfb11dfdda61906ceee1b32439437096add"
        },
        {
          "kind": "packaged",
          "id": "noto-sans-sc",
          "digest": "a5822f9d6ef83d113dd94741221c16ba7a321f63033a02bd164968188995d547"
        }
      ],
      "caption": {
        "safe_area": {
          "top": 0.05,
          "right": 0.06,
          "bottom": 0.08,
          "left": 0.06
        },
        "max_lines": 3,
        "background": "#171717",
        "text_color": "#FFFFFF"
      }
    },
    "locked_rules": [],
    "layout_recipes": []
  }
},
{
  "metadata": {
    "name": "中性文字样式",
    "summary": "清晰文字与安全区域；画面、镜头和运动按当前创作决定",
    "applicability": {
      "stages": [],
      "tags": [],
      "languages": [],
      "condition": ""
    },
    "schema_version": 1,
    "ref": {
      "id": "onepix-neutral",
      "kind": "style",
      "scope": {
        "kind": "global"
      },
      "revision": 0,
      "digest": "c495e53a71a468cf7c7023168a306cf5884de609dce84d6e44e9c10971873968"
    },
    "origin": "system",
    "dependencies": [],
    "created_at": "2026-09-08T00:00:00Z",
    "updated_at": "2026-09-08T00:00:00Z"
  },
  "body": {
    "schema_version": 1,
    "description": "Neutral semantic text profile. Preserve the authored media, shot duration and motion; arrange readable titles and captions within safe areas.",
    "guidance": {
      "intent": {
        "content_focus": "balanced",
        "moods": [],
        "use_cases": []
      },
      "reference_images": [],
      "motion": {
        "amount": "unspecified",
        "transition": "unspecified",
        "rationale": "Use each shot's authored motion without imposing a template strategy"
      }
    },
    "rules": {
      "colors": {
        "accent": "#FF5A36",
        "ink": "#171717",
        "muted": "#6B6B6B",
        "surface": "#FFFFFF"
      },
      "composition": {
        "density": "balanced",
        "text_align": "left"
      },
      "media": {
        "corner_radius_px": 0,
        "fit": "cover",
        "position": "center"
      },
      "typography": {
        "body_line_height": 1.5,
        "body_size_px": 28,
        "letter_spacing_em": 0,
        "title_line_height": 1.1,
        "title_size_px": 72,
        "title_weight": 700
      },
      "fonts": [
        {
          "kind": "packaged",
          "id": "noto-sans",
          "digest": "086bfcad0e112af1c9ac0cdea1744dfb11dfdda61906ceee1b32439437096add"
        },
        {
          "kind": "packaged",
          "id": "noto-sans-sc",
          "digest": "a5822f9d6ef83d113dd94741221c16ba7a321f63033a02bd164968188995d547"
        }
      ],
      "caption": {
        "safe_area": {
          "top": 0.05,
          "right": 0.06,
          "bottom": 0.08,
          "left": 0.06
        },
        "max_lines": 3,
        "background": "#171717",
        "text_color": "#FFFFFF"
      }
    },
    "locked_rules": [],
    "layout_recipes": []
  }
}
];
