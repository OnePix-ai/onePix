import ast
import os
import shutil
from pathlib import Path

import pytest

from pixelle_video.services.frame_html import HTMLFrameGenerator
from pixelle_video.utils.template_util import (
    get_template_type,
    parse_template_size,
    resolve_template_path,
)

DEFAULT_REFERENCE_ROOT = Path(__file__).resolve().parents[5] / "Pixelle-Video"


def reference_root() -> Path:
    configured_root = os.environ.get("PIXELLE_REFERENCE_ROOT")
    return Path(configured_root or DEFAULT_REFERENCE_ROOT).resolve()


def production_ui_template_filter() -> ast.If:
    style_config = reference_root() / "web" / "components" / "style_config.py"
    tree = ast.parse(style_config.read_text(encoding="utf-8"))

    for node in ast.walk(tree):
        if not isinstance(node, ast.If) or not isinstance(node.test, ast.Call):
            continue
        if not isinstance(node.test.func, ast.Attribute) or node.test.func.attr != "startswith":
            continue
        if len(node.test.args) != 1 or not isinstance(node.test.args[0], ast.Tuple):
            continue

        prefixes = tuple(
            element.value
            for element in node.test.args[0].elts
            if isinstance(element, ast.Constant) and isinstance(element.value, str)
        )
        appends_visible_template = any(
            isinstance(statement, ast.Expr)
            and isinstance(statement.value, ast.Call)
            and isinstance(statement.value.func, ast.Attribute)
            and statement.value.func.attr == "append"
            and isinstance(statement.value.func.value, ast.Name)
            and statement.value.func.value.id == "valid_templates"
            for statement in node.body
        )
        if appends_visible_template:
            assert prefixes == ("static_", "image_", "video_")
            return node

    raise AssertionError("Could not find the production UI template visibility filter")


def is_visible_in_production_ui(filter_node: ast.If, template_name: str) -> bool:
    expression = ast.Expression(filter_node.test)
    compiled = compile(ast.fix_missing_locations(expression), "style_config.py", "eval")
    return bool(eval(compiled, {}, {"template_name": template_name}))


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
    monkeypatch.setenv("PIXELLE_VIDEO_ROOT", str(reference_root()))

    default_path = Path(resolve_template_path(None))
    legacy_path = Path(resolve_template_path("1080x1920/default.html"))

    assert default_path == reference_root() / "templates" / "1080x1920" / "image_default.html"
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


def assert_asset_default_is_image_fallback_but_is_excluded_by_production_ui_filter():
    name = "asset_default.html"

    assert get_template_type(name) == "image"
    assert not is_visible_in_production_ui(production_ui_template_filter(), name)


def test_asset_default_is_image_fallback_but_is_excluded_by_production_ui_filter():
    assert_asset_default_is_image_fallback_but_is_excluded_by_production_ui_filter()


def test_production_ui_visibility_contract_uses_configured_reference_root(
    tmp_path: Path,
    monkeypatch,
):
    configured_root = tmp_path / "reference"
    style_config = configured_root / "web" / "components" / "style_config.py"
    style_config.parent.mkdir(parents=True)
    shutil.copy2(
        DEFAULT_REFERENCE_ROOT / "web" / "components" / "style_config.py",
        style_config,
    )
    style_config.write_text(
        style_config.read_text(encoding="utf-8").replace(
            "valid_templates.append(template)",
            "ignored_templates.append(template)",
            1,
        ),
        encoding="utf-8",
    )
    monkeypatch.setenv("PIXELLE_REFERENCE_ROOT", str(configured_root))

    with pytest.raises(
        AssertionError,
        match="Could not find the production UI template visibility filter",
    ):
        assert_asset_default_is_image_fallback_but_is_excluded_by_production_ui_filter()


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


@pytest.mark.parametrize(
    "meta_tags",
    [
        '<meta name="template:media-width" content="wide">\n'
        '<meta name="template:media-height" content="1024">',
        '<meta name="template:media-width" content="0">\n'
        '<meta name="template:media-height" content="1024">',
        '<meta name="template:media-width" content="-1">\n'
        '<meta name="template:media-height" content="1024">',
        '<meta name="template:media-width" content="1024">',
        '<meta name="template:media-height" content="1024">',
    ],
    ids=["non-numeric", "zero", "negative", "missing-height", "missing-width"],
)
def test_template_with_invalid_or_incomplete_media_meta_uses_square_fallback(
    tmp_path: Path,
    meta_tags: str,
):
    template_dir = tmp_path / "1080x1920"
    template_dir.mkdir()
    template_path = template_dir / "invalid-meta.html"
    template_path.write_text(
        f"<html><head>{meta_tags}</head><body>{{{{custom}}}}</body></html>",
        encoding="utf-8",
    )

    generator = HTMLFrameGenerator(str(template_path))

    assert generator.get_media_size() == (1024, 1024)


def test_template_without_media_meta_uses_square_fallback(tmp_path: Path):
    template_dir = tmp_path / "1080x1920"
    template_dir.mkdir()
    template_path = template_dir / "missing-meta.html"
    template_path.write_text("<html><body>{{custom}}</body></html>", encoding="utf-8")

    generator = HTMLFrameGenerator(str(template_path))

    assert generator.get_media_size() == (1024, 1024)
    assert generator.parse_template_parameters() == {
        "custom": {"type": "text", "default": "", "label": "custom"}
    }
