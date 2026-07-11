from pathlib import Path

import pytest

from pixelle_video.services.frame_html import HTMLFrameGenerator
from pixelle_video.utils.template_util import (
    get_template_type,
    parse_template_size,
    resolve_template_path,
)

SOURCE_ROOT = Path(__file__).resolve().parents[5] / "Pixelle-Video"


@pytest.mark.parametrize(
    ("template_path", "expected"),
    [
        ("1080x1920/image_default.html", (1080, 1920)),
        ("templates/1920x1080/image_full.html", (1920, 1080)),
        ("templates/1080x1080/image_minimal_framed.html", (1080, 1080)),
    ],
)
def test_parse_template_size_supports_all_builtin_aspects(template_path: str, expected: tuple):
    assert parse_template_size(template_path) == expected


@pytest.mark.parametrize(
    "template_path",
    ["image_default.html", "99x1920/image_default.html", "1080x10001/image_default.html"],
)
def test_parse_template_size_rejects_invalid_paths(template_path: str):
    with pytest.raises(ValueError):
        parse_template_size(template_path)


def test_resolve_template_path_preserves_default_compatibility(monkeypatch):
    monkeypatch.setenv("PIXELLE_VIDEO_ROOT", str(SOURCE_ROOT))

    default_path = Path(resolve_template_path(None))
    legacy_path = Path(resolve_template_path("1080x1920/default.html"))

    assert default_path == SOURCE_ROOT / "templates" / "1080x1920" / "image_default.html"
    assert legacy_path == default_path


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        ("static_default.html", "static"),
        ("image_default.html", "image"),
        ("video_default.html", "video"),
        ("legacy.html", "image"),
    ],
)
def test_get_template_type_uses_prefix_and_image_fallback(name: str, expected: str):
    assert get_template_type(name) == expected


def test_asset_default_is_image_fallback_but_not_a_visible_prefixed_template():
    name = "asset_default.html"

    assert get_template_type(name) == "image"
    assert not name.startswith(("static_", "image_", "video_"))


def test_template_parameter_dsl_preserves_types_defaults_and_preset_exclusion(tmp_path: Path):
    template_dir = tmp_path / "1080x1920"
    template_dir.mkdir()
    template_path = template_dir / "dsl.html"
    template_path.write_text(
        """
        <html><head>
          <meta name="template:media-width" content="768">
          <meta name="template:media-height" content="1024">
        </head><body>
          {{title}} {{text}} {{image}} {{index}}
          {{headline:text=Hello world}}
          {{count:number=3}}
          {{ratio:number=1.5}}
          {{accent:color=ff00aa}}
          {{enabled:bool=yes}}
          {{fallback:unknown=value}}
        </body></html>
        """,
        encoding="utf-8",
    )
    generator = HTMLFrameGenerator(str(template_path))

    assert generator.get_media_size() == (768, 1024)
    assert generator.parse_template_parameters() == {
        "headline": {"type": "text", "default": "Hello world", "label": "headline"},
        "count": {"type": "number", "default": 3, "label": "count"},
        "ratio": {"type": "number", "default": 1.5, "label": "ratio"},
        "accent": {"type": "color", "default": "#ff00aa", "label": "accent"},
        "enabled": {"type": "bool", "default": True, "label": "enabled"},
        "fallback": {"type": "text", "default": "value", "label": "fallback"},
    }


def test_template_without_valid_meta_uses_square_fallback(tmp_path: Path):
    template_dir = tmp_path / "1080x1920"
    template_dir.mkdir()
    template_path = template_dir / "missing-meta.html"
    template_path.write_text("<html><body>{{custom}}</body></html>", encoding="utf-8")

    generator = HTMLFrameGenerator(str(template_path))

    assert generator.get_media_size() == (1024, 1024)
    assert generator.parse_template_parameters() == {
        "custom": {"type": "text", "default": "", "label": "custom"}
    }
