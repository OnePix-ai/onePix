import hashlib
import json
from pathlib import Path

from pixelle_video.utils.os_util import (
    get_resource_path,
    list_resource_dirs,
    list_resource_files,
    resource_exists,
)

SOURCE_ROOT = Path(__file__).resolve().parents[5] / "Pixelle-Video"
FIXTURE_ROOT = Path(__file__).parents[1] / "fixtures"
EXPECTED_TEMPLATE_COUNT = 31
EXPECTED_WORKFLOW_COUNT = 29


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def load_inventory(kind: str) -> dict:
    path = FIXTURE_ROOT / kind / "expected-inventory.json"
    return json.loads(path.read_text(encoding="utf-8"))


def test_template_and_workflow_inventory_matches_reviewed_hashes():
    for kind, expected_count in (
        ("templates", EXPECTED_TEMPLATE_COUNT),
        ("workflows", EXPECTED_WORKFLOW_COUNT),
    ):
        inventory = load_inventory(kind)
        records = inventory["files"]

        assert inventory["schema_version"] == 1
        assert inventory["expected_count"] == expected_count
        assert len(records) == expected_count
        assert [record["path"] for record in records] == sorted(
            record["path"] for record in records
        )
        for record in records:
            source_path = SOURCE_ROOT / record["path"]
            assert source_path.is_file(), record["path"]
            assert sha256_file(source_path) == record["sha256"], record["path"]


def test_custom_resource_overrides_default_and_listing_is_deduplicated(
    tmp_path: Path,
    monkeypatch,
):
    monkeypatch.setenv("PIXELLE_VIDEO_ROOT", str(tmp_path))
    default_dir = tmp_path / "templates" / "1080x1920"
    custom_dir = tmp_path / "data" / "templates" / "1080x1920"
    default_dir.mkdir(parents=True)
    custom_dir.mkdir(parents=True)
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
    assert list_resource_dirs("templates") == ["1080x1920"]
    assert resource_exists("templates", "1080x1920", "base.html") is True
    assert resource_exists("templates", "1080x1920", "missing.html") is False
