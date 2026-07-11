import hashlib
import json
import os
import re
import shutil
from pathlib import Path

import pytest

from pixelle_video.utils.os_util import (
    get_resource_path,
    list_resource_dirs,
    list_resource_files,
    resource_exists,
)

DEFAULT_REFERENCE_ROOT = Path(__file__).resolve().parents[5] / "Pixelle-Video"
FIXTURE_ROOT = Path(__file__).parents[1] / "fixtures"
EXPECTED_TEMPLATE_COUNT = 31
EXPECTED_WORKFLOW_COUNT = 29
INVENTORY_GLOBS = {
    "templates": "templates/**/*.html",
    "workflows": "workflows/**/*.json",
}


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def load_inventory(kind: str) -> dict:
    path = FIXTURE_ROOT / kind / "expected-inventory.json"
    return json.loads(path.read_text(encoding="utf-8"))


def reference_root() -> Path:
    configured_root = os.environ.get("PIXELLE_REFERENCE_ROOT")
    return Path(configured_root or DEFAULT_REFERENCE_ROOT).resolve()


def discover_inventory_paths(root: Path, kind: str) -> list[str]:
    return sorted(path.relative_to(root).as_posix() for path in root.glob(INVENTORY_GLOBS[kind]))


def test_reference_root_defaults_to_sibling_and_honors_environment_override(
    tmp_path: Path,
    monkeypatch,
):
    monkeypatch.delenv("PIXELLE_REFERENCE_ROOT", raising=False)
    assert reference_root() == DEFAULT_REFERENCE_ROOT.resolve()

    monkeypatch.setenv("PIXELLE_REFERENCE_ROOT", str(tmp_path))
    assert reference_root() == tmp_path.resolve()


def assert_template_and_workflow_inventory_matches_reviewed_hashes():
    source_root = reference_root()

    for kind, expected_count in (
        ("templates", EXPECTED_TEMPLATE_COUNT),
        ("workflows", EXPECTED_WORKFLOW_COUNT),
    ):
        inventory = load_inventory(kind)
        records = inventory["files"]
        expected_paths = [record["path"] for record in records]
        actual_paths = discover_inventory_paths(source_root, kind)

        assert inventory["schema_version"] == 1
        assert inventory["expected_count"] == expected_count
        assert len(records) == expected_count
        assert expected_paths == sorted(expected_paths)
        assert actual_paths == expected_paths, kind
        assert len(actual_paths) == expected_count
        for record in records:
            assert re.fullmatch(r"^[0-9a-f]{64}$", record["sha256"]), record["path"]
            source_path = source_root / record["path"]
            assert sha256_file(source_path) == record["sha256"], record["path"]


def test_template_and_workflow_inventory_matches_reviewed_hashes():
    assert_template_and_workflow_inventory_matches_reviewed_hashes()


def test_inventory_contract_uses_configured_reference_root(tmp_path: Path, monkeypatch):
    configured_root = tmp_path / "reference"
    shutil.copytree(DEFAULT_REFERENCE_ROOT / "templates", configured_root / "templates")
    shutil.copytree(DEFAULT_REFERENCE_ROOT / "workflows", configured_root / "workflows")
    changed_template = configured_root / "templates" / "1080x1920" / "image_default.html"
    changed_template.write_text("changed", encoding="utf-8")
    monkeypatch.setenv("PIXELLE_REFERENCE_ROOT", str(configured_root))

    with pytest.raises(AssertionError, match="templates/1080x1920/image_default.html"):
        assert_template_and_workflow_inventory_matches_reviewed_hashes()


def test_custom_resource_overrides_default_and_listing_is_deduplicated(
    tmp_path: Path,
    monkeypatch,
):
    monkeypatch.delenv("PIXELLE_VIDEO_ROOT", raising=False)
    monkeypatch.chdir(tmp_path)
    default_dir = tmp_path / "templates" / "1080x1920"
    custom_dir = tmp_path / "data" / "templates" / "1080x1920"
    default_dir.mkdir(parents=True)
    custom_dir.mkdir(parents=True)
    (tmp_path / "templates" / "1920x1080").mkdir()
    (tmp_path / "data" / "templates" / "1080x1080").mkdir(parents=True)
    (default_dir / "base.html").write_text("default base", encoding="utf-8")
    (default_dir / "override.html").write_text("default override", encoding="utf-8")
    (custom_dir / "override.html").write_text("custom override", encoding="utf-8")
    (custom_dir / "custom.html").write_text("custom only", encoding="utf-8")

    resolved = Path(get_resource_path("templates", "1080x1920", "override.html"))

    assert resolved == custom_dir / "override.html"
    assert resolved.read_text(encoding="utf-8") == "custom override"
    assert list_resource_files("templates", "1080x1920") == [
        "base.html",
        "custom.html",
        "override.html",
    ]
    assert list_resource_dirs("templates") == ["1080x1080", "1080x1920", "1920x1080"]
    assert resource_exists("templates", "1080x1920", "base.html") is True
    assert resource_exists("templates", "1080x1920", "missing.html") is False
