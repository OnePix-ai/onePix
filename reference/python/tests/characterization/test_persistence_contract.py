import json
import shutil
from datetime import datetime
from pathlib import Path

import pytest
from loguru import logger

from pixelle_video.models.storyboard import (
    ContentMetadata,
    Storyboard,
    StoryboardConfig,
    StoryboardFrame,
)
from pixelle_video.services.persistence import PersistenceService

from .support.normalize import NormalizationContext, normalize_value

LEGACY_FIXTURE = Path(__file__).parents[1] / "fixtures" / "legacy-history" / "v1"
LEGACY_TASK_ID = "20250102_030405_abcd"


def make_storyboard(task_id: str = LEGACY_TASK_ID) -> Storyboard:
    return Storyboard(
        title="Fixed storyboard",
        config=StoryboardConfig(
            media_width=1080,
            media_height=1920,
            task_id=task_id,
            n_storyboard=2,
            min_narration_words=6,
            max_narration_words=18,
            min_image_prompt_words=31,
            max_image_prompt_words=59,
            video_fps=24,
            tts_inference_mode="comfyui",
            voice_id="fixture-voice",
            tts_workflow="tts/fixture.json",
            tts_speed=1.15,
            ref_audio="audio/reference.wav",
            media_workflow="media/fixture.json",
            api_video_params={"duration": 5},
            frame_template="1080x1920/fixture.html",
            template_params={"accent_color": "#ffffff"},
        ),
        frames=[
            StoryboardFrame(
                index=0,
                narration="First fixed frame",
                image_prompt=None,
                audio_path="frames/01_audio.mp3",
                media_type="image",
                image_path="frames/01_image.png",
                composed_image_path="frames/01_composed.png",
                video_segment_path="frames/01.mp4",
                duration=1.25,
                created_at=datetime.fromisoformat("2025-01-02T03:04:10"),
            ),
            StoryboardFrame(
                index=1,
                narration="Second fixed frame",
                image_prompt="Second fixed prompt",
                audio_path="frames/02_audio.mp3",
                media_type="video",
                video_path="frames/02_source.mp4",
                video_segment_path="frames/02.mp4",
                duration=1.75,
                created_at=datetime.fromisoformat("2025-01-02T03:04:20"),
            ),
        ],
        content_metadata=ContentMetadata(
            title="Fixed storyboard",
            author="Fixture author",
            subtitle="Fixture subtitle",
            genre="Fixture genre",
            summary="Fixture summary",
            publication_year="2025",
            cover_url="covers/fixed.png",
        ),
        final_video_path=f"{task_id}/final.mp4",
        total_duration=3.0,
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
    completed_at = datetime.fromisoformat("2025-01-02T03:05:06")
    metadata = {
        "created_at": created_at,
        "completed_at": completed_at,
        "status": "completed",
        "input": {
            "title": "Saved title",
            "text": "Saved text",
            "source": "fixture",
        },
        "result": {
            "video_path": f"{LEGACY_TASK_ID}/final.mp4",
            "duration": 1.25,
            "n_frames": 1,
            "file_size": 1024,
        },
        "config": {"mode": "fixed", "retry": False},
    }

    await service.save_task_metadata(LEGACY_TASK_ID, metadata)
    saved = json.loads(service.get_metadata_path(LEGACY_TASK_ID).read_text(encoding="utf-8"))
    index = json.loads(service.index_file.read_text(encoding="utf-8"))
    context = NormalizationContext(tmp_path, frozenset({LEGACY_TASK_ID}))

    assert metadata["task_id"] == LEGACY_TASK_ID
    assert metadata["created_at"] == "2025-01-02T03:04:05"
    assert metadata["completed_at"] == "2025-01-02T03:05:06"
    assert normalize_value(saved, context) == {
        "completed_at": "$DATETIME",
        "config": {"mode": "fixed", "retry": False},
        "created_at": "$DATETIME",
        "input": {"source": "fixture", "text": "Saved text", "title": "Saved title"},
        "result": {
            "duration": 1.25,
            "file_size": 1024,
            "n_frames": 1,
            "video_path": "$TASK/final.mp4",
        },
        "status": "completed",
        "task_id": "$TASK",
    }
    assert index["tasks"][0] == {
        "task_id": LEGACY_TASK_ID,
        "created_at": "2025-01-02T03:04:05",
        "completed_at": "2025-01-02T03:05:06",
        "status": "completed",
        "title": "Saved title",
        "duration": 1.25,
        "n_frames": 1,
        "file_size": 1024,
        "video_path": f"{LEGACY_TASK_ID}/final.mp4",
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
async def test_storyboard_round_trip_preserves_every_currently_serialized_field(tmp_path: Path):
    service = PersistenceService(str(tmp_path / "output"))
    storyboard = make_storyboard()

    await service.save_storyboard(LEGACY_TASK_ID, storyboard)
    payload = json.loads(service.get_storyboard_path(LEGACY_TASK_ID).read_text(encoding="utf-8"))
    loaded = await service.load_storyboard(LEGACY_TASK_ID)

    assert payload == {
        "title": "Fixed storyboard",
        "config": {
            "task_id": LEGACY_TASK_ID,
            "n_storyboard": 2,
            "min_narration_words": 6,
            "max_narration_words": 18,
            "min_image_prompt_words": 31,
            "max_image_prompt_words": 59,
            "video_fps": 24,
            "tts_inference_mode": "comfyui",
            "voice_id": "fixture-voice",
            "tts_workflow": "tts/fixture.json",
            "tts_speed": 1.15,
            "ref_audio": "audio/reference.wav",
            "media_width": 1080,
            "media_height": 1920,
            "media_workflow": "media/fixture.json",
            "frame_template": "1080x1920/fixture.html",
            "template_params": {"accent_color": "#ffffff"},
        },
        "frames": [
            {
                "index": 0,
                "narration": "First fixed frame",
                "image_prompt": None,
                "audio_path": "frames/01_audio.mp3",
                "media_type": "image",
                "image_path": "frames/01_image.png",
                "video_path": None,
                "composed_image_path": "frames/01_composed.png",
                "video_segment_path": "frames/01.mp4",
                "duration": 1.25,
                "created_at": "2025-01-02T03:04:10",
            },
            {
                "index": 1,
                "narration": "Second fixed frame",
                "image_prompt": "Second fixed prompt",
                "audio_path": "frames/02_audio.mp3",
                "media_type": "video",
                "image_path": None,
                "video_path": "frames/02_source.mp4",
                "composed_image_path": None,
                "video_segment_path": "frames/02.mp4",
                "duration": 1.75,
                "created_at": "2025-01-02T03:04:20",
            },
        ],
        "content_metadata": {
            "title": "Fixed storyboard",
            "author": "Fixture author",
            "subtitle": "Fixture subtitle",
            "genre": "Fixture genre",
            "summary": "Fixture summary",
            "publication_year": "2025",
            "cover_url": "covers/fixed.png",
        },
        "final_video_path": f"{LEGACY_TASK_ID}/final.mp4",
        "total_duration": 3.0,
        "created_at": "2025-01-02T03:04:05",
        "completed_at": "2025-01-02T03:05:06",
    }
    assert loaded == Storyboard(
        title=storyboard.title,
        config=StoryboardConfig(
            media_width=1080,
            media_height=1920,
            task_id=LEGACY_TASK_ID,
            n_storyboard=2,
            min_narration_words=6,
            max_narration_words=18,
            min_image_prompt_words=31,
            max_image_prompt_words=59,
            video_fps=24,
            tts_inference_mode="comfyui",
            voice_id="fixture-voice",
            tts_workflow="tts/fixture.json",
            tts_speed=1.15,
            ref_audio="audio/reference.wav",
            media_workflow="media/fixture.json",
            frame_template="1080x1920/fixture.html",
            template_params={"accent_color": "#ffffff"},
        ),
        frames=storyboard.frames,
        content_metadata=storyboard.content_metadata,
        final_video_path=storyboard.final_video_path,
        total_duration=storyboard.total_duration,
        created_at=storyboard.created_at,
        completed_at=storyboard.completed_at,
    )


@pytest.mark.asyncio
async def test_config_serialization_intentionally_omits_api_video_params(tmp_path: Path):
    service = PersistenceService(str(tmp_path / "output"))

    await service.save_storyboard(LEGACY_TASK_ID, make_storyboard())
    payload = json.loads(service.get_storyboard_path(LEGACY_TASK_ID).read_text(encoding="utf-8"))
    loaded = await service.load_storyboard(LEGACY_TASK_ID)

    assert "api_video_params" not in payload["config"]
    assert loaded is not None
    assert loaded.config.api_video_params is None


@pytest.mark.asyncio
async def test_legacy_two_frame_history_preserves_storyboard_metadata_and_index(tmp_path: Path):
    output_dir = tmp_path / "output"
    output_dir.mkdir()
    install_legacy_fixture(output_dir)
    service = PersistenceService(str(output_dir))

    storyboard = await service.load_storyboard(LEGACY_TASK_ID)
    metadata = await service.load_task_metadata(LEGACY_TASK_ID)
    tasks = await service.list_tasks()

    assert storyboard == Storyboard(
        title="Legacy fixture",
        config=StoryboardConfig(
            media_width=1080,
            media_height=1920,
            task_id=LEGACY_TASK_ID,
            n_storyboard=2,
            media_workflow="selfhost/image_flux.json",
            frame_template="1080x1920/image_default.html",
        ),
        frames=[
            StoryboardFrame(
                index=0,
                narration="First legacy frame",
                image_prompt=None,
                audio_path="frames/01_audio.mp3",
                media_type="image",
                image_path="frames/01_image.png",
                composed_image_path="frames/01_composed.png",
                video_segment_path="frames/01.mp4",
                duration=1.25,
                created_at=datetime.fromisoformat("2025-01-02T03:04:10"),
            ),
            StoryboardFrame(
                index=1,
                narration="Second legacy frame",
                image_prompt="second prompt",
                audio_path="frames/02_audio.mp3",
                media_type="video",
                video_path="frames/02_source.mp4",
                video_segment_path="frames/02.mp4",
                duration=1.25,
                created_at=datetime.fromisoformat("2025-01-02T03:04:20"),
            ),
        ],
        content_metadata=ContentMetadata(
            title="Legacy fixture",
            author="Fixture author",
            genre="fixture",
            summary="Legacy compatibility data",
            publication_year="2025",
        ),
        final_video_path=f"{LEGACY_TASK_ID}/final.mp4",
        total_duration=2.5,
        created_at=datetime.fromisoformat("2025-01-02T03:04:05"),
        completed_at=datetime.fromisoformat("2025-01-02T03:05:06"),
    )
    assert metadata == json.loads((LEGACY_FIXTURE / "metadata.json").read_text(encoding="utf-8"))
    assert tasks == json.loads((LEGACY_FIXTURE / "index.json").read_text(encoding="utf-8"))["tasks"]
    assert storyboard is not None
    assert metadata is not None
    assert tasks[0]["video_path"] == metadata["result"]["video_path"]
    assert storyboard.final_video_path == tasks[0]["video_path"]
    assert storyboard.created_at.isoformat() == metadata["created_at"] == tasks[0]["created_at"]
    assert (
        storyboard.completed_at.isoformat()
        == metadata["completed_at"]
        == tasks[0]["completed_at"]
    )


@pytest.mark.asyncio
async def test_missing_and_malformed_files_return_none(tmp_path: Path):
    service = PersistenceService(str(tmp_path / "output"))

    assert await service.load_task_metadata("missing") is None
    assert await service.load_storyboard("missing") is None

    task_dir = service.get_task_dir("malformed")
    task_dir.mkdir()
    service.get_metadata_path("malformed").write_text("{", encoding="utf-8")
    service.get_storyboard_path("malformed").write_text("{", encoding="utf-8")

    messages: list[str] = []
    sink_id = logger.add(messages.append, format="{message}")
    try:
        assert await service.load_task_metadata("malformed") is None
        assert await service.load_storyboard("malformed") is None
    finally:
        logger.remove(sink_id)

    assert any(message.startswith("Failed to load task metadata malformed:") for message in messages)
    assert any(message.startswith("Failed to load storyboard malformed:") for message in messages)
