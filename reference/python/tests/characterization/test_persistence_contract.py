import json
import shutil
from datetime import datetime
from pathlib import Path

import pytest

from pixelle_video.models.storyboard import (
    ContentMetadata,
    Storyboard,
    StoryboardConfig,
    StoryboardFrame,
)
from pixelle_video.services.persistence import PersistenceService

LEGACY_FIXTURE = Path(__file__).parents[1] / "fixtures" / "legacy-history" / "v1"
LEGACY_TASK_ID = "20250102_030405_abcd"


def make_storyboard(task_id: str = LEGACY_TASK_ID) -> Storyboard:
    return Storyboard(
        title="Fixed storyboard",
        config=StoryboardConfig(
            media_width=1080,
            media_height=1920,
            task_id=task_id,
            api_video_params={"duration": 5},
            template_params={"accent_color": "#ffffff"},
        ),
        frames=[
            StoryboardFrame(
                index=0,
                narration="line",
                image_prompt=None,
                video_segment_path="frames/01.mp4",
                duration=1.25,
                created_at=datetime.fromisoformat("2025-01-02T03:04:10"),
            )
        ],
        content_metadata=ContentMetadata(title="Fixed storyboard", author="Fixture author"),
        final_video_path=f"{task_id}/final.mp4",
        total_duration=1.25,
        created_at=datetime.fromisoformat("2025-01-02T03:04:05"),
        completed_at=datetime.fromisoformat("2025-01-02T03:05:06"),
    )


def install_legacy_fixture(output_dir: Path) -> None:
    task_dir = output_dir / LEGACY_TASK_ID
    task_dir.mkdir(parents=True)
    shutil.copy2(LEGACY_FIXTURE / "metadata.json", task_dir / "metadata.json")
    shutil.copy2(LEGACY_FIXTURE / "storyboard.json", task_dir / "storyboard.json")
    shutil.copy2(LEGACY_FIXTURE / "index.json", output_dir / ".index.json")


def test_persistence_creates_empty_versioned_index(tmp_path: Path):
    output_dir = tmp_path / "output"

    PersistenceService(str(output_dir))
    index = json.loads((output_dir / ".index.json").read_text(encoding="utf-8"))

    assert index["version"] == "1.0"
    assert index["tasks"] == []
    assert datetime.fromisoformat(index["last_updated"])


@pytest.mark.asyncio
async def test_save_metadata_injects_task_id_serializes_datetimes_and_updates_index(
    tmp_path: Path,
):
    service = PersistenceService(str(tmp_path / "output"))
    created_at = datetime.fromisoformat("2025-01-02T03:04:05")
    metadata = {
        "created_at": created_at,
        "status": "completed",
        "input": {"title": "Saved title", "text": "Saved text"},
        "result": {"duration": 1.25, "n_frames": 1, "file_size": 1024},
    }

    await service.save_task_metadata(LEGACY_TASK_ID, metadata)
    saved = json.loads(service.get_metadata_path(LEGACY_TASK_ID).read_text(encoding="utf-8"))
    index = json.loads(service.index_file.read_text(encoding="utf-8"))

    assert metadata["task_id"] == LEGACY_TASK_ID
    assert metadata["created_at"] == "2025-01-02T03:04:05"
    assert saved["task_id"] == LEGACY_TASK_ID
    assert index["tasks"][0] == {
        "task_id": LEGACY_TASK_ID,
        "created_at": "2025-01-02T03:04:05",
        "completed_at": None,
        "status": "completed",
        "title": "Saved title",
        "duration": 1.25,
        "n_frames": 1,
        "file_size": 1024,
        "video_path": None,
    }


@pytest.mark.asyncio
async def test_list_tasks_sorts_filters_then_paginates(tmp_path: Path):
    service = PersistenceService(str(tmp_path / "output"))
    for task_id, created_at, status in (
        ("old", "2025-01-01T00:00:00", "completed"),
        ("middle", "2025-01-02T00:00:00", "failed"),
        ("new", "2025-01-03T00:00:00", "completed"),
    ):
        await service.save_task_metadata(
            task_id,
            {
                "created_at": created_at,
                "status": status,
                "input": {"title": task_id},
            },
        )

    assert [task["task_id"] for task in await service.list_tasks()] == ["new", "middle", "old"]
    assert [
        task["task_id"]
        for task in await service.list_tasks(status="completed", limit=1, offset=1)
    ] == ["old"]


@pytest.mark.asyncio
async def test_storyboard_round_trip_freezes_current_config_omission(tmp_path: Path):
    service = PersistenceService(str(tmp_path / "output"))
    storyboard = make_storyboard()

    await service.save_storyboard(LEGACY_TASK_ID, storyboard)
    payload = json.loads(service.get_storyboard_path(LEGACY_TASK_ID).read_text(encoding="utf-8"))
    loaded = await service.load_storyboard(LEGACY_TASK_ID)

    assert "api_video_params" not in payload["config"]
    assert loaded is not None
    assert loaded.title == storyboard.title
    assert loaded.config.media_width == 1080
    assert loaded.config.media_height == 1920
    assert loaded.config.api_video_params is None
    assert loaded.config.template_params == {"accent_color": "#ffffff"}
    assert loaded.frames[0].image_prompt is None
    assert loaded.frames[0].created_at == datetime.fromisoformat("2025-01-02T03:04:10")
    assert loaded.content_metadata is not None
    assert loaded.content_metadata.author == "Fixture author"


@pytest.mark.asyncio
async def test_legacy_storyboard_maps_image_fields_to_media_fields(tmp_path: Path):
    output_dir = tmp_path / "output"
    output_dir.mkdir()
    install_legacy_fixture(output_dir)
    service = PersistenceService(str(output_dir))

    storyboard = await service.load_storyboard(LEGACY_TASK_ID)
    tasks = await service.list_tasks()

    assert storyboard is not None
    assert storyboard.config.media_width == 1080
    assert storyboard.config.media_height == 1920
    assert storyboard.config.media_workflow == "selfhost/image_flux.json"
    assert storyboard.frames[0].image_prompt is None
    assert tasks[0]["task_id"] == LEGACY_TASK_ID


@pytest.mark.asyncio
async def test_missing_and_malformed_files_return_none(tmp_path: Path):
    service = PersistenceService(str(tmp_path / "output"))

    assert await service.load_task_metadata("missing") is None
    assert await service.load_storyboard("missing") is None

    task_dir = service.get_task_dir("malformed")
    task_dir.mkdir()
    service.get_metadata_path("malformed").write_text("{", encoding="utf-8")
    service.get_storyboard_path("malformed").write_text("{", encoding="utf-8")

    assert await service.load_task_metadata("malformed") is None
    assert await service.load_storyboard("malformed") is None
